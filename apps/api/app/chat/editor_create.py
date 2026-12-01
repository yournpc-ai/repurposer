"""Save an editable first version from ordered shots or motion blocks through the Composition store."""
import re
from typing import Annotated, Any, Literal
from uuid import UUID, uuid5

from pydantic import WithJsonSchema, BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema
from sqlalchemy import select

from app.agents.tool_progress import current_call_id
from app.chat.visual_components import VisualComponentArgs, visual_component_ops
from app.editing.catalog import MOTION_BLOCK_CATALOG, MotionBlockId
from app.editing.edits import AddClip, AddScene, AddTrack, BindSource, SetTransition, UpdateScene, apply_ops
from app.editing.revisions import coerce_motion_block_props, motion_block_ops, text_safe_layout
from app.editing.caption_timing import (
    build_motion_block_caption_phrases,
    detect_text_language,
    format_caption_punctuation,
    local_narration_window,
    measured_narration_cues,
    resolve_cue_phrase_window_s,
    spoken_numbers,
    strip_pause_tags,
)
from app.editing.schemas import (
    AudioObject,
    CaptionDerivation,
    Clip,
    ClipSource,
    CompositionContent,
    ProductShowcaseProps,
    Scene,
    SourceCaptionDerivation,
    SpeechObject,
    TextObject,
    TimeRange,
    Track,
    Transition,
    TransitionKind,
    VersionSettings,
    VoiceEmotion,
    headline_tokens,
    speech_text_digest,
    validate_motion_block_props,
)
from app.editing.fonts import FontId, font_ref_for_id
from app.editing.schemas import FontRef
from app.editing.store import RequestMismatch, apply_composition_edits, snapshot_facts
from app.editing.styles import CompositionStyle, StylePresetId, resolve_style_tokens
from app.editing.text_presets import (
    TextStylePresetId,
    canonical_text_preset_id,
    default_caption_text_style,
    resolve_text_preset_token,
    text_style_from_token,
)
from app.editing.timing import (
    DEFAULT_TIMEBASE,
    SOURCE_TIMEBASE,
    output_ticks_to_source_ticks,
    seconds_to_ticks,
    source_ticks_to_output_ticks,
)
from app.models.schemas import canonical_json_hash
from app.models.tables import Asset, Composition, CompositionVersion, Message, Music, Project, SourceSnapshot
from app.tools.video.design import (
    CompositionSceneAuthoring,
    _resolve_scene_source,
    _scene_reading_ticks,
    _expand_scene_authoring,
    _place_skill_generator,
)


