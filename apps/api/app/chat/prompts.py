"""Project the current Composition, its evidence and the available Chat tools."""

import json

from app.agents.base import jinja_env
from app.agents.tool_loop import RoundAssembly
from app.chat.editor import project_editor_reply
from app.editing.timing import SOURCE_TIMEBASE
from app.providers.llm.turn_trace import collector
from app.tools.material_evidence import CATALOG_SIZE, catalog


def chat_system() -> str:
    return jinja_env.get_template("chat/video_editor.j2").render()


def _creative_state_projection(creative_state) -> dict:
    def compact(value):
        if isinstance(value, dict):
            return {
                key: compact(item) for key, item in value.items()
                if key not in {"source_refs", "content_digest"}
            }
        if isinstance(value, list):
            return [compact(item) for item in value]
        return value

    return compact(creative_state.model_dump(mode="json", exclude={"director_ledger", "commitments"}))


def _source_creation_facts(resources, other_resources=()) -> list[dict]:
    facts = []
    for _, resource in resources:
        if not resource.get("snapshot_id"):
            continue
        item = {key: resource[key] for key in (
            "snapshot_id", "kind", "title", "duration_ticks", "width", "height", "view_id",
            "web_snapshot_id", "canonical_url", "capture_depth", "route_budget", "brand_colors",
            "asset_id", "reference_role", "line_count"
        ) if resource.get(key) is not None}
        if item["kind"] == "web":
            if resource.get("captured_at"):
                item["captured_at"] = resource["captured_at"]
            if resource.get("site_routes"):
                item["site_routes"] = [
                    {k: r[k] for k in ("url", "label", "area", "hint") if r.get(k)}
                    for r in resource["site_routes"][:20]
                    if isinstance(r, dict) and r.get("url")
                ]
            item["views"] = []
            for view in resource.get("views") or []:
                brief = {key: view[key] for key in ("view_id", "width", "height", "artifact_role") if view.get(key)}
                brief["heading"] = (view.get("heading") or "")[:64]
                brief["targets"] = [
                    {"element_id": target["id"], "label": (target.get("label") or target.get("text") or target.get("kind") or "")[:40]}
                    for target in (view.get("targets") or [])[:8] if target.get("id")
                ]
                item["views"].append(brief)
            item["citable_lines"] = [
                {"line_id": line.get("line_id"), "text": (line.get("text") or "")[:80],
                 **({"truncated": True} if len(line.get("text") or "") > 80 else {})}
                for line in (resource.get("citable_lines") or [])[:4]
            ]
        facts.append(item)
    visible = {item["snapshot_id"] for item in facts}
    for _, resource in other_resources:
        sid = resource.get("snapshot_id")
        if sid and sid not in visible:
            facts.append({k: resource[k] for k in ("snapshot_id", "kind", "reference_role", "asset_id") if k in resource})
            visible.add(sid)
    # Keep every fixed source and view addressable. Spend remaining bytes on
    # representative targets across all views before adding more to any one.
    def byte_size(value):
        return len(json.dumps(value, ensure_ascii=False).encode())

    if byte_size(facts) > 14_500:
        views = [(view, view.pop("targets", [])) for item in facts for view in item.get("views", [])]
        for item in facts:
            item.pop("citable_lines", None)
            item.pop("site_routes", None)
        remaining = 14_500 - byte_size(facts)
        if remaining < 0:
            # Reserve each address before spending bytes on per-source details.
            compact = []
            remaining = 14_500 - 2
            for item in facts:
                address = {key: item[key] for key in ("snapshot_id", "kind")}
                cost = byte_size(address) + (2 if compact else 0)
                if cost > remaining:
                    break
                compact.append(address)
                remaining -= cost
            for i, address in enumerate(compact):
                extra = byte_size(facts[i]) - byte_size(address)
                if extra <= remaining:
                    compact[i] = facts[i]
                    remaining -= extra
            facts = compact
            visible_views = {id(v) for item in facts for v in item.get("views", [])}
            views = [(v, targets) for v, targets in views if id(v) in visible_views]
        for index in range(8):
            for view, targets in views:
                if index >= len(targets):
                    continue
                target = targets[index]
                cost = byte_size(target) + (14 if "targets" not in view else 2)
                if cost <= remaining:
                    view.setdefault("targets", []).append(target)
                    remaining -= cost
    return facts


