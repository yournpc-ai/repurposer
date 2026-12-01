"""Save an editable first version from ordered shots through the Composition store."""
import re
from typing import Annotated, Any, Literal
from uuid import UUID, uuid5

from pydantic import WithJsonSchema, BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema
from sqlalchemy import select

from app.agents.tool_progress import current_call_id
from app.chat.visual_components import VisualComponentArgs, visual_component_ops
from app.editing.edits import AddClip, AddTrack, BindSource, apply_ops
from app.editing.revisions import text_safe_layout
from app.editing.caption_timing import (
    build_shot_caption_phrases,
    detect_text_language,
    format_caption_punctuation,
    strip_pause_tags,
)
from app.editing.schemas import (
    AudioObject,
    CaptionDerivation,
    Clip,
    ClipSource,
    CompositionContent,
    Scene,
    SourceCaptionDerivation,
    SpeechObject,
    TextObject,
    TimeRange,
    Track,
    VersionSettings,
    VoiceEmotion,
    speech_text_digest,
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
    output_ticks_to_source_ticks,
    seconds_to_ticks,
    source_ticks_to_output_ticks,
)
from app.models.schemas import canonical_json_hash
from app.models.tables import Composition, CompositionVersion, Message, Music, Project, SourceSnapshot
from app.tools.video.design import (
    CompositionSceneAuthoring,
    _resolve_scene_source,
    _scene_reading_ticks,
    _expand_scene_authoring,
    _place_skill_generator,
)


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
    caption_translations: list[str] | None = Field(default=None, max_length=16, description="Ordered second-language lines for the spoken phrases in this shot.")
    text_color: str = Field(default="#FFFFFF", pattern=r"^#[0-9A-Fa-f]{6}$")
    title_motion: Literal["static", "entrance"] = "static"
    source_motion: Literal["hold", "push"] = Field(
        default="hold",
        description="Hold preserves the source framing, including motion already recorded in footage. "
                    "Push adds animated camera movement. Choose it only for an intended extra camera push.",
    )



class CreateVideoArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    @model_validator(mode="before")
    @classmethod
    def _shot_languages(cls, value: Any) -> Any:
        if not isinstance(value, dict) or not isinstance(value.get("shots"), list):
            return value
        shots = []
        for shot in value["shots"]:
            if isinstance(shot, dict) and isinstance(shot.get("narration"), str) and not shot.get("narration_language"):
                language = value.get("narration_language") or detect_text_language(strip_pause_tags(shot["narration"]))
                shot = {**shot, "narration_language": language}
            shots.append(shot)
        return {**value, "shots": shots}

    name: str = Field(min_length=1, max_length=120)
    shots: list[FirstShot] = Field(min_length=1, max_length=64, description="Ordered media, title or custom component shots.")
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


async def _prepare_shot_narration(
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
    """Synthesize or reuse a narration original for a narrated shot.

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
    owner, project = turn.project.user_id, turn.project.id
    identity = str(uuid5(turn.turn_id, current_call_id()))
    fingerprint = canonical_json_hash({"tool": "create_video", "args": args.model_dump(mode="json")})
    markers = (opening.intent or {}).get("editor_commits", [])
    marker = next((item for item in markers if item["request"] == identity), None)
    from app.tools.video.design import explicit_design_constraints

    text = getattr(turn, "text", "") or opening.content or ""
    required = explicit_design_constraints(text, brief=turn.project.pending_brief, statements=statements)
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

        ids = {sid for shot in args.shots for sid in (shot.snapshot_id, shot.narration_snapshot_id) if sid}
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
        if required.get("scene_count") is not None and len(args.shots) != required["scene_count"]:
            raise ValueError(f"The user fixed {required['scene_count']} shots; received {len(args.shots)}.")
        has_any_narration = any(shot.narration is not None for shot in args.shots)
        if has_any_narration and voice_generation_forbidden(text, statements=statements):
            raise ValueError("The user explicitly disallowed narration generation. Use existing sources or native text instead.")
        if required.get("target_seconds") is not None:
            target_ticks = seconds_to_ticks(required["target_seconds"])
            planned_ticks = sum(seconds_to_ticks(shot.duration_seconds or 0) for shot in args.shots)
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
        if any(shot.skill_resource or shot.visual_component for shot in args.shots):
            from app.models.schemas import ExternalSkillReference
            from app.tools.video.components import component_bake_supported

            if not component_bake_supported():
                raise ValueError("Controlled Skill Generators are unavailable. Use fixed media or native text.")
            if any(shot.skill_resource for shot in args.shots) and not isinstance(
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

        async def append_shot(content: dict, index: int, act: FirstShot) -> dict:
            nonlocal synthesized_shot_narration
            shot, sentences = await _resolve_scene_source(act, facts)
            source_duration = _scene_reading_ticks(shot, version_settings)
            scene_id = f"scene_{index + 1}"
            shot_rate = version_settings.timebase
            shot_narr_prep: dict[str, Any] | None = None
            shot_eff_lang: str | None = None
            shot_voice_id: str | None = None
            if shot.narration is not None:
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
                shot_narr_prep = await _prepare_shot_narration(
                    db,
                    project=turn.project,
                    text=shot.narration,
                    provider_voice_id=shot_voice_id,
                    language=shot_eff_lang,
                    execution_id=identity,
                    scene_id=scene_id,
                )
            eff_duration_ticks = source_duration
            if (
                shot_narr_prep is not None
                and shot_narr_prep["mode"] == "prepared"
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
                timed_phrases, is_bilingual = build_shot_caption_phrases(
                    raw_shot_narration,
                    cues=shot_narr_prep["cues"],
                    duration_ms=shot_narr_prep["duration_s"] * 1000,
                    language=shot_eff_lang or narration_language or "en",
                    caption_translations=shot.caption_translations,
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
            elif shot.narration and shot_narr_prep is not None and shot_narr_prep["mode"] == "pending":
                translation = " ".join(line.strip() for line in (shot.caption_translations or []) if line.strip())
                spoken = strip_pause_tags(shot.narration)
                display = f"{spoken}\n{translation}" if translation else spoken
                style = _resolve_create_caption_style(version_settings, caption_preset=args.caption_preset,
                                                       caption_font_id=args.caption_font_id, is_bilingual=bool(translation))
                deferred_captions.append((scene_id, start, end, display, style, CaptionDerivation(
                    speech_object_id=f"obj_speech_{scene_id}", state="derived",
                    source_text_digest=speech_text_digest(shot.narration), alignment="minimax-t2a-v2-sentence-v1",
                )))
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

        for index, act in enumerate(args.shots):
            content = await append_shot(content, index, act)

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
            from app.editing.revisions import music_clips_for_window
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
            if not synthesized_shot_narration and abs(total_ticks - target_ticks) > 3000:
                raise ValueError("The assembled work does not match the user's fixed total duration.")
        activity = await db.scalar(select(Message.id).where(Message.turn_id == opening.id,
                                   Message.intent["frame"]["call_id"].astext == current_call_id(),
                                   Message.intent["frame"]["status"].astext == "active").limit(1))
        opening.intent = {**(opening.intent or {}), "editor_commits": [*markers, {
            "request": identity, "tool": "create_video", "fingerprint": fingerprint,
            "activity_row": str(activity) if activity else None,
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
    return {
        "composition_id": str(saved.composition_id),
        "version_id": str(saved.id),
        "version": saved.version,
        "content_digest": saved.content_digest,
        "duration_seconds": total_duration_seconds,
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