async def resolve_motion_block_resources(
    db,
    *,
    owner_id: UUID,
    project_id: UUID,
    block_id: MotionBlockId,
    props: dict[str, Any],
    resources: list[UUID] | None,
    view_id: str | None = None,
    validate_props: bool = True,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Resolve owner-scoped image or captured-webpage snapshots for a MotionBlockObject."""
    from app.editing.sources import register_web_view_snapshot

    legacy_asset = select(Asset.id).where(Asset.user_id == owner_id, Asset.project_id == project_id)
    resolved_props = props
    resolved_resources: list[dict[str, Any]] = []
    ext_map = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/webp": ".webp",
        "video/mp4": ".mp4",
        "video/webm": ".webm",
    }
    for idx, res_id in enumerate(resources or []):
        snap = await db.scalar(select(SourceSnapshot).where(
            SourceSnapshot.id == res_id,
            SourceSnapshot.owner_id == owner_id,
            (SourceSnapshot.origin_project_id == project_id)
            | (SourceSnapshot.origin_project_id.is_(None) & SourceSnapshot.asset_id.in_(legacy_asset)),
        ))
        if snap is None:
            raise ValueError(f"Resource snapshot {res_id} is unavailable in this project.")
        if snap.kind == "web":
            views = (snap.meta or {}).get("views") or []
            chosen_view = view_id or (views[0].get("view_id") if views else None)
            if not chosen_view:
                raise ValueError("The captured webpage has no rendered views.")
            if idx == 0 and block_id == "product_showcase":
                resolved_props = ProductShowcaseProps.resolve_props(resolved_props, views, chosen_view)
            snap = await register_web_view_snapshot(
                db, owner_id=owner_id, web_snapshot=snap, view_id=chosen_view,
            )
            await db.flush()
        if snap.kind not in ("image", "video") or not snap.storage_key:
            raise ValueError("Motion block resources must be fixed images, videos, or captured webpage views.")
        if snap.kind == "video":
            ctype = (snap.meta or {}).get("content_type") or (
                "video/webm" if snap.storage_key.lower().endswith(".webm") else "video/mp4"
            )
            if ctype not in ("video/mp4", "video/webm"):
                ctype = "video/mp4"
            resolved_resources.append({
                "path": f"media/vid_{idx}{ext_map[ctype]}",
                "snapshot_id": str(snap.id),
                "snapshot_digest": snap.digest,
                "content_type": ctype,
                "muted": True,
            })
        else:
            ctype = (snap.meta or {}).get("content_type") or (
                "image/jpeg" if snap.storage_key.lower().endswith((".jpg", ".jpeg"))
                else "image/webp" if snap.storage_key.lower().endswith(".webp")
                else "image/png"
            )
            if ctype not in ("image/png", "image/jpeg", "image/webp"):
                ctype = "image/png"
            resolved_resources.append({
                "path": f"media/img_{idx}{ext_map[ctype]}",
                "snapshot_id": str(snap.id),
                "snapshot_digest": snap.digest,
                "content_type": ctype,
            })
    # Authoring inputs may refer to captured elements. Check the resolved props
    # before preparing narration or using them to assemble a timeline.
    if validate_props:
        validate_motion_block_props(block_id, coerce_motion_block_props(block_id, resolved_props))
    return resolved_props, resolved_resources


def _candidate_spoken_phrases(item: dict[str, Any]) -> list[str]:
    """Extract ranked spoken-anchor candidates from a structured motion-block item."""
    out: list[str] = []

    def _push(raw: Any) -> None:
        if raw is None:
            return
        txt = str(raw).strip()
        if not txt:
            return
        if txt not in out:
            out.append(txt)

    # 1) Numeric/metric value first (e.g. "27 个", "£18.7m", "94%")
    val = item.get("value")
    if val is not None:
        val_s = str(val).strip()
        _push(val_s)
        m = re.search(r"\d+(?:\.\d+)?", val_s)
        if m:
            _push(m.group(0))

    # 2) Title / label / text / step_label / tag
    for key in ("title", "label", "text", "step_label", "tag"):
        raw = item.get(key)
        if not isinstance(raw, str) or not raw.strip():
            continue
        cleaned = raw.strip()
        _push(cleaned)
        # Split bilingual or punctuated labels (e.g. "界定 Frame", "AI 估值算法", "Unified theory framework")
        parts = [p.strip() for p in re.split(r"[\s·•|/—\-:：,，()（）]+", cleaned) if p.strip()]
        for p in parts:
            if len(p) >= 2:
                _push(p)
        # Short CJK tails (e.g. "专业行业数据库" -> "行业数据库", "数据库"; "VEST 理论框架" -> "理论框架")
        cjk_chunks = re.findall(r"[\u4e00-\u9fff]{2,}", cleaned)
        for chunk in cjk_chunks:
            if len(chunk) >= 4:
                _push(chunk[-4:])
                _push(chunk[-3:])
                _push(chunk[:2])
            elif len(chunk) >= 2:
                _push(chunk)
    return out


def resolve_motion_block_cue_phrases(
    block_id: MotionBlockId,
    props: dict[str, Any],
    *,
    narration: str | None,
    cues: list[dict[str, Any]] | None,
    duration_s: float,
    speech_lead_s: float = 0.15,
    language: str | None = None,
    spoken_seconds: float | None = None,
    acoustic_edges: bool = False,
    warnings: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Resolve authoring-time ``cue_phrase`` anchors against measured speech timing and strip them.

    Leaves saved ``CompositionVersion`` and ``video-spec`` strictly numeric while
    letting visuals (reveals, callouts, cursor clicks, keyword highlights) snap
    to the exact moment the corresponding word or phrase is spoken.
    """
    if not isinstance(props, dict):
        return props
    result = dict(props)
    visual_lead_s = 0.08  # start spring motion 80ms ahead of acoustic onset so peak lands on the word

    numbers = spoken_numbers(narration or "")
    diagnostics = warnings if warnings is not None else []
    list_block = block_id in {"metric_grid", "step_timeline", "bento_features", "flow_diagram", "split_compare", "data_chart"}

    def _window(phrase: Any, *, min_start_s: float = 0.0, script_only: bool = False) -> tuple[float, float] | None:
        if not narration or not isinstance(phrase, str) or not phrase.strip():
            return None
        # Match a displayed magnitude to its spoken spelling, also inside a longer cue.
        for raw, value in spoken_numbers(phrase):
            spelling = next((text for text, number in numbers if number == value), None)
            bare = phrase.lower().strip().strip("£$€%×个 ").strip() == raw
            if spelling is None:
                if bare:
                    return None
            elif bare:
                phrase = spelling
            else:
                phrase = phrase.lower().replace(raw, spelling, 1)
        return resolve_cue_phrase_window_s(
            narration,
            phrase,
            cues=None if script_only else cues,
            duration_s=duration_s,
            speech_lead_s=speech_lead_s,
            language=language,
            min_start_s=min_start_s,
            acoustic_edges=acoustic_edges and not script_only,
        )

    def explicit(phrase: str | None, *, min_start_s: float = 0.0):
        if not phrase:
            return None
        script_hit = _window(phrase, script_only=True)
        if script_hit is None:
            diagnostics.append({"kind": "unmatched_cue", "phrase": phrase,
                                "message": "Choose a cue phrase spoken in this act."})
            return None
        hit = _window(phrase, min_start_s=min_start_s)
        return hit or (script_hit if script_hit[0] >= min_start_s else None)

    def _spoken_end_s() -> float:
        if spoken_seconds is not None:
            return min(duration_s, speech_lead_s + spoken_seconds)
        if cues:
            end_ms = max((float(c.get("time_end") or 0.0) for c in cues), default=0.0)
            if end_ms > 0:
                return min(duration_s, speech_lead_s + end_ms / 1000.0)
        return max(0.0, duration_s - 0.45)

    if block_id in {"statement_hook", "kinetic_beat"}:
        word_cues = result.pop("word_cues", None) if block_id == "kinetic_beat" else None
        tokens = headline_tokens(result.get("headline", "")) if block_id == "statement_hook" else result.get("words", [])
        timed_mode = block_id == "statement_hook" or result.get("mode") in {"typewriter_swap", "slot_flip"}
        if narration and tokens and timed_mode and result.get("word_reveals_s") is None:
            phrases = word_cues if word_cues is not None and len(word_cues) == len(tokens) else tokens
            anchors = {}
            after = 0.0
            for i, phrase in enumerate(phrases):
                hit = (explicit if phrases is word_cues else _window)(phrase, min_start_s=after)
                if hit is not None:
                    anchors[i] = hit[0]
                    after = hit[0] + (0.001 if acoustic_edges else 0.051)
            if block_id == "statement_hook" and len(anchors) * 2 < len(tokens):
                anchors.clear()
            if anchors:
                start = max(0, speech_lead_s)
                end = min(
                    start + 0.75 * max(0, _spoken_end_s() - start),
                    max(anchors.values()) + 0.35 * max(1, len(tokens) - 1 - max(anchors)),
                )
                anchors.setdefault(0, min(start, min(anchors.values())))
                anchors.setdefault(len(tokens) - 1, max(end, max(anchors.values())))
                ordered = sorted(anchors)
                times = [anchors[0]]
                for left, right in zip(ordered, ordered[1:]):
                    interval = (anchors[right] - anchors[left]) / (right - left)
                    times.extend(round(anchors[left] + interval * (i - left), 3) for i in range(left + 1, right + 1))
                result["word_reveals_s"] = times

    if block_id == "statement_hook":
        raw_phrase = result.pop("cue_phrase", None)
        hit = explicit(raw_phrase)
        if hit is not None:
            result["highlight_at_s"] = round(max(0.0, hit[0] - visual_lead_s), 3)
        elif result.get("highlight_at_s") is None:
            fallback_hit = _window(result.get("highlight_phrase"))
            if fallback_hit is not None:
                result["highlight_at_s"] = round(max(0.0, fallback_hit[0] - visual_lead_s), 3)

    elif block_id == "zoom_follows_click":
        hit = explicit(result.pop("cue_phrase", None))
        if hit is not None:
            result["click_at_s"] = round(max(0, hit[0]), 3)

    elif block_id == "browser_url_load":
        single = result.pop("cue_phrase", None)
        for key, phrase in (("type_at_s", result.pop("type_cue_phrase", None)),
                            ("load_at_s", result.pop("load_cue_phrase", None) or single)):
            hit = explicit(phrase)
            if hit is not None:
                result[key] = hit[0]

    elif block_id == "kinetic_beat":
        explicit(result.pop("cue_phrase", None))

    elif block_id == "device_mockup":
        raw_phrase = result.pop("cue_phrase", None)
        hit = explicit(raw_phrase)
        if hit is not None:
            result["reveal_at_s"] = round(max(0.0, hit[0] - visual_lead_s), 3)

    elif block_id == "product_showcase":
        if isinstance(result.get("cursor"), dict):
            cur = dict(result["cursor"])
            raw_phrase = cur.pop("cue_phrase", None)
            hit = explicit(raw_phrase)
            if hit is not None:
                cur["click_at_s"] = hit[0]
            elif "click_at_s" not in cur:
                cur["click_at_s"] = round(min(max(0.4, duration_s * 0.35), max(0.4, duration_s - 0.3)), 3)
            result["cursor"] = cur
        if isinstance(result.get("callout_steps"), list) and result["callout_steps"]:
            steps_out: list[dict[str, Any]] = []
            resolved_starts: list[tuple[float, float] | None] = []
            prev_anchor_s = 0.0
            for raw_step in result["callout_steps"]:
                if not isinstance(raw_step, dict):
                    steps_out.append(raw_step)
                    resolved_starts.append(None)
                    continue
                step = dict(raw_step)
                raw_phrase = step.pop("cue_phrase", None)
                hit = explicit(raw_phrase, min_start_s=prev_anchor_s)
                if hit is None and narration and step.get("label"):
                    for cand in _candidate_spoken_phrases({"label": step.get("label")}):
                        hit = _window(cand, min_start_s=prev_anchor_s)
                        if hit is not None:
                            break
                if hit is not None:
                    prev_anchor_s = hit[0]
                steps_out.append(step)
                resolved_starts.append(hit)
            # Fill missing/anchored start_s and non-overlapping end_s in order.
            prev_end = 0.0
            n = len(steps_out)
            slot = duration_s / n
            # Leave room for a missing anchor even if the previous cue falls on the last word.
            fill_windows = any(hit is None and isinstance(s, dict) and not {"start_s", "end_s"} <= s.keys()
                               for s, hit in zip(steps_out, resolved_starts))
            reserve = min(0.25, slot / 2) if fill_windows else 0
            for idx, (step, hit) in enumerate(zip(steps_out, resolved_starts, strict=True)):
                if not isinstance(step, dict):
                    continue
                if hit is not None:
                    start_s = max(prev_end, hit[0] - visual_lead_s)
                    next_hit = next((h for h in resolved_starts[idx + 1 :] if h is not None), None)
                    natural_end = max(hit[1] + 0.55, start_s + 1.1)
                    max_end = next_hit[0] - 0.05 if next_hit is not None else duration_s
                    end_s = min(duration_s, max(start_s + 0.35, min(natural_end, max_end)))
                elif "start_s" in step and "end_s" in step:
                    start_s = max(prev_end, float(step["start_s"]))
                    end_s = max(start_s + 0.25, min(duration_s, float(step["end_s"])))
                else:
                    start_s = max(prev_end, idx * slot + 0.15)
                    end_s = min(duration_s, max(start_s + 0.35, (idx + 1) * slot - 0.1))
                if reserve:
                    limit = duration_s - (n - idx - 1) * reserve
                    start_s = min(start_s, limit - reserve)
                    end_s = min(limit, max(end_s, start_s + reserve))
                step["start_s"] = round(start_s, 3)
                step["end_s"] = round(end_s, 3)
                prev_end = step["end_s"]
            result["callout_steps"] = steps_out

    elif block_id == "chat_demo":
        for list_key in ("messages", "work_steps"):
            if isinstance(result.get(list_key), list):
                updated = []
                prev_anchor_s = 0.0
                for raw_item in result[list_key]:
                    if not isinstance(raw_item, dict):
                        updated.append(raw_item)
                        continue
                    item = dict(raw_item)
                    raw_phrase = item.pop("cue_phrase", None)
                    hit = explicit(raw_phrase, min_start_s=prev_anchor_s)
                    if hit is not None:
                        item["at_s"] = round(max(0.0, hit[0] - visual_lead_s), 3)
                        prev_anchor_s = hit[0]
                    updated.append(item)
                result[list_key] = updated

    else:
        explicit(result.pop("cue_phrase", None))
        spoken_end = _spoken_end_s()
        spoken_span = max(0.0, spoken_end - speech_lead_s)
        for list_key in ("items", "nodes", "left_items", "right_items", "steps", "cards", "points"):
            if not isinstance(result.get(list_key), list) or not result[list_key]:
                continue
            updated: list[Any] = []
            explicit_hits: list[float | None] = []
            auto_hits: list[float | None] = []
            prev_explicit_s = 0.0
            prev_auto_s = 0.0
            for raw_item in result[list_key]:
                if not isinstance(raw_item, dict):
                    updated.append(raw_item)
                    explicit_hits.append(None)
                    auto_hits.append(None)
                    continue
                item = dict(raw_item)
                raw_phrase = item.pop("cue_phrase", None)
                hit = explicit(raw_phrase, min_start_s=prev_explicit_s)
                if hit is not None:
                    t_val = round(max(0.0, hit[0] - visual_lead_s), 3)
                    item["reveal_at_s"] = t_val
                    explicit_hits.append(t_val)
                    auto_hits.append(t_val)
                    prev_explicit_s = hit[0]
                    prev_auto_s = hit[0]
                else:
                    explicit_hits.append(None)
                    auto_t: float | None = None
                    if narration:
                        for cand in _candidate_spoken_phrases(item):
                            cand_hit = _window(cand, min_start_s=prev_auto_s)
                            if cand_hit is not None:
                                auto_t = round(max(0.0, cand_hit[0] - visual_lead_s), 3)
                                prev_auto_s = cand_hit[0]
                                break
                    auto_hits.append(auto_t)
                updated.append(item)

            dict_indices = [i for i, it in enumerate(updated) if isinstance(it, dict)]
            n_items = len(dict_indices)
            if narration and list_block and n_items >= 2:
                for i in dict_indices:
                    item = updated[i]
                    label = " ".join(str(item[k]) for k in ("value", "label", "title", "text") if k in item)
                    detail = {"list": list_key, "item_index": i, "label": label}
                    for raw, value in spoken_numbers(str(item.get("value", ""))):
                        if any(number == value for _, number in numbers):
                            continue
                        # Compare scaled abbreviations with both full amounts and spoken mantissas.
                        near = next((text for text, number in numbers
                                     if abs(number - value) <= max(1, abs(value) / 20)), None)
                        if near is None and "." in raw:
                            whole = raw.split(".")[0].replace(",", "").lstrip("0")
                            near = next((s for s, number in numbers if whole and number == int(number)
                                         and str(int(number)).rstrip("0") == whole.rstrip("0")), None)
                        if near is not None:
                            diagnostics.append({"kind": "numeric_parity", **detail, "visual": raw, "spoken": near,
                                                "message": "Use the exact displayed value in narration."})
            if narration and n_items >= 2:
                matched_count = sum(1 for i in dict_indices if auto_hits[i] is not None)
                explicit_count = sum(1 for i in dict_indices if explicit_hits[i] is not None)
                if matched_count >= 2:
                    # Anchor matched items directly to acoustic word onset, and interpolate any unmatched gaps.
                    resolved_times: list[float | None] = [
                        explicit_hits[i] if explicit_hits[i] is not None else auto_hits[i]
                        for i in dict_indices
                    ]
                    first_t = max(0.0, round(speech_lead_s, 3))
                    last_t = round(min(duration_s - 0.35, max(first_t + 0.3, speech_lead_s + spoken_span * 0.72)), 3)
                    for pos_idx, t_val in enumerate(resolved_times):
                        if t_val is not None:
                            continue
                        prev_known = next(((j, resolved_times[j]) for j in range(pos_idx - 1, -1, -1) if resolved_times[j] is not None), None)
                        next_known = next(((j, resolved_times[j]) for j in range(pos_idx + 1, n_items) if resolved_times[j] is not None), None)
                        if prev_known is not None and next_known is not None:
                            j0, t0 = prev_known
                            j1, t1 = next_known
                            frac = (pos_idx - j0) / max(1, j1 - j0)
                            resolved_times[pos_idx] = round(t0 + (t1 - t0) * frac, 3)
                        elif prev_known is not None:
                            j0, t0 = prev_known
                            rem = max(1, n_items - 1 - j0)
                            frac = (pos_idx - j0) / rem
                            resolved_times[pos_idx] = round(t0 + max(0.3, last_t - t0) * frac, 3)
                        elif next_known is not None:
                            j1, t1 = next_known
                            frac = pos_idx / max(1, j1)
                            resolved_times[pos_idx] = round(first_t + max(0.0, t1 - first_t) * frac, 3)
                    prev_t = -0.01
                    for idx_in_list, t_val in zip(dict_indices, resolved_times, strict=True):
                        if t_val is None:
                            continue
                        clamped = round(min(duration_s - 0.25, max(prev_t + 0.12 if prev_t >= 0 else 0.0, t_val)), 3)
                        if acoustic_edges:
                            clamped = round(min(duration_s, max(0, prev_t, t_val)), 3)
                        updated[idx_in_list]["reveal_at_s"] = clamped
                        prev_t = clamped

            result[list_key] = updated

    if narration and list_block:
        count = sum(len(result.get(key, [])) for key in ("items", "nodes", "left_items", "right_items", "steps", "cards", "points"))
        spoken = max(0, _spoken_end_s() - speech_lead_s)
        if count > max(2, int(spoken / 0.9)):
            diagnostics.append({"kind": "density", "items": count, "spoken_seconds": round(spoken, 3),
                                "message": "Reduce the number of items or give them more spoken time."})
    return result


def _visual_cues(block_id: str, props: dict[str, Any]) -> list[tuple[float, str, str]]:
    events = []

    def add(at, kind, label):
        if at is not None:
            events.append((at, kind, label or block_id))

    for field, kind, label in (
        ("highlight_at_s", "reveal", "highlight_phrase"), ("reveal_at_s", "reveal", "headline"),
        ("click_at_s", "cursor_click", "cta_label"), ("type_at_s", "reveal", "url_text"),
        ("load_at_s", "reveal", "url_text"),
    ):
        add(props.get(field), kind, props.get(label) or props.get("callout_label"))
    cursor = props.get("cursor")
    if cursor:
        add(cursor["click_at_s"], "cursor_click", props.get("url_bar"))
    for key in ("items", "steps", "cards", "nodes", "points", "left_items", "right_items", "messages", "work_steps", "callout_steps"):
        for item in props.get(key, []):
            label = item.get("label") or item.get("title") or item.get("text")
            if key == "callout_steps":
                add(item["start_s"], "callout", label)
            else:
                add(item.get("reveal_at_s", item.get("at_s")), "reveal", label)
    if props.get("word_reveals_s"):
        hook = block_id == "statement_hook"
        tokens = headline_tokens(props["headline"]) if hook else props["words"]
        for at, token in zip(props["word_reveals_s"], tokens, strict=True):
            add(at, "reveal" if hook else "word_flip", token)
    return events


def _media_restriction(words: str) -> bool | None:
    if re.search(r"no new media|(?:do not|don't) generate (?:any )?new media|"
                 r"(?:不要|不用|禁止)(?:生成|新增)(?:任何)?(?:新)?素材", words, re.I):
        return True
    if re.search(r"generate (?:new )?media|(?:生成|新增)(?:新)?素材", words, re.I):
        return False
    return None


def media_generation_forbidden(text: str, *, statements=()) -> bool:
    """The most recent explicit media instruction wins."""
    for words in reversed(statements or [text]):
        restriction = _media_restriction(words)
        if restriction is not None:
            return restriction
    return False


def voice_generation_forbidden(text: str, *, statements=()) -> bool:
    for words in reversed(statements or [text]):
        if _media_restriction(words) is True:
            return True
        if re.search(r"(?:不要|不用|不需要|禁止|无|不)(?:生成|合成|新增|创建|制作|使用|提供)?[^。！？；\n]{0,8}(?:配音|旁白|语音)"
                     r"|(?:do not|don't|without|no)\s+(?:\w+\s+){0,4}(?:voice|narration|speech)|music_only", words, re.I):
            return True
        if re.search(r"(?:带|加|需要|生成|使用)(?:配音|旁白)|voiceover|with narration", words, re.I):
            return False
    return False


class FirstShot(CompositionSceneAuthoring):
    visual_component: VisualComponentArgs | None = Field(default=None, exclude_if=lambda v: v is None,
        description="One source-validated React/SVG scene lasting 0.5–15 seconds, placed below captions and titles.")

    @model_validator(mode="after")
    def component_scene(self):
        if self.visual_component is not None:
            if self.skill_resource or self.snapshot_id:
                raise ValueError("Choose one visual source per shot.")
            if self.duration_seconds is not None and not 0.5 <= self.duration_seconds <= 15:
                raise ValueError("A visual component must span 0.5–15 seconds.")
        return self

    scene_id: SkipJsonSchema[Literal[""]] = Field(default="", exclude=True)
    duration_seconds: float | None = Field(default=None, gt=0, allow_inf_nan=False,
                                           description="Exact duration of a still or title.")
    text_color: str = Field(default="#FFFFFF", pattern=r"^#[0-9A-Fa-f]{6}$")
    title_motion: Literal["static", "entrance"] = "static"
    source_motion: Literal["hold", "push"] = Field(
        default="hold",
        description="Hold preserves the source framing, including motion already recorded in footage. "
                    "Push adds animated camera movement. Choose it only for an intended extra camera push.",
    )


class SelectedMotionBlock(BaseModel):
    model_config = ConfigDict(extra="forbid")
    block_id: Annotated[MotionBlockId, WithJsonSchema({"type": "string"})] = Field(
        description="Choose a block with search_blocks and inspect its props with get_blocks.",
    )

    props: dict[str, Any] = Field(description=(
        "Props matching the schema returned by get_blocks. For metric_grid, include the unit in "
        "items[].value and keep items[].label as the metric name."
    ))

    @field_validator("block_id", mode="before")
    @classmethod
    def reject_unknown_block(cls, value: Any) -> str:
        if not isinstance(value, str) or value not in MOTION_BLOCK_CATALOG:
            raise ValueError("Unknown block_id. Use search_blocks to select a block, then get_blocks for its props.")
        return value


class FirstMotionBlock(SelectedMotionBlock):
    start_cue_phrase: str | None = Field(default=None, min_length=1, exclude_if=lambda v: v is None,
        description="Cut into this block at the spoken phrase onset in the continuous voiceover.")
    end_cue_phrase: str | None = Field(default=None, min_length=1, exclude_if=lambda v: v is None,
        description="Cut out of this block at the spoken phrase end in the continuous voiceover.")
    duration_seconds: float = Field(
        gt=0,
        le=60,
        allow_inf_nan=False,
        description="Duration in seconds for this motion block act.",
    )
    resources: list[UUID] | None = Field(
        default=None,
        max_length=16,
        description="Pinned image or captured webpage snapshot IDs for this block.",
    )
    view_id: str | None = Field(
        default=None,
        max_length=120,
        description="Optional view_id when passing a webpage snapshot in resources.",
    )
    transition_after: TransitionKind | None = Field(
        default=None,
        description="Centered transition into the next adjacent motion block ('whip_pan', 'zoom_through', 'wipe_reveal', 'iris_focus', 'crossfade'). Actively vary across scene changes; leave null for crisp hard cuts between sub-1.5s punch beats.",
    )
    transition_duration_seconds: float = Field(
        default=0.5,
        gt=0,
        le=2.0,
        allow_inf_nan=False,
        description="Centered transition duration in seconds when transition_after is set.",
    )
    visual_description: str | None = Field(
        default=None,
        min_length=1,
        max_length=240,
        description=(
            "One crisp, concrete sentence in the user's language describing what is visually shown and "
            "animated on screen in this act (e.g. '地址栏键入官网并展开实时估值界面，光标点开核心指标卡'). "
            "Displayed directly in the user's Storyboard Tab."
        ),
    )
    narration: str | None = Field(
        default=None,
        min_length=1,
        max_length=2000,
        description=(
            "Optional spoken voiceover for this act. Omit on any visual-only beat, for later dialogue placement, or when using "
            "voiceover_snapshot_id. Write natural complete sentences that read aloud as one cohesive, elegant essay "
            "across acts—never telegraphic noun lists or literal UI-label recitation. Supports '<#0.3#>' pause tags "
            "and restrained '(breath)'."
        ),
    )
    voice_speed: float = Field(
        default=1.0,
        ge=0.75,
        le=1.35,
        allow_inf_nan=False,
        description="Optional per-act narration speed (0.75-1.35, default 1.0). E.g. 1.04 for energetic hooks, 0.96 for calm closing.",
    )
    voice_emotion: VoiceEmotion | None = Field(
        default=None,
        description="Optional per-act MiniMax speech-2.8-hd emotion tone ('calm', 'fluent', 'happy', 'surprised', 'sad', 'angry', 'fearful', 'disgusted').",
    )
    caption_translations: list[str] | None = Field(
        default=None,
        max_length=16,
        description=(
            "Optional ordered list of concise second-language translation lines matching each spoken phrase/clause "
            "in narration for bilingual subtitles. Line 1 is always derived verbatim from the spoken TTS cues; "
            "each entry aligns onto Line 2 in lockstep."
        ),
    )
    caption_text: str | None = Field(
        default=None,
        min_length=1,
        max_length=600,
        description=(
            "Optional bilingual translation override (prefer caption_translations). For single-language acts, omit "
            "caption_text — captions are derived verbatim and millisecond-synced from narration automatically."
        ),
    )


class CreateVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    shots: list[FirstShot | FirstMotionBlock] = Field(
        default_factory=list,
        max_length=64,
        description="Timeline order. Each entry is a media/title/visual_component shot or a native block with block_id, props and duration_seconds. Mix them freely in playback order.",
    )
    voiceover_snapshot_id: UUID | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Optional fixed continuous narration from generate_voice for phrase-driven native blocks (when "
            "continuous speech drives the cuts). For arbitrary shot windows use insert_audio after creation. Its word timeline drives start_cue_phrase / end_cue_phrase."
        ),
    )
    motion_blocks: list[FirstMotionBlock] = Field(
        default_factory=list,
        max_length=48,
        description=(
            "Legacy list appended after shots. For new drafts place block entries directly in shots in the desired order."
        ),
    )
    aspect: Literal["16:9", "9:16", "1:1"] = "16:9"
    background: str = Field(default="#000000", pattern=r"^#[0-9A-Fa-f]{6}$")
    fps: int = Field(default=30, ge=1, le=120)
    style_preset: StylePresetId | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Orthogonal film visual grammar preset (institutional_dark, swiss_paper, vox_editorial, kinetic_anime). "
            "Independent of website light/dark polarity: pick the preset matching the chosen creative direction; "
            "it owns the film's default canvas polarity, typography feel, and surface rhythm."
        ),
    )
    accent_color: str | None = Field(
        default=None,
        pattern=r"^#[0-9A-Fa-f]{6}$",
        exclude_if=lambda v: v is None,
        description="Optional hex brand accent override (prefer real brand CSS accent_color from brand_palette_facts); works orthogonally across any style_preset.",
    )
    canvas_bg: str | None = Field(
        default=None,
        pattern=r"^#[0-9A-Fa-f]{6}$",
        exclude_if=lambda v: v is None,
        description=(
            "Optional hex canvas background override ONLY when intentionally mirroring the website's exact surface color. "
            "Omit to let style_preset own the film's canvas polarity (e.g. obsidian dark for institutional_dark, paper white for swiss_paper)."
        ),
    )
    voice_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=120,
        exclude_if=lambda v: v is None,
        description="Optional voice reference (permanent voices.id UUID from search_voices/design_voice, provider_voice_id, or stock voice ID). Defaults to persona/house voice.",
    )
    narration_language: str | None = Field(
        default=None,
        min_length=2,
        max_length=16,
        exclude_if=lambda v: v is None,
        description="Optional narration ISO language code (e.g. 'en', 'zh'). Auto-detected when omitted.",
    )
    music_id: UUID | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description="Optional permanent music library ID (from search_music/generate_music) attached as full-length BGM with smooth fades and voiceover ducking.",
    )
    bgm_source_start_seconds: float = Field(
        default=0.0,
        ge=0.0,
        allow_inf_nan=False,
        description="Optional offset inside the BGM recording (seconds) to start from a recommended groove/highlight section instead of 0s (check recommended_start/sections from search_music).",
    )
    bgm_gain_db: float = Field(
        default=0.0,
        ge=-40.0,
        le=6.0,
        allow_inf_nan=False,
        description=(
            "BGM clip gain in dB when music_id is provided (defaults to 0.0 dB unity gain). "
            "Inspect each track's measured LUFS from search_music and choose the mix level intentionally "
            "(e.g. attenuate under voiceover or keep higher energy on music-led cuts)."
        ),
    )
    caption_preset: Annotated[TextStylePresetId, WithJsonSchema({"type": "string"})] | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Optional caption text style preset chosen intentionally via search_text_presets (Top 10 styles)."
        ),
    )
    caption_font_id: FontId | None = Field(
        default=None,
        exclude_if=lambda v: v is None,
        description=(
            "Optional independent font family ID for captions (Top 10 curated fonts: "
            "noto-sans-sc, noto-serif-sc, lxgw-wenkai, smiley-sans, inter, montserrat, "
            "bebas-neue, oswald, playfair-display, jetbrains-mono)."
        ),
    )

    @field_validator("caption_preset", mode="before")
    @classmethod
    def _normalize_caption_preset(cls, value: Any) -> Any:
        if isinstance(value, str):
            return canonical_text_preset_id(value)
        return value
    pending_disposition: Literal["answer", "skip", "none"] = Field(
        default="none",
        description=(
            "When a pending_question exists in context: use 'skip' if the user explicitly "
            "pivoted away from or cancelled it, 'answer' if the user answered it, or 'none' otherwise."
        ),
    )

    @property
    def ordered_acts(self) -> list[FirstShot | FirstMotionBlock]:
        return [*self.shots, *self.motion_blocks]

    @model_validator(mode="after")
    def _require_shots_or_motion_blocks(self):
        if not self.shots and not self.motion_blocks:
            raise ValueError("Provide at least one entry in shots or motion_blocks.")
        blocks = [act for act in self.ordered_acts if isinstance(act, FirstMotionBlock)]
        if self.voiceover_snapshot_id:
            if not blocks:
                raise ValueError("Continuous voiceover requires motion_blocks.")
            if any(m.narration for m in blocks) or any(
                s.narration or s.narration_snapshot_id for s in self.shots if isinstance(s, FirstShot)
            ):
                raise ValueError("Choose either a continuous voiceover or per-act narration.")
        elif any(m.start_cue_phrase or m.end_cue_phrase for m in blocks):
            raise ValueError("Cut phrases require voiceover_snapshot_id.")
        return self