def _pending_question_context(pending) -> dict | None:
    payload = getattr(pending, "question", None)
    if not isinstance(payload, dict):
        return None
    result = dict(payload)
    if ((getattr(pending, "intent", None) or {}).get("media_permission")):
        result["awaiting_media_authorization"] = True
    return result


def assemble_video_round(facts: dict) -> RoundAssembly:
    confirmation = facts.get("video_confirmation")
    snapshot = facts.get("snapshot")
    resources = list(getattr(snapshot, "resources", ()) or ())
    works = [r for _, r in resources if r.get("kind") == "composition"]
    user_text = facts.get("user_text") or ""
    pending = facts.get("pending_question")
    if callable(pending):
        pending = pending()
    from app.chat.readiness import canonical_origin, canonical_url, project_source_readiness

    creative_state = facts.get("creative_state")
    if callable(creative_state):
        creative_state = creative_state()
    hint = facts.get("target_hint") or {}
    if confirmation and confirmation["action"] == "produce" and not hint:
        ref = confirmation["base_ref"]
        hint = {"composition_id": ref["composition_id"], "version_id": ref["composition_version_id"]}
    project = next((r for _, r in resources if r.get("kind") == "project"), {})
    work_count = (project.get("resource_counts") or {}).get("composition", len(works))
    selected = None
    if hint.get("composition_id"):
        selected = next((r for r in works if r["composition_id"] == hint["composition_id"]
                         and (not hint.get("version_id") or r["version_id"] == hint["version_id"])), None)
    elif not hint.get("unavailable"):
        if len(works) == work_count == 1:
            selected = works[0]
        else:
            named = [r for r in works if r["composition_id"] in user_text
                     or (r.get("name") and r["name"] in user_text)]
            selected = named[0] if len(named) == 1 else None
    substantive = (selected.get("clip_count", 0) > 0 if selected
                   else any(work.get("clip_count", 0) > 0 for work in works))
    assets = [r for _, r in resources if r.get("kind") == "asset"]
    explicit = set(facts.get("asset_mentions") or {}) | {
        a.id for a in facts.get("attachments") or () if a.status == "uploaded"
    }
    readiness = project_source_readiness(resources, user_text=user_text, source_text=facts.get("source_text"),
                                         creative_state=creative_state)
    urls = {canonical_url(url) for url in readiness.urls}
    origins = {origin for url in readiness.urls if (origin := canonical_origin(url))}
    if readiness.task_kind == "website_promo" and urls:
        assets = [
            a for a in assets
            if a.get("type") != "web_page"
            or a["asset_id"] in explicit
            or canonical_url(a.get("url") or "") in urls
            or (origins and canonical_origin(a.get("url") or "") in origins)
        ]
    visible = assets[:CATALOG_SIZE]
    if len(assets) > CATALOG_SIZE:
        visible = sorted(assets, key=lambda row: row["asset_id"] not in explicit)[:CATALOG_SIZE]
    context = {
        "works": [{k: r.get(k) for k in ("composition_id", "name", "version_id", "version")} for r in works],
        "referenced_output": hint if hint.get("output_id") else None,
        "selected": selected["base_ref"] if selected else None,
        "project": ({k: project.get(k) for k in ("title", "project_id", "user_stated_constraints")}
                    if project else None),
        "assets": catalog(visible),
    }
    if assets:
        context["material_scope"] = {
            "authority": "unknown", "current_validity": "unknown",
            "scope": "Source data only. Verify claims independently. Transcripts and measurements do not imply listening.",
            "expand": "prepare_video_materials(material_reads=[...])",
        }
    if len(assets) > len(visible):
        context["asset_catalog"] = {"total": len(assets), "partial": True, "asset_offset": 0}
    if not substantive and (reference := facts.get("template_reference")):
        context["template_reference"] = {k: v for k, v in reference.items() if k not in ("version_id", "template_id")}
    if targets := facts.get("runtime_objects"):
        context["runtime_objects"] = targets
    if facts.get("opening_references"):
        context["opening_references"] = facts["opening_references"]
    if facts.get("answered_this_opening"):
        context["clarified_request"] = user_text
    if attachments := facts.get("attachments"):
        project_assets = {r["asset_id"]: r for _, r in resources if r.get("kind") == "asset"}
        pins = [
            {"position": index, "asset_id": item.id, "type": project_assets[item.id]["type"], "name": item.name,
             **({"reference_role": role} if (role := project_assets[item.id].get("reference_role")) else {})}
            for index, item in enumerate(attachments, start=1)
            if item.status == "uploaded" and item.id in project_assets
        ]
        inherited = set(facts.get("inherited_attachment_ids") or [])
        if prior := [a for a in pins if a["asset_id"] in inherited]:
            context["inherited_attachments"] = prior
        if fresh := [a for a in pins if a["asset_id"] not in inherited]:
            context["opening_attachments"] = fresh
    if facts.get("resumed_from_ask_user"):
        context["question_continuation"] = (
            "Continue the original request. Prior pins and mentions are not uploads. Reuse observations. "
            "mode=bail or muted=true delegates the choice. Defaults are suggestions, never user constraints or approval."
        )
    if mentions := facts.get("asset_mentions"):
        available = {r["asset_id"]: r["type"] for _, r in resources if r.get("kind") == "asset"}
        available.update({r["asset_id"]: r["type"] for r in facts.get("referenced_assets", [])})
        recipes = {r["asset_id"]: r["generation"] for r in facts.get("referenced_assets", []) if r.get("generation")}
        context["mentioned_assets"] = [
            {"asset_id": id_, "type": available[id_], "label": label,
             **({"generation": recipes[id_]} if id_ in recipes else {})}
            for id_, label in mentions.items() if id_ in available
        ]
    if unavailable := facts.get("unavailable_asset_pins"):
        context.setdefault("mentioned_assets", []).extend(
            {"asset_id": uid, "status": "unavailable_in_project"} for uid in unavailable
        )
    media_roles = {r["snapshot_id"]: r["role"] for r in facts.get("media_receipts") or ()
                  if r.get("status") == "available" and r.get("snapshot_id") and r.get("role")}
    fixed_media = []
    for _, resource in resources:
        if not resource.get("snapshot_id") or resource.get("kind") not in {"audio", "image", "video"}:
            continue
        item = {k: resource[k] for k in (
            "snapshot_id", "kind", "duration_ticks", "title", "view_id", "web_snapshot_id", "width",
            "height", "alignment", "has_audio_profile", "audio_summary", "asset_id", "reference_role", "word_count", "has_transcript",
        ) if resource.get(k) is not None}
        if item.get("duration_ticks") is not None:
            item["duration_seconds"] = item["duration_ticks"] / SOURCE_TIMEBASE
        origin = resource.get("origin")
        if isinstance(origin, dict) and origin.get("kind") == "extract_subject":
            item.update(role="foreground", has_alpha=True, parent_snapshot_id=origin["parent_snapshot_id"])
        elif role := media_roles.get(item["snapshot_id"]):
            item["role"] = role
        elif item["kind"] == "audio" and (item.get("alignment") or isinstance(origin, dict) and origin.get("video_narration_hash")):
            item["role"] = "narration"
        fixed_media.append(item)
    context["fixed_media"] = fixed_media[-24:]
    if selected:
        context.update(clip_count=selected.get("clip_count"), scene_count=selected.get("scene_count"),
                       timebase=selected.get("timebase"), fps=selected.get("fps"), duration_ticks=selected.get("duration_ticks"),
                       composition_style=selected.get("composition_style"),
                       selected_region=hint.get("selected_region"))
        if selected.get("background") is not None:
            context["background"] = selected["background"]
        if selected.get("composition_color_grade") is not None:
            context["composition_color_grade"] = selected["composition_color_grade"]
        if selected.get("composition_post_process") is not None:
            context["composition_post_process"] = selected["composition_post_process"]
        if selected.get("timebase") and selected.get("duration_ticks") is not None:
            context["duration_seconds"] = selected["duration_ticks"] / selected["timebase"]
        if facts.get("version_saved") and substantive:
            context["draft_saved_this_turn"] = selected["base_ref"]
    recent = facts.get("recent_edit") or {}
    if selected and recent.get("composition_id") == selected["composition_id"]:
        context["already_saved_this_turn"] = recent["applied"]
        if recent["version_id"] == selected["version_id"]:
            context["recently_edited_clips"] = list(recent["clips"].values())
    last_preview = facts.get("last_preview") or {}
    if selected and last_preview.get("version_id") == selected["version_id"]:
        context["observed_preview"] = last_preview
    from app.chat.media_guards import media_generation_forbidden, voice_generation_forbidden
    from app.tools.video.design import explicit_design_constraints

    statements = facts.get("guard_statements", ())
    context["available_skills"] = facts.get("available_skills", [])
    context["has_composition"] = substantive
    context["delivery_completed"] = bool((facts.get("delivered") or {}).get("delivered_to_chat"))
    context["constraints"] = {
        **explicit_design_constraints(user_text, constraints=(project or {}).get("user_stated_constraints", ()),
                                      brief=getattr(creative_state, "brief", None), statements=statements),
        "media_generation_forbidden": media_generation_forbidden(user_text, statements=statements),
        "voice_generation_forbidden": voice_generation_forbidden(user_text, statements=statements),
    }
    context["source_readiness"] = readiness.model_dump()
    if not substantive:
        source_resources = resources
        if readiness.task_kind == "website_promo":
            source_ids = {
                str(ref.snapshot_id)
                for ref in [*(creative_state.source_refs if creative_state else []),
                            *(creative_state.brand_profile.source_refs
                              if creative_state and creative_state.brand_profile else [])]
            }
            source_ids.update(
                resource["text_snapshot_id"] for _, resource in resources
                if resource.get("text_snapshot_id") and (
                    canonical_url(resource.get("url") or "") in urls
                    or (origins and canonical_origin(resource.get("url") or "") in origins)
                )
            )
            source_resources = [
                (key, resource) for key, resource in resources
                if resource.get("kind") == "project"
                or canonical_url(str(resource.get("url") or resource.get("canonical_url") or "")) in urls
                or (origins and canonical_origin(str(resource.get("url") or resource.get("canonical_url") or "")) in origins)
                or str(resource.get("snapshot_id") or "") in source_ids
            ]
        context["available_sources"] = _source_creation_facts(source_resources, resources)
    if facts.get("skill") is not None:
        reference = facts["skill"]
        context["skill_reference"] = (
            reference.model_dump(mode="json") if hasattr(reference, "model_dump")
            else reference if isinstance(reference, dict)
            else {key: value for key in ("kind", "skill_id", "version", "skill_version_id")
                  if (value := getattr(reference, key, None)) is not None}
        )
    if creative_state is not None:
        context["creative_state"] = _creative_state_projection(creative_state)
    from app.chat.video_turn_seats import asks_for_export, draft_only_scope
    goal = (facts.get("working_context") or {}).get("active_goal") or {}
    wants_delivery = goal.get("wants_delivery", asks_for_export(user_text))
    draft_only = draft_only_scope(user_text, statements)
    context["constraints"].update(draft_only=draft_only)
    delivery = facts.get("preceding_delivery") or {}
    if selected and delivery.get("composition_id") == selected["composition_id"]:
        context["preceding_delivery"] = delivery
        if recent.get("version_id") == selected["version_id"] and wants_delivery:
            delivered = facts.get("delivered") or {}
            exported = facts.get("exported") or {}
            context["revised_delivery"] = {
                "requested_artifact": "MP4 in this Chat, updated with the requested change",
                "revised_version": selected["base_ref"],
                "output": exported if exported.get("composition_version_id") == selected["version_id"] else None,
                "chat_delivery": delivered if delivered.get("composition_version_id") == selected["version_id"] else None,
            }
    review_for_scope = facts.get("creative_review")
    can_make_now = review_for_scope is None or bool(review_for_scope.can_make)
    if not wants_delivery and not context["delivery_completed"] and can_make_now:
        context["delivery_scope"] = "The opening does not explicitly request formal export. Batch the edits and hand the saved draft to Live Workbench for immediate playback. Use emit_clip when the user asks for playback in Chat. When the user later asks to export, call export_video directly (billing/confirmation is handled automatically by user settings)."
    if draft_only and can_make_now:
        context["delivery_scope"] = "Batch and save the edits for real-time Live Workbench playback. Use emit_clip when the user asks for playback in Chat. Formal export is outside this request."
        context.pop("revised_delivery", None)
    if hint.get("multiple_outputs"):
        context["revision_target_status"] = "Multiple Outputs are referenced. Compare accessible Outputs by exact ID. Editing requires a single baseline."
    elif hint.get("unavailable"):
        context["revision_target_status"] = "The selected output is unavailable."
    if hint.get("output_id") and selected is None:
        context["revision_target_status"] = "The referenced Output is historical. It can be reviewed as saved. Ask which baseline to use before editing."
    exported = facts.get("exported") or {}
    if exported.get("status") == "available" and exported.get("output_id"):
        context["exported_this_opening"] = exported
    elif exported.get("status") == "quality_blocked":
        context["delivery_held"] = exported
        context["delivery_scope"] = (
            "The first delivery is blocked. Use the recorded defects and contact sheet to explain or repair "
            "the draft, then call export_video again after fixing (system handles confirmation automatically)."
        )
    if (
        selected
        and not context.get("exported_this_opening")
        and (verified_output_id := (facts.get("verified_outputs") or {}).get(selected["version_id"]))
    ):
        context["existing_verified_output"] = {
            "output_id": verified_output_id,
            "version_id": selected["version_id"],
            "reuse_note": (
                "A verified MP4 already exists for this exact version; calling export_video reuses and "
                "delivers it immediately without re-rendering."
            ),
        }
    if confirmation:
        context["video_confirmation"] = confirmation
        if confirmation["action"] == "produce":
            context["user_confirmed_production_of"] = confirmation["base_ref"]
    if facts.get("media_receipts"):
        context["original_user_request"] = user_text
        context["media_receipts_in_call_order"] = facts["media_receipts"]
    if (facts.get("authorized_media") or {}).get("status") == "declined":
        context["declined_operation"] = "The user declined this additional operation. Continue the original request using available media. Do not repropose the declined generation."
    if (facts.get("authorized_media") or {}).get("status") == "available":
        completed = facts["authorized_media"]
        delivered = facts.get("delivered") or {}
        delivered_output = delivered.get("output_id")
        attached = delivered_output is not None and delivered_output == completed.get("output_id")
        context["completed_media_this_turn"] = {
            **completed,
            "delivered_to_chat": attached if completed.get("role") == "export" else completed.get("delivered_to_chat", True),
        }
        if attached and completed.get("role") == "export":
            context["authorized_deliverable"] = "The approved MP4 is attached and the checklist is already complete. Do not call any tools—write your brief director’s closing note now."
    if pending and (pending_ctx := _pending_question_context(pending)):
        context["pending_question"] = pending_ctx
    if compact := facts.get("compact_summary"):
        if isinstance(compact, dict) and compact.get("summary"):
            context["compacted_conversation_summary"] = {
                "summary": compact.get("summary"),
                "key_decisions": compact.get("key_decisions") or [],
                "compacted_through_seq": compact.get("compacted_through_seq"),
            }
    media_ready = bool(facts.get("media_receipts")) or facts.get("new_result_tool") in {
        "generate_voice", "generate_music", "arrange_music", "generate_video", "generate_image", "insert_sfx", "extract_subject",
    }
    bare_production_feedback = (
        "你刚才只输出了过程说明而没有调用工具，成片尚未完成交付。"
        "请继续完成本轮目标，或说明确切的阻碍。"
        if (
            wants_delivery
            and not draft_only
            and not pending
            and (not confirmation or confirmation["action"] == "produce")
            and not media_ready
            and not facts.get("awaiting_media_authorization")
            and not context["delivery_completed"]
            and not context.get("delivery_held")
            and (facts.get("authorized_media") or {}).get("status") != "declined"
        )
        else None
    )
    if working := facts.get("working_context"):
        context["working_context"] = {k: working[k] for k in ("user_decisions", "active_goal", "latest_preview")}
    if context["delivery_completed"]:
        context["delivery_scope"] = (
            "The exact exported version is attached and the checklist is complete. "
            "Do not call any tools. Write a warm, natural director's handoff in the user's language. "
            "Place ![Film title](#workbench:output/<output_id>) on its own line where it fits naturally. "
            "The film opens the workbench for scene breakdown, download, sharing and region selection. "
            "Skip a separate details link. For a specific moment, use the same export, e.g. "
            "[0:14 这一拍](#workbench:output/<output_id>?t=14). Omit draft links."
        )
    if review := facts.get("creative_review"):
        # Keep bare_production_feedback active on iteration 0 of an authorized delivery
        # turn (or immediately after answering ask_user while still in discussion) so
        # the model cannot stop on an empty "starting now" promise; clear it otherwise
        # or after at least one tool has run.
        if bare_production_feedback and not confirmation:
            if review.can_make and not facts.get("iteration"):
                context["delivery_scope"] = (
                    "Finish the requested MP4 before closing. Start production tools now; "
                    "do not close on a progress promise."
                )
            elif (
                facts.get("resumed_from_ask_user")
                and review.status == "discussion"
                and not facts.get("iteration")
            ):
                bare_production_feedback = (
                    "你刚收到用户的定调回答，不要只输出口头预告而不调用任何工具就结束本轮。"
                    "请立刻调用工具推进下一步（例如准备素材、一次调用 render_style_frames(frames=[...]) 试排关键时刻风格帧并调用 submit_proposal 提交完整编导稿），"
                    "或说明确切阻碍。"
                )
            else:
                if review.can_make:
                    context["delivery_scope"] = (
                        "Finish the requested MP4 before closing. If blocked, report the exact obstacle "
                        "and what is actually saved. Do not close on a progress update."
                    )
                bare_production_feedback = None
        creative = facts["creative_facts"]
        history = creative["user_history"]
        context["creative_review"] = {
            **creative, "user_history": history if len(history) <= 12 else [history[0], *history[-11:]], "status": review.status, "production_allowed": review.can_make,
            "unresolved": review.unresolved,
        }
        if review.status == "approved" and (
            not facts.get("iteration") or facts.get("new_result_tool") == "record_creative_decision"
        ):
            for scope in ("approved", "style"):
                proposal = creative.get(scope)
                if proposal and proposal.get("frames"):
                    context["creative_review"][scope] = {
                        **proposal,
                        "frames": [
                            {"snapshot_id": f["snapshot_id"], "at_seconds": f["at_seconds"],
                             "intent": f["intent"], "asset_ids": f.get("sources", [])}
                            for f in proposal["frames"]
                        ],
                    }
        if review.pending and review.unresolved:
            context["creative_review"]["next_step"] = (
                "Production is blocked. Do not announce production steps or record approval. "
                "If this reply resolves the open facts, present the updated full proposal for confirmation. "
                "Otherwise ask just the unresolved question, with your recommendation."
            )
    if creative_state and creative_state.director_ledger:
        context["director_ledger"] = creative_state.director_ledger.model_dump(mode="json", exclude_none=True)
    # Surface full L1/L2 recipe when the user selected a curated visual look (or ledger pinned one).
    selected_look_id = (
        creative_state.director_ledger.look_id
        if creative_state and creative_state.director_ledger and creative_state.director_ledger.look_id
        else None
    )
    if selected_look_id is None:
        qa_sources = []
        if review_for_scope := facts.get("creative_review"):
            for entry in getattr(review_for_scope, "user_history", None) or ():
                if isinstance(entry, dict):
                    qa_sources.extend(entry.get("qa") or ())
        for pair in reversed(qa_sources):
            if isinstance(pair, dict) and not pair.get("muted") and pair.get("look_id"):
                selected_look_id = str(pair["look_id"]).strip()
                break
    if selected_look_id:
        from app.catalog.visual_looks import format_look_context_payload, get_visual_look

        selected_look = get_visual_look(selected_look_id)
        if selected_look is not None:
            context["selected_visual_look"] = format_look_context_payload(selected_look)
    # Keep the live plan after the potentially long script and director ledger.
    if (current_steps := facts.get("current_steps")) and not context["delivery_completed"]:
        resumed = facts.get("resumed_from_interrupted")
        steps = [dict(step=i, title=s["title"], status=s["status"]) for i, s in enumerate(current_steps, 1)]
        context["current_roadmap"] = {
            "steps": steps,
            **({"resumed_from_interrupted": True} if resumed else {}),
            "in_progress": [s["step"] for s in steps if s["status"] == "in_progress"],
            "rule": (
                ("从中断处继续，沿用已取素材、技能和用户决定，不重复调研或重建计划。" if resumed else "")
                + "核对实际进度。阶段完成或切换时，同批调用 update_steps(updates=...)，"
                "已完成项标 done，新阶段随首个工具标 in_progress，并在该轮正文附一句简短自然的阶段播报（刚完成的结果 + 下一步）。"
            ),
        }
    submitted = facts.get("submitted_proposal")
    if submitted:
        bare_production_feedback = None
        context.pop("delivery_scope", None)
        context.get("creative_review", {}).pop("next_step", None)
        context["submitted_proposal"] = {
            "document_id": submitted["doc_id"],
            "document_link": submitted["document_link"],
            "awaiting_approval": submitted["params"].awaiting_approval,
            "next_step": (
                "稿件已提交。用用户的语言直接写简短正文，自然带入返回的文稿链接，按需嵌入风格帧。"
                "等待确认时邀请用户反馈。不要复贴全文，不要再调用工具。"
            ),
        }
    trace = {}
    if collector() is not None:
        output_ids = {
            key: fact["output_id"] for key in ("preceding_delivery", "target_hint", "exported", "delivered")
            if (fact := facts.get(key)) and fact.get("output_id")
        }
        post_cfg = selected.get("composition_post_process") if selected else None
        grade_cfg = selected.get("composition_color_grade") if selected else None
        obs_preview = context.get("observed_preview")
        ledger_obj = creative_state.director_ledger if creative_state else None
        active_skills = [
            str(s)
            for s in ((facts.get("working_context") or {}).get("active_skills") or ())
            if s
        ]
        assembly_diag = {
            "has_composition": substantive,
            "has_director_ledger": ledger_obj is not None,
            **({"active_skills": active_skills} if active_skills else {}),
            **(
                {
                    "director_ledger": {
                        "rhythm_axis": ledger_obj.rhythm_axis,
                        "style_anchor": ledger_obj.style_anchor,
                        **({"look_id": ledger_obj.look_id} if ledger_obj.look_id else {}),
                        "scene_count": len(ledger_obj.scene_material_plan),
                        "staging_modes": [
                            s.staging_mode
                            for s in ledger_obj.scene_material_plan
                            if s.staging_mode is not None
                        ],
                    }
                }
                if ledger_obj is not None
                else {}
            ),
            "color_grade_preset": grade_cfg.get("preset_id") if isinstance(grade_cfg, dict) else None,
            "has_color_grade": bool(grade_cfg),
            "has_post_process": bool(post_cfg),
            **(
                {
                    "post_process_summary": {
                        k: post_cfg.get(k)
                        for k in ("intensity", "bloom", "anamorphic_streak", "halation", "grain", "vignette", "surface_texture", "surface_opacity", "caption_scope")
                        if post_cfg.get(k) not in (None, 0, 0.0, "none")
                    }
                }
                if isinstance(post_cfg, dict)
                else {}
            ),
            **(
                {
                    "observed_preview": {
                        "version_id": obs_preview.get("version_id"),
                        "visual_evidence_mode": obs_preview.get("visual_evidence_mode"),
                        "model_media": obs_preview.get("model_media"),
                        "audio_available_to_model": obs_preview.get("audio_available_to_model"),
                        "diagnostics_summary": obs_preview.get("diagnostics_summary"),
                    }
                }
                if isinstance(obs_preview, dict)
                else {}
            ),
            "available_skills_count": len(context.get("available_skills") or ()),
        }
        trace = {
            "context_sources": {key: len(json.dumps(value, ensure_ascii=False).encode())
                                for key, value in context.items()},
            "project_resources": {
                "resource_counts": project.get("resource_counts"), "outputs": output_ids,
                "versions": {r["composition_id"]: r.get("version_id") for _, r in resources
                             if r.get("kind") == "composition" and r.get("composition_id")},
                "selected": {k: selected[k] for k in ("composition_id", "version_id", "version") if k in (selected or {})},
                "visible_snapshots": sum(key.startswith("snapshot:") for key, _ in resources),
            },
            "diagnostics": assembly_diag,
        }
    return RoundAssembly(
        tools=facts["tools"],
        system=jinja_env.get_template("chat/video_editor.j2").render(),
        context=json.dumps(context, ensure_ascii=False), trace=trace, include_project_context=False,
        enforce_offered_tools=True,
        sensitive_tokens=tuple(facts.get("editor_labels", {})),
        project_reply=lambda text: project_editor_reply(text, facts.get("editor_labels", {}), user_text),
        caller_state={"video_target": selected, "recent_edit": bool(recent)},
        invitation_tool="ask_user",
        missing_tool_feedback=bare_production_feedback,
        allow_bare_reply=bare_production_feedback is None,
    )