def _voiceover_block_ranges(
    blocks: list[FirstMotionBlock | FirstShot], text: str, cues: list[dict], duration_s: float, cursor: int, rate: int,
) -> list[tuple[int, int]]:
    """Resolve each shared cut once. Unanchored acts keep their planned duration."""
    def edge(phrase, index, after, side):
        window = resolve_cue_phrase_window_s(
            text, phrase, cues=cues, duration_s=duration_s + 0.15, speech_lead_s=0.15,
            min_start_s=after / rate, acoustic_edges=True,
        )
        if window is None:
            raise ValueError(f"Act {index + 1} cut phrase {phrase!r} was not found in order.")
        return seconds_to_ticks(window[side], rate)

    ranges = []
    for i, block in enumerate(blocks):
        if i == 0 and isinstance(block, FirstMotionBlock) and block.start_cue_phrase:
            cursor = edge(block.start_cue_phrase, i, cursor, 0)
        end = None
        following = blocks[i + 1] if i + 1 < len(blocks) else None
        next_start_phrase = following.start_cue_phrase if isinstance(following, FirstMotionBlock) else None
        if isinstance(block, FirstMotionBlock) and block.end_cue_phrase and not (
            next_start_phrase
            and block.end_cue_phrase.strip().casefold() == next_start_phrase.strip().casefold()
        ):
            end = edge(block.end_cue_phrase, i, cursor, 1)
        if next_start_phrase:
            cut = edge(next_start_phrase, i + 1, end if end is not None else cursor + 1, 0)
            if end is not None and cut > end:
                # Hold the outgoing picture through a natural breath up to the next onset.
                between, _, _, _ = local_narration_window(cues, 0.15 - end / rate, (cut - end) / rate)
                if between and any(ch.isalnum() for ch in between):
                    raise ValueError(f"Acts {i + 1} and {i + 2} leave spoken words between their cut phrases.")
            end = cut
        if end is None:
            end = cursor + seconds_to_ticks(block.duration_seconds, rate)
            if i == len(blocks) - 1:
                end = max(end, seconds_to_ticks(0.15 + duration_s, rate))
        if end <= cursor:
            raise ValueError(f"Act {i + 1} cut would leave an empty or reversed visual range.")
        ranges.append((cursor, end))
        cursor = end
    return ranges


def _resolve_create_caption_style(
    settings_obj: VersionSettings,
    *,
    caption_preset: TextStylePresetId | None,
    caption_font_id: FontId | None = None,
    is_bilingual: bool,
):
    font_size = max(28, round(settings_obj.width * 38 / 1920))
    font_override = FontRef(**font_ref_for_id(caption_font_id)) if caption_font_id is not None else None
    style_tokens = (
        resolve_style_tokens(settings_obj.style)
        if settings_obj.style is not None
        else None
    )
    if caption_preset is not None:
        token = resolve_text_preset_token(caption_preset, style_tokens)
        if is_bilingual and float(token.get("secondary_line_scale", 1.0)) >= 0.99:
            token = {**token, "secondary_line_scale": 0.76, "secondary_line_opacity": 0.88}
        style = text_style_from_token(token, font_size=font_size, align="center", line_height=1.3, font=font_override)
    elif is_bilingual:
        token = resolve_text_preset_token("cinema_glass", style_tokens)
        style = text_style_from_token(token, font_size=font_size, align="center", line_height=1.3, font=font_override)
    else:
        style = default_caption_text_style(
            settings_obj, font_size=font_size, align="center", line_height=1.3, font=font_override
        )
    if style.background is not None and style.background_mode == "box":
        style = style.model_copy(
            update={
                "background_mode": "pill",
                "background_padding": style.background_padding if style.background_padding != (0.0, 0.0) else (20.0, 10.0),
                "background_radius": style.background_radius or 10.0,
                "background_opacity": 0.78 if style.background_opacity == 1.0 else style.background_opacity,
            }
        )
    return style


async def _prepare_motion_block_narration(
    db,
    *,
    project: Project,
    text: str,
    provider_voice_id: str,
    language: str,
    execution_id: str,
    scene_id: str,
    speed: float = 1.0,
    emotion: VoiceEmotion | None = None,
) -> dict[str, Any]:
    """Synthesize or reuse a narration original for a motion block act.

    Uses cached ``video_narrations`` originals first; synthesizes via MiniMax when
    configured; otherwise degrades cleanly to a pending ``SpeechObject`` plan so
    offline/deterministic runs work without live API calls.
    """
    from app.config import settings
    from app.tools.video.narration import (
        narration_billable_upper_bound,
        prepare_original_narration,
    )
    from app.tools.video.narration_store import peek_original
    from app.tools.video.params import narration_original_policy
    from app.tools.video.preparation import snapshot_narration_original

    speech = SpeechObject(
        kind="speech",
        object_id=f"obj_mb_speech_{scene_id}",
        text=text,
        voice_id=provider_voice_id,
        language=language,
        speed=speed,
        emotion=emotion,
    )
    original = await peek_original(project.user_id, speech)
    if original is None and settings.minimax_api_key:
        budget = narration_billable_upper_bound(" ".join(text.split())) * 2
        original, _ = await prepare_original_narration(
            speech,
            user_id=project.user_id,
            execution_id=execution_id,
            policy=narration_original_policy(budget),
        )
    if original is not None:
        _, snap = await snapshot_narration_original(
            db, project, text=text, original=original, scene_id=scene_id
        )
        await db.flush()
        return {
            "mode": "prepared",
            "snapshot": snap,
            "duration_s": float(original["duration_s"]),
            "cues": list(original.get("cues") or []),
        }
    return {"mode": "pending"}


def _creation_context(db, turn):
    from app.chat.readiness import creative_state_for_pending
    from app.models.schemas import (
        BuiltInSkillReference,
        ExternalSkillReference,
        ProjectBrief,
    )
    from app.skills.loading import load_skill_creative_context

    pending = turn.project.pending_brief
    creative_state = creative_state_for_pending(ProjectBrief.model_validate(pending)) if pending else None
    reference = getattr(turn, "skill", None)
    provenance = {}
    skill = None
    if isinstance(reference, BuiltInSkillReference):
        provenance.update(skill_version=reference.version, skill_reference=reference.model_dump(mode="json"))
    elif isinstance(reference, ExternalSkillReference):
        async def load():
            cached = getattr(turn, "skill_creative_contexts", {}).get(reference.skill_version_id)
            if cached is not None:
                return cached
            return await load_skill_creative_context(
                db, owner_id=turn.project.user_id, skill_version_id=reference.skill_version_id,
            )

        skill = load
        provenance["skill_reference"] = reference.model_dump(mode="json")
    return creative_state, provenance, skill, None


async def check_creation_sources(db, turn, text):
    from app.chat.readiness import creation_source_text, infer_task_kind, project_source_readiness, urls_from_text
    from app.tools.project_context import load_project_context

    pending = turn.project.pending_brief or {}
    source_text = creation_source_text(text, pending.get("prompt"))
    website = infer_task_kind(source_text) == "website_promo"
    request = getattr(turn, "request", None)
    supplied = urls_from_text(text) or getattr(request, "attachments", None) or getattr(request, "mentions", None)
    if not (website or supplied):
        return
    snapshot = await load_project_context(db, project_id=turn.project.id, owner_id=turn.project.user_id)
    if website:
        readiness = project_source_readiness(snapshot.resources, user_text=text, source_text=source_text)
        if not (readiness.text_ready and readiness.required_views_ready):
            raise ValueError("Call prepare_video_materials to collect readable website text and views before creating the video.")
    elif not any(resource.get("snapshot_id") for _, resource in snapshot.resources):
        raise ValueError("Call prepare_video_materials to prepare the supplied sources before creating the video.")


async def create_video(db, turn, args: CreateVideoArgs, *, statements=()):
    from app.chat.service import _lock_turn_for_transcript_write
    from app.editing.service import video_version_read

    opening = await _lock_turn_for_transcript_write(db, turn.turn_id)
    if opening.role != "user" or opening.conversation_id != turn.conversation_id:
        raise ValueError("The opening message is unavailable.")
    acts = args.ordered_acts
    media_shots = [act for act in acts if isinstance(act, FirstShot)]
    blocks = [act for act in acts if isinstance(act, FirstMotionBlock)]
    owner, project = turn.project.user_id, turn.project.id
    identity = str(uuid5(turn.turn_id, current_call_id()))
    fingerprint = canonical_json_hash({"tool": "create_video", "args": args.model_dump(mode="json")})
    markers = (opening.intent or {}).get("editor_commits", [])
    marker = next((item for item in markers if item["request"] == identity), None)
    from app.tools.video.design import explicit_design_constraints

    text = getattr(turn, "text", "") or opening.content or ""
    required = explicit_design_constraints(text, brief=turn.project.pending_brief, statements=statements)
    sync_warnings = marker.get("sync_warnings", []) if marker else []
    narration_phrase_map = marker.get("narration_phrases", {}) if marker else {}
    if marker:
        if marker["fingerprint"] != fingerprint:
            raise RequestMismatch("This call already saved different content.")
        saved = await db.scalar(select(CompositionVersion).join(Composition, Composition.id == CompositionVersion.composition_id)
                                .where(CompositionVersion.request_id == identity, Composition.owner_id == owner,
                                       Composition.origin_project_id == project))
        if saved is None:
            raise ValueError("The saved version is unavailable.")
    else:
        if opening.turn_state != "in_flight":
            raise ValueError("This turn has ended.")
        await db.execute(select(Project.id).where(Project.id == project, Project.user_id == owner)
                         .with_for_update(key_share=True))
        if await db.scalar(select(Composition.id).where(Composition.origin_project_id == project).limit(1)):
            raise ValueError("This project already has a saved work. Use editing tools to revise the existing composition.")
        await check_creation_sources(db, turn, text)
        if identity in (opening.intent or {}).get("media_replay_ids", {}) or await db.scalar(
            select(Message.id).where(Message.turn_id == opening.id, Message.intent["editor_media"].astext == identity)
        ):
            raise RequestMismatch("This call already belongs to a media request.")

        ids = {sid for shot in media_shots for sid in (shot.snapshot_id, shot.narration_snapshot_id) if sid}
        facts: dict[UUID, dict[str, Any]] = {}
        if ids:
            accessible = set(await db.scalars(select(SourceSnapshot.id).where(SourceSnapshot.id.in_(ids),
                                  SourceSnapshot.owner_id == owner, SourceSnapshot.origin_project_id == project)))
            if accessible != ids:
                raise ValueError("Choose fixed sources available in this project.")
            facts = await snapshot_facts(db, ids)
            # A prepared web-view image is an alias for one view of its immutable parent.
            parents = {UUID(fact["meta"]["web_snapshot_id"]) for fact in facts.values()
                       if fact["meta"].get("origin") == "web_view" and fact["meta"].get("web_snapshot_id")}
            if parents - ids:
                owned = set(await db.scalars(select(SourceSnapshot.id).where(
                    SourceSnapshot.id.in_(parents - ids), SourceSnapshot.owner_id == owner,
                    SourceSnapshot.origin_project_id == project)))
                if owned != parents - ids:
                    raise ValueError("The webpage behind this view is unavailable in this project.")
                facts.update(await snapshot_facts(db, owned))
        total_acts = len(acts)
        if required.get("scene_count") is not None and total_acts != required["scene_count"]:
            raise ValueError(f"The user fixed {required['scene_count']} shots; received {total_acts}.")
        has_any_narration = any(shot.narration is not None for shot in media_shots) or any(
            mb.narration is not None for mb in blocks
        )
        if has_any_narration and voice_generation_forbidden(text, statements=statements):
            raise ValueError("The user explicitly disallowed narration generation. Use existing sources or native text instead.")
        narrated_motion = bool(blocks) and (
            has_any_narration or args.voiceover_snapshot_id is not None
            or any(shot.narration_snapshot_id for shot in media_shots)
        )
        if required.get("target_seconds") is not None and args.voiceover_snapshot_id is None and not narrated_motion:
            target_ticks = seconds_to_ticks(required["target_seconds"])
            planned_ticks = (sum(seconds_to_ticks(shot.duration_seconds or 0) for shot in media_shots)
                             + sum(seconds_to_ticks(block.duration_seconds) for block in blocks))
            # Allow ±15% (at least ±2.5s) beat/transition breathing room; 3000 ticks at 60000/s was only 0.05s!
            tolerance_ticks = max(seconds_to_ticks(2.5), int(target_ticks * 0.15))
            if planned_ticks and abs(planned_ticks - target_ticks) > tolerance_ticks:
                raise ValueError(
                    f"The ordered shots do not match the user's target duration "
                    f"(got {planned_ticks / DEFAULT_TIMEBASE:g}s, expected ~{target_ticks / DEFAULT_TIMEBASE:g}s)."
                )
        for field in ("aspect", "background", "fps"):
            if required.get(field) is not None and getattr(args, field) != required[field]:
                raise ValueError(f"The requested {field} does not match the user's fixed value.")
        if any(shot.skill_resource or shot.visual_component for shot in media_shots):
            from app.models.schemas import ExternalSkillReference
            from app.tools.video.components import component_bake_supported

            if not component_bake_supported():
                raise ValueError("Controlled Skill Generators are unavailable. Use fixed media or native text.")
            if any(shot.skill_resource for shot in media_shots) and not isinstance(
                getattr(turn, "explicit_skill", getattr(turn, "skill", None)), ExternalSkillReference
            ):
                raise ValueError("A controlled Generator requires the current bound external Skill.")
        creative_state, provenance, skill_loader, _ = _creation_context(db, turn)
        skill = await skill_loader() if skill_loader is not None else None
        package = skill.package if skill is not None else None
        if skill is not None:
            provenance["external_skill"] = skill.provenance
        width, height = {"16:9": (1920, 1080), "9:16": (1080, 1920), "1:1": (1080, 1080)}[args.aspect]
        comp_style = (
            CompositionStyle(
                preset_id=args.style_preset,
                accent_color=args.accent_color,
                canvas_bg=args.canvas_bg,
            )
            if args.style_preset is not None
            else None
        )
        effective_bg = args.background
        if comp_style is not None and "background" not in args.model_fields_set and required.get("background") is None:
            effective_bg = resolve_style_tokens(comp_style)["canvas_bg"]
        version_settings = VersionSettings(
            width=width, height=height, fps={"num": args.fps}, background=effective_bg, style=comp_style
        )
        content = CompositionContent(settings=version_settings, creative_state=creative_state).model_dump(mode="json")
        generator_resources = {}
        if media_shots:
            content["timeline"]["tracks"].append(
                Track(track_id="trk_main", kind="visual", role="main", order=0).model_dump(mode="json")
            )

        resolved_provider_voice_id: str | None = None
        if has_any_narration:
            from app.pipeline.voices import resolve_voice_id
            from app.platform.project_context import resolve_persona
            from app.tools.video.narration import DEFAULT_VIDEO_VOICE_ID, resolve_video_voice

            raw_voice_ref = args.voice_id
            if not raw_voice_ref:
                persona = await resolve_persona(db, turn.project)
                raw_voice_ref = resolve_video_voice(persona.voice if persona else None) or DEFAULT_VIDEO_VOICE_ID
            resolved_provider_voice_id, _ = await resolve_voice_id(
                db, voice_ref=raw_voice_ref, owner_id=owner, increment_use=True
            )
        narration_language = (args.narration_language or "").strip().lower()
        deferred_captions: list[tuple[str | None, int, int, str, Any, CaptionDerivation | SourceCaptionDerivation]] = []
        synthesized_shot_narration = False

        # Source selection can invoke a model. Keep the exact selected window for both timing and placement.
        prepared_shots = {}
        for index, act in enumerate(acts):
            if isinstance(act, FirstShot):
                shot, sentences = await _resolve_scene_source(act, facts)
                prepared_shots[index] = (shot, sentences, _scene_reading_ticks(shot, version_settings))

        async def append_shot(content: dict, index: int, duration_ticks: int | None = None) -> dict:
            nonlocal synthesized_shot_narration
            shot, sentences, source_duration = prepared_shots[index]
            scene_id = f"scene_{index + 1}"
            shot_rate = version_settings.timebase
            shot_narr_prep: dict[str, Any] | None = None
            shot_eff_lang: str | None = None
            shot_voice_id: str | None = None
            if shot.narration is not None and not args.voiceover_snapshot_id:
                shot_eff_lang = (
                    (shot.narration_language or "").strip().lower()
                    or narration_language
                    or detect_text_language(strip_pause_tags(shot.narration))
                )
                shot_voice_id = resolved_provider_voice_id
                if shot.narration_voice_id:
                    from app.pipeline.voices import resolve_voice_id

                    shot_voice_id, _ = await resolve_voice_id(
                        db, voice_ref=shot.narration_voice_id, owner_id=owner, increment_use=True
                    )
                assert shot_voice_id is not None and shot_eff_lang is not None
                shot_narr_prep = await _prepare_motion_block_narration(
                    db,
                    project=turn.project,
                    text=shot.narration,
                    provider_voice_id=shot_voice_id,
                    language=shot_eff_lang,
                    execution_id=identity,
                    scene_id=scene_id,
                )
            eff_duration_ticks = duration_ticks or source_duration
            if (
                shot_narr_prep is not None
                and shot_narr_prep["mode"] == "prepared"
                and duration_ticks is None
                and shot.snapshot_id is None
            ):
                measured_ticks = seconds_to_ticks(float(shot_narr_prep["duration_s"]) + 0.45, shot_rate)
                eff_duration_ticks = max(eff_duration_ticks, measured_ticks)

            updates: dict[str, Any] = {"scene_id": scene_id}
            if eff_duration_ticks != source_duration:
                updates["duration_seconds"] = eff_duration_ticks / shot_rate
            if shot_narr_prep is not None and shot_narr_prep["mode"] == "prepared":
                updates["narration"] = None
            elif shot.narration is not None:
                if shot_voice_id and not shot.narration_voice_id:
                    updates["narration_voice_id"] = shot_voice_id
                if shot_eff_lang and not shot.narration_language:
                    updates["narration_language"] = shot_eff_lang
            raw_shot_narration = shot.narration
            shot = shot.model_copy(update=updates)
            start = content["scenes"][-1]["range"]["end"] if content["scenes"] else 0
            end = start + eff_duration_ticks
            content["scenes"].append(Scene(
                scene_id=scene_id, range=TimeRange(start=start, end=end),
                intent=shot.headline or args.name,
            ).model_dump(mode="json"))
            content = await _expand_scene_authoring(content, shot, facts, owner, caption_sentences=sentences)
            if shot.visual_component is not None:
                candidate = CompositionContent.model_validate(content)
                scene = next(s for s in candidate.scenes if s.scene_id == shot.scene_id)
                ops, _, digests = await visual_component_ops(
                    db, owner_id=owner, project_id=project, content=candidate, args=shot.visual_component,
                    clip_id=f"clp_{scene.scene_id}_component", scene_id=scene.scene_id, span=scene.range,
                )
                content = apply_ops(candidate, ops, digests).model_dump(mode="json")
            if shot_narr_prep is not None and shot_narr_prep["mode"] == "prepared" and raw_shot_narration:
                synthesized_shot_narration = True
                candidate = CompositionContent.model_validate(content)
                snap = shot_narr_prep["snapshot"]
                shot_digests = {b.snapshot_id: b.snapshot_digest for b in candidate.sources if b.snapshot_digest}
                shot_digests[snap.id] = snap.digest
                shot_audio_ops: list[Any] = []
                dialogue_track = next(
                    (t for t in candidate.timeline.tracks if t.kind == "audio" and t.role == "dialogue"),
                    None,
                )
                if dialogue_track is None:
                    dialogue_track = Track(
                        track_id="trk_dialogue",
                        kind="audio",
                        role="dialogue",
                        order=max((t.order for t in candidate.timeline.tracks if t.kind == "audio"), default=-1) + 1,
                        clips=[],
                    )
                    shot_audio_ops.append(AddTrack(op="add_track", track=dialogue_track))
                if snap.id not in {b.snapshot_id for b in candidate.sources}:
                    shot_audio_ops.append(BindSource(op="bind_source", snapshot_id=snap.id))
                lead = seconds_to_ticks(0.15, shot_rate)
                audio_out_ticks = source_ticks_to_output_ticks(snap.duration_ticks, shot_rate)
                speech_start = start + lead if start + lead + audio_out_ticks <= end else start
                avail_out = max(1, end - speech_start)
                used_src_ticks = min(
                    snap.duration_ticks,
                    output_ticks_to_source_ticks(min(audio_out_ticks, avail_out), shot_rate),
                )
                speech_end = speech_start + source_ticks_to_output_ticks(used_src_ticks, shot_rate)
                if speech_end > end:
                    used_src_ticks = max(1, used_src_ticks - 1)
                    speech_end = speech_start + source_ticks_to_output_ticks(used_src_ticks, shot_rate)
                shot_audio_ops.append(
                    AddClip(
                        op="add_clip",
                        track_id=dialogue_track.track_id,
                        clip=Clip(
                            clip_id=f"clp_vo_{scene_id}",
                            range=TimeRange(start=speech_start, end=speech_end),
                            scene_id=scene_id,
                            source=ClipSource(
                                snapshot_id=snap.id,
                                snapshot_digest=snap.digest,
                                source_range=TimeRange(start=0, end=used_src_ticks),
                            ),
                            object=AudioObject(
                                kind="audio",
                                object_id=f"obj_vo_{scene_id}",
                                gain_db=0.0,
                            ),
                            animations=[],
                        ),
                    )
                )
                content = apply_ops(candidate, shot_audio_ops, shot_digests).model_dump(mode="json")
                timed_phrases, is_bilingual = build_motion_block_caption_phrases(
                    raw_shot_narration,
                    cues=shot_narr_prep["cues"],
                    duration_ms=shot_narr_prep["duration_s"] * 1000,
                    language=shot_eff_lang or narration_language or "en",
                    caption_translations=None,
                    caption_text=None,
                    measured_words=False,
                )
                caption_style = _resolve_create_caption_style(
                    candidate.settings,
                    caption_preset=args.caption_preset,
                    caption_font_id=args.caption_font_id,
                    is_bilingual=is_bilingual,
                )
                prev_end = speech_start
                for phrase_index, phrase in enumerate(timed_phrases, 1):
                    cs = max(
                        prev_end,
                        speech_start + seconds_to_ticks(phrase.time_begin_ms / 1000.0, shot_rate),
                    )
                    ce = min(
                        speech_end,
                        speech_start + seconds_to_ticks(phrase.time_end_ms / 1000.0, shot_rate),
                    )
                    src_s = min(used_src_ticks, output_ticks_to_source_ticks(cs - speech_start, shot_rate))
                    src_e = min(used_src_ticks, output_ticks_to_source_ticks(ce - speech_start, shot_rate))
                    cs = speech_start + source_ticks_to_output_ticks(src_s, shot_rate)
                    ce = speech_start + source_ticks_to_output_ticks(src_e, shot_rate)
                    if ce <= cs:
                        continue
                    display_caption = format_caption_punctuation(phrase.text) or phrase.text
                    deferred_captions.append(
                        (scene_id, cs, ce, display_caption, caption_style, SourceCaptionDerivation(
                            snapshot_id=snap.id, snapshot_digest=snap.digest,
                            sentence_id=f"{scene_id}_p{phrase_index}",
                            source_range=TimeRange(start=src_s, end=src_e),
                            source_text_digest=speech_text_digest(display_caption.split("\n", 1)[0]),
                            alignment="minimax-t2a-v2-sentence-v1",
                        ))
                    )
                    narration_phrase_map.setdefault(f"clp_vo_{scene_id}", []).append({
                        "text": phrase.text.split("\n", 1)[0],
                        "start_seconds": round(cs / shot_rate, 3),
                        "end_seconds": round(ce / shot_rate, 3),
                    })
                    prev_end = ce
            placement = shot.skill_resource
            if placement is None:
                return content
            placement = placement.model_copy(update={
                "scene_id": shot.scene_id,
                "track_id": placement.track_id or "trk_main",
                "clip_id": placement.clip_id or f"clp_{shot.scene_id}_skill",
            })
            tracks = content["timeline"]["tracks"]
            if not any(track["track_id"] == placement.track_id for track in tracks):
                tracks.append(Track(
                    track_id=placement.track_id, kind="visual", role="main",
                    order=max((track["order"] for track in tracks), default=-1) + 1,
                ).model_dump(mode="json"))
            content, declaration_digest = await _place_skill_generator(
                db, owner_id=owner, project_id=project, content=content,
                placement=placement, skill=skill, package=package,
            )
            generator_resources[placement.clip_id] = {
                "resource_id": placement.resource_id,
                "declaration_digest": declaration_digest,
                "skill_version_id": str(skill.version.id),
            }
            return content

        first_block = next((i for i, act in enumerate(acts) if isinstance(act, FirstMotionBlock)), len(acts))
        for index in range(first_block):
            content = await append_shot(content, index)
        if blocks:
            comp_content = CompositionContent.model_validate(content)
            rate = comp_content.settings.timebase
            cursor_ticks = max(
                [clip.range.end for track in comp_content.timeline.tracks for clip in track.clips]
                + [scene.range.end for scene in comp_content.scenes]
                + [0]
            )
            remaining_acts = acts[first_block:]
            placed_blocks: list[tuple[str, str, int, int, FirstMotionBlock]] = []
            bound_digests: dict[UUID, str] = {
                b.snapshot_id: b.snapshot_digest
                for b in comp_content.sources
                if b.snapshot_digest
            }

            deferred_visual_descriptions: list[tuple[str, str]] = []
            voiceover = None
            if args.voiceover_snapshot_id:
                from app.tools.video.narration import snapshot_narration_cues

                voiceover = await db.scalar(select(SourceSnapshot).where(
                    SourceSnapshot.id == args.voiceover_snapshot_id, SourceSnapshot.owner_id == owner,
                    SourceSnapshot.origin_project_id == project, SourceSnapshot.kind == "audio",
                ))
                if voiceover is None or not voiceover.storage_key or not voiceover.duration_ticks:
                    raise ValueError("The fixed voiceover audio snapshot is unavailable in this project.")
                script, raw_cues = await snapshot_narration_cues(db, voiceover)
                if not script or not raw_cues:
                    raise ValueError("Voiceover requires the recorded transcript and word timings.")
                recording_seconds = voiceover.duration_ticks / SOURCE_TIMEBASE
                global_cues = measured_narration_cues(raw_cues, recording_seconds)
                timed_script = "".join(cue["text"] for cue in global_cues)
                if "".join(strip_pause_tags(script).split()) != "".join(timed_script.split()):
                    raise ValueError("Voiceover word timings must cover the complete recorded transcript.")
                timed_acts = []
                for index, act in enumerate(remaining_acts, start=first_block):
                    if isinstance(act, FirstShot):
                        duration = prepared_shots[index][2] / rate
                        act = act.model_copy(update={"duration_seconds": duration})
                    timed_acts.append(act)
                ranges = _voiceover_block_ranges(timed_acts, script, global_cues, recording_seconds,
                                                 cursor_ticks, rate)
            for offset, act in enumerate(remaining_acts):
                scene_index = first_block + offset + 1
                if isinstance(act, FirstShot):
                    span = ranges[offset][1] - ranges[offset][0] if voiceover is not None else None
                    updated = await append_shot(comp_content.model_dump(mode="json"), scene_index - 1, span)
                    comp_content = CompositionContent.model_validate(updated)
                    cursor_ticks = comp_content.scenes[-1].range.end
                    bound_digests.update({b.snapshot_id: b.snapshot_digest for b in comp_content.sources})
                    continue
                idx = len(placed_blocks)
                mb = act
                resolved_props, resolved_resources = await resolve_motion_block_resources(
                    db,
                    owner_id=owner,
                    project_id=project,
                    block_id=mb.block_id,
                    props=mb.props,
                    resources=mb.resources,
                    view_id=mb.view_id,
                    validate_props=False,
                )
                for res in resolved_resources:
                    bound_digests[UUID(res["snapshot_id"])] = res["snapshot_digest"]

                scene_id = f"scene_{scene_index}"
                eff_duration_s = mb.duration_seconds
                narr_prep: dict[str, Any] | None = None
                eff_lang = (
                    (narration_language or detect_text_language(strip_pause_tags(mb.narration)))
                    if mb.narration is not None
                    else None
                )
                if mb.narration is not None:
                    assert resolved_provider_voice_id is not None and eff_lang is not None
                    narr_prep = await _prepare_motion_block_narration(
                        db,
                        project=turn.project,
                        text=mb.narration,
                        provider_voice_id=resolved_provider_voice_id,
                        language=eff_lang,
                        execution_id=identity,
                        scene_id=scene_id,
                        speed=mb.voice_speed,
                        emotion=mb.voice_emotion,
                    )
                    if narr_prep["mode"] == "prepared":
                        measured_s = float(narr_prep["duration_s"])
                        has_visual_callout = bool(resolved_props.get("callout_steps"))
                        if has_visual_callout:
                            eff_duration_s = max(mb.duration_seconds, measured_s + 0.45)
                        else:
                            eff_duration_s = max(
                                measured_s + 0.45,
                                min(mb.duration_seconds, measured_s + 1.5),
                            )

                prepared = narr_prep is not None and narr_prep["mode"] == "prepared"
                local_text = mb.narration
                local_cues = narr_prep["cues"] if prepared else None
                spoken_seconds = narr_prep["duration_s"] if prepared else None
                speech_lead = 0.15 if mb.narration else 0.0
                if voiceover:
                    cursor_ticks, cut_end = ranges[offset]
                    eff_duration_s = (cut_end - cursor_ticks) / rate
                    local_text, local_cues, speech_lead, spoken_seconds = local_narration_window(
                        global_cues, 0.15 - cursor_ticks / rate, eff_duration_s,
                    )

                act_warnings = []
                resolved_props = resolve_motion_block_cue_phrases(
                    mb.block_id,
                    resolved_props,
                    narration=local_text,
                    cues=local_cues,
                    duration_s=eff_duration_s,
                    speech_lead_s=speech_lead,
                    language=eff_lang,
                    spoken_seconds=spoken_seconds,
                    acoustic_edges=voiceover is not None,
                    warnings=act_warnings,
                )
                validate_motion_block_props(mb.block_id, coerce_motion_block_props(mb.block_id, resolved_props))

                dur_ticks = seconds_to_ticks(eff_duration_s, rate)
                if dur_ticks <= 0:
                    raise ValueError("Motion block duration must be at least one composition tick.")
                start = cursor_ticks
                end = start + dur_ticks
                cursor_ticks = end
                intent_label = str(
                    resolved_props.get("headline")
                    or resolved_props.get("title")
                    or resolved_props.get("brand_name")
                    or resolved_props.get("quote")
                    or args.name
                )[:120]
                clip_id = f"clp_mg_{idx + 1}"
                sync_warnings.extend({"act_index": scene_index, "clip_id": clip_id, "block_id": mb.block_id, **w}
                                     for w in act_warnings)
                object_id = f"obj_mg_{idx + 1}"
                block_ops = motion_block_ops(
                    comp_content,
                    block_id=mb.block_id,
                    props=resolved_props,
                    resources=resolved_resources,
                    clip_id=clip_id,
                    object_id=object_id,
                    scene_id=scene_id,
                    start=start,
                    end=end,
                )

                scene_speech_ids: list[str] = []
                extra_audio_ops: list[Any] = []
                # A continuous recording and its captions belong to the timeline, across scene cuts.
                audio_scene, audio_text = scene_id, mb.narration
                audio_start, audio_end = start, end
                translations, caption_text = mb.caption_translations, mb.caption_text
                if voiceover is not None and idx == 0:
                    narr_prep = {"mode": "prepared", "snapshot": voiceover, "cues": global_cues,
                                 "duration_s": recording_seconds}
                    audio_scene, audio_text = None, script
                    audio_start = 0
                    audio_end = seconds_to_ticks(0.15, rate) + source_ticks_to_output_ticks(voiceover.duration_ticks, rate)
                    translations = [line for block in blocks for line in block.caption_translations or []]
                    caption_text = None
                if narr_prep is not None:
                    dialogue_track = next(
                        (t for t in comp_content.timeline.tracks if t.kind == "audio" and t.role == "dialogue"),
                        None,
                    )
                    if dialogue_track is None:
                        dialogue_track = Track(
                            track_id="trk_dialogue",
                            kind="audio",
                            role="dialogue",
                            order=max((t.order for t in comp_content.timeline.tracks if t.kind == "audio"), default=-1) + 1,
                            clips=[],
                        )
                        extra_audio_ops.append(AddTrack(op="add_track", track=dialogue_track))

                    if narr_prep["mode"] == "prepared":
                        snap = narr_prep["snapshot"]
                        audio_id = audio_scene or "continuous"
                        bound_digests[snap.id] = snap.digest
                        if snap.id not in {b.snapshot_id for b in comp_content.sources}:
                            extra_audio_ops.append(BindSource(op="bind_source", snapshot_id=snap.id))
                        lead = seconds_to_ticks(0.15, rate)
                        audio_out_ticks = source_ticks_to_output_ticks(snap.duration_ticks, rate)
                        speech_start = audio_start + lead if audio_start + lead + audio_out_ticks <= audio_end else audio_start
                        avail_out = max(1, audio_end - speech_start)
                        used_src_ticks = min(
                            snap.duration_ticks,
                            output_ticks_to_source_ticks(min(audio_out_ticks, avail_out), rate),
                        )
                        speech_end = speech_start + source_ticks_to_output_ticks(used_src_ticks, rate)
                        if speech_end > audio_end:
                            used_src_ticks = max(1, used_src_ticks - 1)
                            speech_end = speech_start + source_ticks_to_output_ticks(used_src_ticks, rate)
                        extra_audio_ops.append(
                            AddClip(
                                op="add_clip",
                                track_id=dialogue_track.track_id,
                                clip=Clip(
                                    clip_id=f"clp_vo_{audio_id}",
                                    range=TimeRange(start=speech_start, end=speech_end),
                                    scene_id=audio_scene,
                                    source=ClipSource(
                                        snapshot_id=snap.id,
                                        snapshot_digest=snap.digest,
                                        source_range=TimeRange(start=0, end=used_src_ticks),
                                    ),
                                    object=AudioObject(
                                        kind="audio",
                                        object_id=f"obj_vo_{audio_id}",
                                        gain_db=0.0,
                                    ),
                                    animations=[],
                                ),
                            )
                        )
                        timed_phrases, is_bilingual = build_motion_block_caption_phrases(
                            audio_text,
                            cues=narr_prep["cues"],
                            duration_ms=narr_prep["duration_s"] * 1000,
                            language=eff_lang or narration_language or "en",
                            caption_translations=translations,
                            caption_text=caption_text,
                            measured_words=voiceover is not None,
                        )
                        caption_style = _resolve_create_caption_style(
                            comp_content.settings,
                            caption_preset=args.caption_preset,
                            caption_font_id=args.caption_font_id,
                            is_bilingual=is_bilingual,
                        )
                        prev_end = speech_start
                        for phrase_index, phrase in enumerate(timed_phrases, 1):
                            cs = max(
                                prev_end,
                                speech_start + seconds_to_ticks(phrase.time_begin_ms / 1000.0, rate),
                            )
                            ce = min(
                                speech_end,
                                speech_start + seconds_to_ticks(phrase.time_end_ms / 1000.0, rate),
                            )
                            src_s = min(used_src_ticks, output_ticks_to_source_ticks(cs - speech_start, rate))
                            src_e = min(used_src_ticks, output_ticks_to_source_ticks(ce - speech_start, rate))
                            cs = speech_start + source_ticks_to_output_ticks(src_s, rate)
                            ce = speech_start + source_ticks_to_output_ticks(src_e, rate)
                            if ce <= cs:
                                continue
                            display_caption = format_caption_punctuation(phrase.text) or phrase.text
                            deferred_captions.append(
                                (audio_scene, cs, ce, display_caption, caption_style, SourceCaptionDerivation(
                                    snapshot_id=snap.id, snapshot_digest=snap.digest,
                                    sentence_id=f"{audio_id}_p{phrase_index}",
                                    source_range=TimeRange(start=src_s, end=src_e),
                                    source_text_digest=speech_text_digest(display_caption.split("\n", 1)[0]),
                                    alignment="minimax-t2a-v2-sentence-v1",
                                ))
                            )
                            narration_phrase_map.setdefault(f"clp_vo_{audio_id}", []).append({
                                "text": phrase.text.split("\n", 1)[0],
                                "start_seconds": round(cs / rate, 3),
                                "end_seconds": round(ce / rate, 3),
                            })
                            prev_end = ce
                    else:
                        assert resolved_provider_voice_id is not None and eff_lang is not None
                        speech_clip_id = f"clp_speech_{scene_id}"
                        speech_obj_id = f"obj_speech_{scene_id}"
                        scene_speech_ids.append(speech_clip_id)
                        extra_audio_ops.append(
                            AddClip(
                                op="add_clip",
                                track_id=dialogue_track.track_id,
                                clip=Clip(
                                    clip_id=speech_clip_id,
                                    range=TimeRange(start=start, end=end),
                                    scene_id=scene_id,
                                    source=None,
                                    object=SpeechObject(
                                        kind="speech",
                                        object_id=speech_obj_id,
                                        text=mb.narration,
                                        voice_id=resolved_provider_voice_id,
                                        language=eff_lang,
                                        speed=mb.voice_speed,
                                        emotion=mb.voice_emotion,
                                        gain_db=0.0,
                                    ),
                                    animations=[],
                                ),
                            )
                        )
                        pending_line2: str | None = None
                        clean_narr = strip_pause_tags(mb.narration)
                        if mb.caption_translations:
                            cleaned_trans = [t.strip() for t in mb.caption_translations if t and t.strip()]
                            if cleaned_trans:
                                pending_line2 = " ".join(cleaned_trans)
                        elif mb.caption_text and mb.caption_text.strip():
                            lines = [ln.strip() for ln in mb.caption_text.splitlines() if ln.strip()]
                            if len(lines) >= 2:
                                pending_line2 = " ".join(lines[1:])
                            elif len(lines) == 1 and detect_text_language(lines[0]) != detect_text_language(clean_narr, hint=eff_lang):
                                pending_line2 = lines[0]
                        caption_display = f"{clean_narr}\n{pending_line2}" if pending_line2 else clean_narr
                        caption_style = _resolve_create_caption_style(
                            comp_content.settings,
                            caption_preset=args.caption_preset,
                            caption_font_id=args.caption_font_id,
                            is_bilingual=pending_line2 is not None,
                        )
                        derivation = CaptionDerivation(
                            speech_object_id=speech_obj_id,
                            state="derived",
                            source_text_digest=speech_text_digest(mb.narration),
                            alignment="minimax-t2a-v2-sentence-v1",
                        )
                        deferred_captions.append(
                            (scene_id, start, end, caption_display, caption_style, derivation)
                        )

                comp_content = apply_ops(
                    comp_content,
                    [
                        AddScene(
                            op="add_scene",
                            scene=Scene(
                                scene_id=scene_id,
                                range=TimeRange(start=start, end=end),
                                intent=intent_label,
                                visual_description=mb.visual_description.strip() if mb.visual_description else None,
                                speech_clip_ids=scene_speech_ids,
                            ),
                        ),
                        *block_ops,
                        *extra_audio_ops,
                    ],
                    bound_digests,
                )
                landed_track_id = next(
                    (
                        t.track_id
                        for t in comp_content.timeline.tracks
                        if any(c.clip_id == clip_id for c in t.clips)
                    ),
                    "",
                )
                placed_blocks.append((clip_id, landed_track_id, start, end, mb))
                if mb.visual_description and mb.visual_description.strip():
                    deferred_visual_descriptions.append((scene_id, mb.visual_description.strip()))

            transition_ops = []
            for idx in range(len(placed_blocks) - 1):
                from_id, from_track, from_start, from_end, mb = placed_blocks[idx]
                to_id, to_track, to_start, to_end, _ = placed_blocks[idx + 1]
                if mb.transition_after is None:
                    continue
                if from_track != to_track or from_end != to_start:
                    continue
                max_dur = min(from_end - from_start, to_end - to_start) // 2
                trn_ticks = min(seconds_to_ticks(mb.transition_duration_seconds, rate), max_dur)
                if trn_ticks > 0:
                    transition_ops.append(
                        SetTransition(
                            op="set_transition",
                            transition=Transition(
                                transition_id=f"trn_mg_{idx + 1}",
                                from_clip_id=from_id,
                                to_clip_id=to_id,
                                kind=mb.transition_after,
                                duration=trn_ticks,
                                alignment="center",
                            ),
                        )
                    )
            if transition_ops:
                comp_content = apply_ops(comp_content, transition_ops, bound_digests)
            if deferred_visual_descriptions:
                comp_content = apply_ops(
                    comp_content,
                    [
                        UpdateScene(
                            op="update_scene",
                            scene_id=v_scene_id,
                            visual_description=v_desc,
                        )
                        for v_scene_id, v_desc in deferred_visual_descriptions
                    ],
                    bound_digests,
                )
            content = comp_content.model_dump(mode="json")

        if deferred_captions:
            comp_content = CompositionContent.model_validate(content)
            cap_digests = {b.snapshot_id: b.snapshot_digest for b in comp_content.sources if b.snapshot_digest}
            caption_ops: list[Any] = []
            cap_track = next(
                (t for t in comp_content.timeline.tracks if t.kind == "visual" and t.role == "caption"),
                None,
            )
            if cap_track is None:
                cap_track = Track(
                    track_id="trk_caption",
                    kind="visual",
                    role="caption",
                    order=max((t.order for t in comp_content.timeline.tracks if t.kind == "visual"), default=-1) + 1,
                    clips=[],
                )
                caption_ops.append(AddTrack(op="add_track", track=cap_track))
            cap_layout = text_safe_layout(
                comp_content.settings.width, comp_content.settings.height, "bottom", role="caption"
            )
            for cap_idx, (c_scene_id, c_start, c_end, c_text, c_style, c_deriv) in enumerate(deferred_captions, start=1):
                caption_ops.append(
                    AddClip(
                        op="add_clip",
                        track_id=cap_track.track_id,
                        clip=Clip(
                            clip_id=f"clp_cap_{cap_idx}",
                            range=TimeRange(start=c_start, end=c_end),
                            scene_id=c_scene_id,
                            source=None,
                            object=TextObject(
                                kind="text",
                                object_id=f"obj_cap_{cap_idx}",
                                text=c_text,
                                layout=cap_layout,
                                style=c_style,
                                caption=c_deriv,
                            ),
                            animations=[],
                        ),
                    )
                )
            comp_content = apply_ops(comp_content, caption_ops, cap_digests)
            content = comp_content.model_dump(mode="json")

        if args.music_id is not None:
            from app.skills.blueprint import music_clips_for_window
            from app.tools.video.preparation import snapshot_music_track

            comp_content = CompositionContent.model_validate(content)
            track_row = await db.get(Music, args.music_id)
            if track_row is None or track_row.status == "archived" or not (
                track_row.is_public or track_row.scope == "platform" or track_row.generated_by_user_id == owner
            ):
                raise ValueError(f"Music {args.music_id} is unavailable.")
            bgm_snap = await snapshot_music_track(db, track_row, owner_id=owner)
            if bgm_snap.origin_project_id is None:
                bgm_snap.origin_project_id = project
            track_row.use_count = int(track_row.use_count or 0) + 1
            await db.flush()

            total_ticks = max(
                (clip.range.end for trk in comp_content.timeline.tracks for clip in trk.clips),
                default=0,
            )
            if total_ticks > 0:
                eff_bgm_gain = args.bgm_gain_db
                bgm_source_start_ticks = (
                    output_ticks_to_source_ticks(
                        round(args.bgm_source_start_seconds * comp_content.settings.timebase),
                        comp_content.settings.timebase,
                    )
                    if args.bgm_source_start_seconds > 0
                    else 0
                )
                bgm_clips = music_clips_for_window(
                    settings=comp_content.settings,
                    start=0,
                    end=total_ticks,
                    source_id=bgm_snap.id,
                    digest=bgm_snap.digest,
                    source_ticks=bgm_snap.duration_ticks,
                    id_stem="create_bgm",
                    gain_db=eff_bgm_gain,
                    fade_in_seconds=0.8,
                    fade_out_seconds=1.5,
                    source_start_ticks=bgm_source_start_ticks,
                )
                bgm_ops: list[Any] = []
                bound_digests_bgm = {
                    b.snapshot_id: b.snapshot_digest
                    for b in comp_content.sources
                    if b.snapshot_digest
                }
                bound_digests_bgm[bgm_snap.id] = bgm_snap.digest
                if bgm_snap.id not in {b.snapshot_id for b in comp_content.sources}:
                    bgm_ops.append(BindSource(op="bind_source", snapshot_id=bgm_snap.id))
                music_track = next(
                    (t for t in comp_content.timeline.tracks if t.kind == "audio" and t.role == "music"),
                    None,
                )
                if music_track is None:
                    music_track = Track(
                        track_id="trk_music",
                        kind="audio",
                        role="music",
                        order=max((t.order for t in comp_content.timeline.tracks if t.kind == "audio"), default=-1) + 1,
                        clips=[],
                    )
                    bgm_ops.append(AddTrack(op="add_track", track=music_track))
                for bc in bgm_clips:
                    bgm_ops.append(AddClip(op="add_clip", track_id=music_track.track_id, clip=bc))
                comp_content = apply_ops(comp_content, bgm_ops, bound_digests_bgm)
                content = comp_content.model_dump(mode="json")
        if generator_resources:
            provenance["skill_generator_resources"] = generator_resources
        if required.get("target_seconds") is not None:
            total_ticks = max(
                (clip["range"]["end"] for track in content["timeline"]["tracks"] for clip in track["clips"]),
                default=0,
            )
            target_ticks = seconds_to_ticks(required["target_seconds"])
            # Narrated timelines with synthesized TTS stretch naturally to avoid truncating speech.
            if not (narrated_motion or synthesized_shot_narration) and abs(total_ticks - target_ticks) > 3000:
                raise ValueError("The assembled work does not match the user's fixed total duration.")
        activity = await db.scalar(select(Message.id).where(Message.turn_id == opening.id,
                                   Message.intent["frame"]["call_id"].astext == current_call_id(),
                                   Message.intent["frame"]["status"].astext == "active").limit(1))
        opening.intent = {**(opening.intent or {}), "editor_commits": [*markers, {
            "request": identity, "tool": "create_video", "fingerprint": fingerprint,
            "activity_row": str(activity) if activity else None,
            **({"sync_warnings": sync_warnings} if sync_warnings else {}),
            **({"narration_phrases": narration_phrase_map} if narration_phrase_map else {}),
        }]}
        _, saved, _ = await apply_composition_edits(db, owner_id=owner, origin_project_id=project,
                                                    name=args.name, content=content, request_id=identity,
                                                    skill_provenance=provenance or None)
        if args.name and turn.conversation_id:
            from app.chat.titles import refine_title_from_composition, should_auto_upgrade_title
            from app.models.tables import Conversation

            conv_row = await db.get(Conversation, turn.conversation_id)
            proj_row = await db.get(Project, project)
            conv_ctx = conv_row.context or {} if conv_row is not None else {}
            if conv_row is not None and should_auto_upgrade_title(
                conv_row.title,
                auto_title=conv_ctx.get("auto_title"),
                user_edited=bool(conv_row.title_user_edited or conv_ctx.get("title_user_edited")),
            ):
                refined = refine_title_from_composition(
                    args.name,
                    project_title=proj_row.title if proj_row is not None else None,
                )
                if refined:
                    conv_row.title = refined
                    conv_row.context = {
                        **conv_ctx,
                        "auto_title": refined,
                        "title_stage": "composition",
                    }
    settle = getattr(turn, "_settle_pending_by_disposition", None) or getattr(turn, "_settle_by_disposition", None)
    if settle is not None:
        await settle(args.pending_disposition)
    read = await video_version_read(db, owner_id=owner, version_id=saved.id)
    turn._video_presentation_pending = read
    from app.chat.editor import _remember_labels

    rate_saved = saved.settings["timebase"]
    created_clip_facts = [
        {
            "clip_id": clip["clip_id"],
            "object_id": clip["object"]["object_id"],
            "start_seconds": clip["range"]["start"] / rate_saved,
            "end_seconds": clip["range"]["end"] / rate_saved,
        }
        for track in saved.timeline["tracks"]
        for clip in track["clips"]
    ]
    _remember_labels(
        turn,
        created_clip_facts,
        saved.id,
        saved.content_digest,
        saved.version,
        composition_id=saved.composition_id,
    )
    total_duration_seconds = max(
        (clip["range"]["end"] / rate_saved for track in saved.timeline["tracks"] for clip in track["clips"]),
        default=0.0,
    )
    visual_cues = []
    warnings = list(sync_warnings)
    act_indices = {s["scene_id"]: i for i, s in enumerate(saved.scenes, 1)}
    for track in saved.timeline["tracks"]:
        for clip in track["clips"]:
            obj = clip["object"]
            if obj["kind"] != "motion_block":
                continue
            start = clip["range"]["start"] / rate_saved
            duration = clip["range"]["end"] / rate_saved - start
            block_id, props = obj["block_id"], obj["props"]
            context = {"act_index": act_indices[clip["scene_id"]], "clip_id": clip["clip_id"], "block_id": block_id}
            events = _visual_cues(block_id, props)
            visual_cues.extend({**context, "kind": kind, "label": label, "at_seconds": round(start + at, 3)}
                               for at, kind, label in events if 0 <= at < duration)
    duration_meta: dict[str, Any] = {}
    if blocks and required.get("target_seconds") is not None:
        target_s = float(required["target_seconds"])
        tolerance_s = max(6.0, target_s * 0.35)
        delta_s = total_duration_seconds - target_s
        duration_meta["target_seconds"] = target_s
        if abs(delta_s) <= tolerance_s:
            duration_meta["duration_status"] = "within_natural_tolerance"
        else:
            duration_meta["duration_status"] = "over_target" if delta_s > 0 else "under_target"
    return {
        "composition_id": str(saved.composition_id),
        "version_id": str(saved.id),
        "version": saved.version,
        "content_digest": saved.content_digest,
        "duration_seconds": total_duration_seconds,
        "resolved_visual_cues": sorted(visual_cues, key=lambda event: event["at_seconds"])[:32],
        "sync_warnings": warnings,
        **duration_meta,
        "workbench_link": f"#workbench:version/{saved.id}",
        "storyboard_link": f"#workbench:storyboard/{saved.id}",
        "saved": True,
        "shots": [
            {
                "seconds": (clip["range"]["end"] - clip["range"]["start"]) / rate_saved,
                "text": clip["object"]["text"],
                "color": clip["object"]["style"]["color"],
                "animated": bool(clip["animations"]),
            }
            for track in saved.timeline["tracks"]
            for clip in track["clips"]
            if clip["object"]["kind"] == "text"
        ],
        "motion_blocks": [
            {
                "clip_id": clip["clip_id"],
                "block_id": clip["object"]["block_id"],
                "start_seconds": clip["range"]["start"] / rate_saved,
                "end_seconds": clip["range"]["end"] / rate_saved,
            }
            for track in saved.timeline["tracks"]
            for clip in track["clips"]
            if clip["object"]["kind"] == "motion_block"
        ],
        "narration_clips": [
            {
                "clip_id": clip["clip_id"],
                "kind": clip["object"]["kind"],
                "start_seconds": clip["range"]["start"] / rate_saved,
                "end_seconds": clip["range"]["end"] / rate_saved,
                **(
                    {"spoken_phrases": narration_phrase_map[clip["clip_id"]]}
                    if clip["clip_id"] in narration_phrase_map
                    else {}
                ),
            }
            for track in saved.timeline["tracks"]
            if track["kind"] == "audio" and track["role"] == "dialogue"
            for clip in track["clips"]
        ],
        "bgm_clips": [
            {
                "clip_id": clip["clip_id"],
                "gain_db": clip["object"].get("gain_db"),
                "start_seconds": clip["range"]["start"] / rate_saved,
                "end_seconds": clip["range"]["end"] / rate_saved,
            }
            for track in saved.timeline["tracks"]
            if track["kind"] == "audio" and track["role"] == "music"
            for clip in track["clips"]
        ],
    }
