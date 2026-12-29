"""Turn blocks derived from ordered domain facts. Both transports use this projection."""

from collections import defaultdict
from datetime import datetime
from uuid import UUID

from sqlalchemy import select

from app.models.schemas import MessageFeedbackSummary, OutputResponse, director_script_view
from app.models.tables import Conversation, ExportJob, Message, MessageFeedback, Output


def milliseconds(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    return int(value.timestamp() * 1000)


def question_pairs(question, answer):
    picks = {p["slot"]: p for p in answer.get("answers", [])}
    pairs = []
    for question_item in question.get("items") or [question]:
        fallback = {"kind": "bail"} if question.get("items") and answer["kind"] == "bail" else answer
        pick = picks.get(question_item.get("slot"), fallback)
        option_id = pick.get("option_id")
        if pick.get("kind") == "bail":
            option_id = question_item.get("recommended_id")
        matched_opt = next((o for o in question_item.get("options", []) if o["id"] == option_id), None)
        label = matched_opt["label"] if matched_opt else None
        upload_text = pick.get("text") if pick.get("kind") == "upload" else None
        muted = pick.get("kind") == "bail"
        look_id = None
        if not muted and isinstance(matched_opt, dict):
            look_obj = matched_opt.get("look") or matched_opt.get("look_ref")
            if isinstance(look_obj, dict) and isinstance(look_obj.get("id"), str) and look_obj["id"].strip():
                look_id = look_obj["id"].strip()
        pair = {
            "question": question_item["question"],
            "answer": label or upload_text or pick.get("text") or question_item.get("default_path") or "",
            "muted": muted,
        }
        if look_id:
            pair["look_id"] = look_id
        pairs.append(pair)
    return pairs


_KEY_LABELS = {
    "chat.activity.prepareWebMaterials": ("截取官网画面", "Capture website visuals"),
    "chat.activity.prepareWebMaterialsDone": ("截取官网画面", "Capture website visuals"),
    "chat.activity.importMusic": ("导入配乐", "Import music"),
    "chat.activity.submitProposal": ("整理编导方案", "Draft director script"),
    "chat.activity.submitProposalDone": ("整理编导方案", "Draft director script"),
    "chat.activity.repair": ("调整方式", "Changing approach"),
    "chat.activity.repairDone": ("换了个方式", "Changed approach"),
}


_ACTIVE_LABELS = {
    "render_style_frames": ("正在绘制风格帧…", "Composing style frame…"),
    "render_style_frame": ("正在绘制风格帧…", "Composing style frame…"),
    "read_style_frame": ("正在回看风格帧…", "Revisiting style frame…"),
    "submit_proposal": ("正在整理编导方案…", "Drafting director script…"),
    "insert_program": ("正在编写动效舞台…", "Building motion scene…"),
    "generate_voice": ("正在录制旁白…", "Recording voiceover…"),
    "generate_image": ("正在生成画面…", "Generating imagery…"),
    "generate_video": ("正在生成视频镜头…", "Generating video shot…"),
    "generate_music": ("正在创作配乐…", "Composing music…"),
    "arrange_music": ("正在分轨编排配乐…", "Arranging music stems…"),
    "preview": ("正在渲染预览…", "Rendering preview…"),
    "review_video": ("正在独立审片…", "Reviewing the cut…"),
    "export_video": ("正在导出成片…", "Exporting final video…"),
    "export_platform_variants": ("正在快速导出多平台适配变体…", "Exporting multi-platform variants…"),
    "set_sequence": ("正在编排主线精剪…", "Assembling primary sequence…"),
    "configure_timeline": ("正在设置时间线…", "Configuring timeline…"),
    "prepare_video_materials": ("正在整理素材…", "Preparing materials…"),
    "load_audio_profiles": ("正在读取音频节拍与气口…", "Loading audio profiles…"),
    "search_visual_looks": ("正在检索视觉风格参考…", "Searching visual looks…"),
}


_VERBS = (
    (("read_conversation_context",), "回看对话记录", "Read conversation history"),
    (("align_recording",), "核对录音词轴", "Check recording timing"),
    (("inspect_source_frames",), "查看原片画面", "Inspect source frames"),
    (("design_voice",), "设计音色", "Design a voice"),
    (("search_web",), "搜索网页", "Search the web"),
    (("read_web_page", "get_web_page"), "浏览网页", "Read web page"),
    (("capture_web",), "定点采集网页", "Capture webpage state"),
    (("analyze_brand",), "分析品牌", "Analyze the brand"),
    (("render_style_frames", "render_style_frame"), "绘制风格帧", "Compose a style frame"),
    (("read_style_frame",), "回看风格帧", "Revisit a style frame"),
    (("submit_proposal",), "整理编导方案", "Draft director script"),
    (("record_creative_decision",), "核对创作要求", "Check creative instructions"),
    (("freeze_director_ledger",), "确定导演方案", "Save the directing plan"),
    (("instantiate_template",), "载入模板", "Apply template"),
    (("export_platform_variants",), "多平台快速导出变体", "Export platform variants"),
    (("set_sequence",), "编排主线精剪", "Assemble primary sequence"),
    (("configure_timeline",), "设置时间线", "Configure the timeline"),
    (("load_skill",), "查阅制作方法", "Read the editing guide"),
    (("load_audio_profiles",), "读取音频节拍与气口", "Load audio profiles"),
    (("extract_subject",), "主体抠像", "Cut out subject"),
    (("extract_frame",), "截取静帧", "Extract frame"),
    (("track_motion",), "运动跟踪", "Track motion"),
    (("search_stickers",), "检索贴纸", "Find stickers"),
    (("search_3d_models",), "检索 3D 模型", "Find 3D models"),
    (("search_stock_media",), "检索图库", "Find stock media"),
    (("import_stock_media",), "导入图库素材", "Import stock media"),
    (("search_voices",), "检索音色", "Find voices"),
    (("search_sfx",), "检索音效", "Find sound effects"),
    (("generate_image",), "生成画面", "Generate imagery"),
    (("generate_video",), "生成视频镜头", "Generate video"),
    (("insert_program",), "制作动效", "Build motion scene"),
    (("insert_visual",), "加入画面图层", "Add visual layer"),
    (("insert_audio",), "加入音频轨", "Add audio track"),
    (("arrange_music",), "分轨编排配乐", "Arrange music stems"),
    (("insert_adjustment",), "添加调色层", "Add adjustment layer"),
    (("insert_burst_montage",), "制作高频连闪", "Build burst montage"),
    (("insert_sfx",), "添加音效", "Add sound effect"),
    (("update_visual",), "调整画面外观", "Adjust visuals"),
    (("set_camera",), "调整镜头", "Adjust camera"),
    (("set_visual_fx",), "画面特效与键控", "Apply visual FX"),
    (("remove_clip",), "移除片段", "Remove clip"),
    (("move_clip",), "移动片段", "Move clip"),
    (("color_grade",), "画面调色", "Color grade"),
    (("post_process",), "光学与介质后处理", "Post-processing"),
    (("text", "subtitle", "caption"), "调整字幕", "Edit text"),
    (("trim", "split", "speed", "transition"), "剪辑节奏", "Trim and pace"),
    (("shape", "mask", "animate", "layer"), "精修画面", "Refine visuals"),
    (("search_visual_looks",), "检索视觉风格", "Find visual looks"),
    (("search_music", "show_music_candidates"), "检索配乐", "Find music"),
    (("music", "sound", "sfx"), "处理配乐", "Work on audio"),
    (("search", "list", "read", "inspect", "probe", "prepare"), "解析素材", "Inspect material"),
    (("create", "insert"), "制作初稿", "Build the draft"),
    (("review", "preview", "compare"), "检查画面", "Review the cut"),
    (("export",), "导出成片", "Export the video"),
    (("voice", "speech", "audio"), "处理声音", "Edit audio"),
)


def action_label(tool, zh, key=None):
    if key and key in _KEY_LABELS:
        chinese, english = _KEY_LABELS[key]
        return chinese if zh else english
    for words, chinese, english in _VERBS:
        if any(word in tool for word in words):
            return chinese if zh else english
    return "编辑作品" if zh else "Edit the project"


def active_action_label(tool, zh):
    if tool in _ACTIVE_LABELS:
        chinese, english = _ACTIVE_LABELS[tool]
        return chinese if zh else english
    base = action_label(tool, zh)
    return f"正在{base}…" if zh else f"{base}…"


def append_call(items, row_id, frame, start, zh, *, run_id=None):
    call_start = (
        min(start, milliseconds(frame["stream_started_at"]))
        if frame.get("stream_started_at")
        else start
    )
    if (
        not items
        or items[-1]["kind"] != "action_run"
        or items[-1].get("status") in {"done", "stopped", "failed"}
    ):
        items.append(
            {
                "kind": "action_run",
                "id": run_id or row_id,
                "started_at_ms": call_start,
                "elapsed_ms": 0,
                "calls": [],
            }
        )
    run = items[-1]
    run["started_at_ms"] = min(run["started_at_ms"], call_start)
    label = action_label(frame.get("tool_name") or frame.get("key") or "", zh, key=frame.get("key"))
    call = {
        k: frame[k] for k in ("tool_name", "detail", "receipt", "error", "duration_ms", "key") if k in frame
    }
    raw_status = frame.get("status", "completed")
    if frame.get("call_state") == "awaiting_authorization":
        raw_status = "awaiting_approval"
    # A native request is visible before dispatch and proves no execution by itself.
    if (frame.get("tool_name") in {"design_voice", "generate_voice", "generate_image", "generate_video", "generate_music"}
            and "receipt" not in frame and raw_status != "completed"):
        call.pop("key", None)
        label = "核对制作请求" if zh else "Check production request"
    if frame.get("tool_name") == "review_video":
        issued = frame.get("key") in {"chat.activity.videoReview", "chat.activity.videoReviewDone"}
        if raw_status == "failed" and issued:
            call.pop("key", None)
            label = "独立审片未完成" if zh else "Director review incomplete"
        elif issued and raw_status in {"active", "completed"}:
            label = "独立审片" if zh else "Director review"
        else:
            call.pop("key", None)
            label = "核对审片条件" if zh else "Check review request"
    if (batch_count := frame.get("batch_count")) and frame.get("tool_name") in {
        "extract_subject",
        "generate_image",
        "generate_video",
    }:
        call.pop("key", None)
        batch_labels = {
            "extract_subject": (f"批量主体抠像（{batch_count} 项）", f"Batch subject cutout ({batch_count} items)"),
            "generate_image": (f"批量生成画面（{batch_count} 项）", f"Batch generate imagery ({batch_count} items)"),
            "generate_video": (f"批量生成视频（{batch_count} 项）", f"Batch generate video ({batch_count} items)"),
        }
        zh_lbl, en_lbl = batch_labels[frame["tool_name"]]
        label = zh_lbl if zh else en_lbl
    if frame.get("tool_name") == "export_video" and "receipt" not in frame:
        call.pop("key", None)
        label = "核对导出请求" if zh else "Check export request"
    call.update(id=row_id, label=label, status=raw_status)
    run["calls"].append(call)
    active = next((c for c in reversed(run["calls"]) if c["status"] == "active"), None)
    run["status"] = "running" if active else "thinking"
    run["active_label"] = (
        active_action_label(active.get("tool_name") or "", zh)
        if active and active.get("tool_name")
        else (active["label"] if active else "")
    )
    run["summary"] = ("、" if zh else ", ").join(dict.fromkeys(c["label"] for c in run["calls"]))
    end = (
        milliseconds(frame["settled_at"])
        if frame.get("settled_at")
        else start + (frame.get("duration_ms") or 0)
    )
    if frame.get("stream_started_at") and frame.get("settled_at"):
        call["duration_ms"] = max(call.get("duration_ms") or 0, max(0, end - call_start))
    run["elapsed_ms"] = max(run["elapsed_ms"], max(0, end - run["started_at_ms"]))


def _fold_recovered_internal_failures(items, retry_keys, zh):
    """Only a successful retry of this request can supersede its failure."""
    succeeded, hide = set(), set()
    for i in reversed(range(len(items))):
        calls = items[i].get("calls", [])
        for j in reversed(range(len(calls))):
            call = calls[j]
            key = retry_keys.get(call["id"])
            if not key or "receipt" in call:
                continue
            if call["status"] == "completed":
                succeeded.add(key)
            elif call["status"] == "failed" and key in succeeded:
                hide.add((i, j))

    if not hide:
        return items

    cleaned = []
    sep = "、" if zh else ", "
    for item_idx, item in enumerate(items):
        if item.get("kind") != "action_run":
            cleaned.append(item)
            continue
        kept = [
            call for call_idx, call in enumerate(item.get("calls") or [])
            if (item_idx, call_idx) not in hide
        ]
        if not kept:
            continue
        item["calls"] = kept
        item["summary"] = sep.join(dict.fromkeys(c["label"] for c in kept))
        cleaned.append(item)
    return cleaned


def seal(items, status="done"):
    if items and items[-1]["kind"] == "action_run":
        run = items[-1]
        for call in run.get("calls") or []:
            if call.get("status") == "active":
                call["status"] = "cancelled"
                call.pop("key", None)
        if status in ("failed", "stopped") and run.get("calls") and all(
            c.get("status") == "completed" for c in run["calls"]
        ):
            run["status"] = "done"
        else:
            run["status"] = status
        run.pop("active_label", None)


def media_receipt(intent):
    result = intent.get("media_result") or {}
    state = result.get("status")
    status = {
        "cancelled": "cancelled",
        "failed": "failed",
        "quality_blocked": "failed",
        "provider_unknown": "failed",
    }.get(
        state, "completed" if result else "active"
    )
    keys = ("status", "role", "reserved_credits", "charged_credits", "delivered_to_chat", "error")
    return {
        "tool_name": intent["tool"],
        "status": status,
        "receipt": {key: result[key] for key in keys if key in result},
    }


def project_turn(opening, rows, *, latest, outputs, jobs, feedback):
    from app.chat.context import visible_attachments

    meta = opening.intent or {}
    start = milliseconds(opening.created_at)
    end = milliseconds(opening.updated_at or opening.created_at)
    turn = {
        "turn_id": str(opening.id),
        "run_id": meta.get("run_id") or str(opening.id),
        "seq": opening.seq,
        "status": {"in_flight": "working", "cancelled": "stopped", "failed": "failed"}.get(
            opening.turn_state, "completed"
        ),
        "user": {"at": start, "text": opening.content or "", "assets": visible_attachments(opening)},
        "active_dock": None,
    }
    if meta.get("skill"):
        turn["user"]["skill"] = meta["skill"]
    if meta.get("qa"):
        turn["user"]["qa"] = meta["qa"]
    zh = (
        meta["language"].startswith("zh")
        if meta.get("language")
        else any("\u4e00" <= c <= "\u9fff" for c in opening.content or "")
    )
    items, blocks, cards, candidates = [], [], {}, {}
    steps, waited = meta.get("steps"), meta.get("retry_wait_ms", 0)
    work_finished = None
    run_anchor = str(opening.id)
    resume_after_seq = meta.get("resume_after_seq", 0) or 0
    crossed_resume = False
    last_boundary_seq = opening.seq or 0
    ask_answered_at: dict[str, int] = {}
    media = {}
    represented = set()
    retry_keys = {}
    rows_by_id = {str(r.id): r for r in rows}
    folded_batch_siblings: set[str] = set()
    for row in rows:
        intent = row.intent or {}
        if intent.get("editor_media") and (intent.get("media_job") or intent.get("export_job")):
            sibling_ids = intent.get("sibling_receipts") or []
            tool_name = intent.get("tool")
            if tool_name in {"extract_subject", "generate_image", "generate_video"} and sibling_ids:
                group = [row]
                for sid in sibling_ids:
                    if sib := rows_by_id.get(str(sid)):
                        group.append(sib)
                        folded_batch_siblings.add(str(sid))
                total = len(group)
                results = [(r.intent or {}).get("media_result") or {} for r in group]
                succeeded = sum(1 for res in results if res.get("status") == "available")
                failed = sum(
                    1 for res in results
                    if res.get("status") in {"failed", "quality_blocked", "provider_unknown"}
                )
                cancelled = sum(1 for res in results if res.get("status") == "cancelled")
                settled_count = succeeded + failed + cancelled
                if settled_count < total:
                    agg_status = "active"
                elif succeeded > 0:
                    agg_status = "completed"
                elif cancelled == total:
                    agg_status = "cancelled"
                else:
                    agg_status = "failed"
                first_error = next((res["error"] for res in results if res.get("error")), None)
                reserved_total = sum(int(res.get("reserved_credits") or 0) for res in results)
                charged_values = [res.get("charged_credits") for res in results if res.get("charged_credits") is not None]
                charged_total = sum(int(v) for v in charged_values) if charged_values else (0 if tool_name == "extract_subject" else None)
                if succeeded > 0:
                    agg_result_status = "available"
                elif cancelled == total:
                    agg_result_status = "cancelled"
                elif all(res.get("status") == "provider_unknown" for res in results if res):
                    agg_result_status = "provider_unknown"
                else:
                    agg_result_status = "failed"
                default_role = {
                    "extract_subject": "foreground",
                    "generate_image": "image",
                    "generate_video": "video",
                }[tool_name]
                agg_receipt = {
                    "status": agg_result_status,
                    "role": next((res.get("role") for res in results if res.get("role")), default_role),
                    "batch_count": total,
                    "succeeded_count": succeeded,
                    "failed_count": failed,
                    "reserved_credits": reserved_total,
                    **({"charged_credits": charged_total} if charged_total is not None else {}),
                    **({"error": first_error} if first_error and succeeded == 0 else {}),
                }
                media[(tool_name, intent.get("native_call_id"))] = {
                    "tool_name": tool_name,
                    "status": agg_status,
                    "batch_count": total,
                    "receipt": agg_receipt,
                }
            else:
                media[(tool_name, intent.get("native_call_id"))] = media_receipt(intent)
    has_film_delivery = any(
        (r.intent or {}).get("tool") == "export_video"
        or bool((r.intent or {}).get("output_refs"))
        for r in rows
    )
    for row in rows:
        intent = row.intent or {}
        kind = intent.get("type")
        at = milliseconds(row.created_at)
        end = max(end, milliseconds(row.updated_at or row.created_at))
        mid = str(row.id)
        turn["seq"] = max(turn["seq"], row.seq or 0, intent.get("revision_seq", 0))
        if row.id == opening.id:
            continue
        if resume_after_seq and not crossed_resume and (row.seq or 0) > resume_after_seq:
            crossed_resume = True
            seal(items)
            run_anchor = f"resume:{resume_after_seq}"
        suppress_intermediate_visual = bool(intent.get("silent_chat_receipt")) or (
            has_film_delivery and intent.get("tool") in {"generate_image", "generate_video"}
        )
        for block in row.blocks or []:
            if suppress_intermediate_visual and block.get("kind") in {"image_preview", "video_preview"}:
                continue
            if block.get("kind") == "director_script":
                block = director_script_view(block)
                # Project separately from the signed document, including older invitations.
                blockers = (intent.get("creative_review") or {}).get("unresolved")
                if block.get("awaiting_approval") and blockers:
                    from app.chat.activity import sanitize_focus_text

                    questions = [sanitize_focus_text(q, max_len=240) for q in blockers if isinstance(q, str)]
                    block = {**block, "unresolved": [q for q in questions if q]}
            blocks.append({"message_id": mid, "block": block})
        for output_id in intent.get("output_refs", []):
            if output_id in outputs:
                cards[output_id] = outputs[output_id]
        if row.id in jobs:
            job = jobs[row.id]
            if (
                str(job.id) in outputs
                and job.status == "succeeded"
                and (intent.get("media_result") or {}).get("delivered_to_chat")
            ):
                cards[str(job.id)] = outputs[str(job.id)]
        if steps is None and intent.get("steps"):
            steps = intent["steps"]
        if kind == "activity":
            if frame := intent.get("frame"):
                # Batch declaration reserves a row for each proposed call. The
                # dispatcher can skip later members entirely, e.g. a review
                # proposed alongside a preview. Only show work after dispatch.
                if frame.get("call_state") in {"queued", "not_executed"}:
                    continue
                retry_keys[mid] = frame.get("retry_key")
                key = (frame.get("tool_name"), frame.get("call_id"))
                if key in media and key[1]:
                    frame = {**frame, **media[key]}
                    represented.add(key)
                # TerminalAccepted emits repairDone right after ask_user(inline=true)
                # persists its question row, so the repair receipt can carry a seq
                # after the inline_ask (both while unanswered and after the user
                # answers later). Keep it on the pre-ask run whenever it was
                # recorded before any answer timestamp.
                if (
                    frame.get("kind") == "repair"
                    and items
                    and items[-1]["kind"] == "inline_ask"
                    and (
                        items[-1]["id"] not in ask_answered_at
                        or at <= ask_answered_at[items[-1]["id"]]
                    )
                ):
                    pending_ask = items.pop()
                    lead_note = (
                        items.pop()
                        if items and items[-1].get("id") == f"{pending_ask['id']}-note"
                        else None
                    )
                    append_call(items, mid, frame, at, zh, run_id=f"run:{mid}")
                    seal(items)
                    if lead_note is not None:
                        items.append(lead_note)
                    items.append(pending_ask)
                else:
                    append_call(items, mid, frame, at, zh, run_id=f"run:{run_anchor}")
        elif kind == "interim_prose":
            seal(items)
            items.append({"id": mid, "kind": "note", "text": row.content})
            run_anchor = mid
            last_boundary_seq = max(last_boundary_seq, row.seq or 0)
        elif kind == "candidates_log":
            for event in intent["events"]:
                if event.get("kind") == "stock_set":
                    continue
                key = event["candidate_set_id"]
                if event["kind"] == "selection":
                    if key in candidates:
                        candidates[key]["selected"] = event["selected"]
                elif event.get("members"):
                    candidates[key] = {
                        "candidateSetId": key,
                        "kind": event["kind"],
                        "topic": event.get("topic", ""),
                        "members": event["members"],
                        "assetId": event.get("asset_id"),
                        "selected": event.get("selected", []),
                    }
        elif row.question:
            inline = bool(intent.get("inline") or intent.get("media_permission"))
            if inline:
                seal(items)
                if lead := (intent.get("ask") or {}).get("prose"):
                    items.append({"kind": "note", "id": f"{mid}-note", "text": lead})
                item = {
                    "id": mid,
                    "kind": "inline_ask",
                    "question": row.question["question"],
                    "status": "awaiting_user",
                }
                if row.answer:
                    answered_ms = milliseconds(row.answer["answered_at"])
                    ask_answered_at[mid] = answered_ms
                    item.update(
                        status="skipped" if row.answer["kind"] == "bail" else "answered",
                        answer_summary=" · ".join(
                            p["answer"] for p in question_pairs(row.question, row.answer)
                        ),
                    )
                    waited += max(0, answered_ms - at)
                items.append(item)
                run_anchor = mid
                last_boundary_seq = max(last_boundary_seq, row.seq or 0)
            else:
                work_finished = (
                    milliseconds(intent["reply_started_at"]) if intent.get("reply_started_at") else at
                )
                reply = {
                    "role": "framing",
                    "message_id": mid,
                    "created_at": row.created_at.isoformat(),
                    "text": row.content or "",
                }
                if mid in feedback:
                    reply["feedback"] = feedback[mid]
                turn["final_reply"] = reply
            if not row.answer:
                turn["status"] = "awaiting_user_reply"
                turn["active_dock"] = {
                    "id": mid,
                    "inline": inline,
                    "question": row.question,
                    "approval": bool(intent.get("media_permission")),
                }
                end = at
        elif intent.get("editor_media") and (intent.get("media_job") or intent.get("export_job")):
            if mid in folded_batch_siblings:
                continue
            key = (intent.get("tool"), intent.get("native_call_id"))
            if key not in represented:
                append_call(items, mid, media[key], at, zh, run_id=f"run:{run_anchor}")
            if opening.turn_state != "refused" and not intent.get("media_result") and turn["status"] == "completed":
                turn["status"] = "working"
        elif kind == "turn_stopped":
            if opening.turn_state == "cancelled" and row.seq > meta.get("resume_after_seq", 0):
                # Keep the visible fragment, but bind actions to this stop receipt.
                turn["final_reply"] = {
                    "text": turn.get("final_reply", {}).get("text", ""),
                    "message_id": mid,
                    "created_at": row.created_at.isoformat(),
                }
                if mid in feedback:
                    turn["final_reply"]["feedback"] = feedback[mid]
        elif (
            row.content
            and row.seq > meta.get("resume_after_seq", 0)
            and row.role == "assistant"
            and not intent.get("editor_media")
            and not intent.get("silent_chat_receipt")
        ):
            role = "error" if kind == "turn_failed" else "final"
            reply = {
                "created_at": row.created_at.isoformat(),
                "message_id": mid,
                "role": role,
                "text": row.content,
                "streaming": kind == "partial",
            }
            if mid in feedback:
                reply["feedback"] = feedback[mid]
            if playback := intent.get("playback"):
                reply["playback"] = playback
            if topup := intent.get("credit_topup"):
                reply["credit_topup"] = topup
            if checkpoint := intent.get("checkpoint"):
                reply["error_checkpoint"] = checkpoint
            work_finished = (
                milliseconds(intent["reply_started_at"]) if intent.get("reply_started_at") else at
            )
            turn["final_reply"] = reply
            if kind == "partial" and turn["status"] == "working":
                turn["status"] = "streaming_final"
    status = turn["status"]
    if status == "stopped" and meta.get("stop_requested_at"):
        end = milliseconds(meta["stop_requested_at"])
    if status in ("failed", "stopped"):
        role = "stopped" if status == "stopped" else "error"
        reply = turn.setdefault("final_reply", {"text": ""})
        if status == "failed" and not reply["text"]:
            # The prior attempt's checkpoint is outside the current revision.
            # A second interruption may have no durable reply of its own.
            reply["text"] = "本轮已中断。" if zh else "This turn was interrupted."
        reply.update(role=role, streaming=False)
        steps = [
            {**s, "status": "stopped"} if s["status"] in ("failed", "in_progress") else s
            for s in steps or []
        ]
    if items or steps or status == "working" or turn.get("final_reply") is not None:
        items = _fold_recovered_internal_failures(items, retry_keys, zh)
        inline = (turn.get("active_dock") or {}).get("inline")
        collapsed = status in ("completed", "streaming_final", "stopped") or (
            status == "awaiting_user_reply" and not inline
        )
        focus_seq = meta.get("focus_seq")
        focus_fresh = focus_seq is None or focus_seq > last_boundary_seq
        if status != "working":
            seal(items, {"stopped": "stopped", "failed": "failed"}.get(status, "done"))
        elif resume_after_seq and not crossed_resume:
            # Turn was retried after an interruption and has not emitted a new activity yet;
            # seal the pre-retry action_run so its stale start timestamp cannot inflate the live timer.
            seal(items)
        elif (
            meta.get("focus")
            and focus_fresh
            and items
            and items[-1]["kind"] == "action_run"
            and items[-1]["status"] in ("running", "thinking")
            and not (
                items[-1]["status"] == "thinking"
                and items[-1]["calls"]
                and items[-1]["calls"][-1].get("status") == "failed"
            )
            and not any(
                c["status"] == "active" and c.get("tool_name") in {"export_video", "review_video"}
                for c in items[-1]["calls"]
            )
        ):
            items[-1]["active_label"] = meta["focus"]
        turn["work"] = {
            "collapsed": collapsed or (not latest and status == "failed"),
            "items": items,
            # Use the same active-time origin as the eventual Worked label.
            # Do not count time spent waiting for an answer or a manual retry.
            "started_at_ms": start + waited,
            "elapsed_ms": max(0, (work_finished or end) - start - waited),
        }
        if steps:
            turn["work"]["steps"] = steps
    if (
        status in ("working", "streaming_final")
        and isinstance(meta.get("live_proposal"), dict)
        and isinstance(meta["live_proposal"].get("block"), dict)
        and not any(entry.get("block", {}).get("kind") == "director_script" for entry in blocks)
    ):
        reply_mid = (turn.get("final_reply") or {}).get("message_id") or str(opening.id)
        blocks.append({"message_id": reply_mid, "block": meta["live_proposal"]["block"]})
    if blocks or cards or candidates:
        turn["delivery"] = {
            "blocks": blocks,
            "outputs": list(cards.values()),
            "candidates": list(candidates.values()),
        }
    return turn


def _saved_cut(row, turn):
    """Identify older post-production documents that omitted their playback link."""
    intent = row.intent or {}
    proposal = intent.get("proposal") or {}
    version_id = proposal.get("base_version_id")
    reply = turn.get("final_reply") or {}
    if (
        not version_id or turn["status"] != "completed" or reply.get("role") != "final"
        or reply.get("message_id") != str(row.id) or intent.get("review_pause")
        or (intent.get("creative_review") or {}).get("version_id") != version_id
        or (intent.get("eval_meta") or {}).get("composition_version_id") != version_id
        or any(tag in reply["text"] for tag in ("#workbench:version/", "#workbench:output/"))
        or not any(b.get("kind") == "director_script" and b.get("awaiting_approval") is False for b in row.blocks or [])
        or not any(
            c.get("tool_name") == "preview" and c.get("status") == "completed"
            for item in (turn.get("work") or {}).get("items", []) for c in item.get("calls", [])
        )
    ):
        return None
    try:
        return UUID(str(version_id))
    except ValueError:
        return None


async def conversation_turns(db, conversation_id, *, current_turn=None):
    scope = [
        Message.conversation_id == conversation_id,
        Message.turn_id.is_not(None),
        Message.turn_state.is_distinct_from("retracted"),
    ]
    if current_turn is not None:
        scope.append(Message.turn_id == current_turn)
    rows = list(
        await db.scalars(
            select(Message).where(*scope).order_by(Message.seq).execution_options(populate_existing=True)
        )
    )
    groups = defaultdict(list)
    for row in rows:
        groups[row.turn_id].append(row)
    openings = [r for r in rows if r.role == "user" and r.turn_id == r.id]
    jobs = {
        j.receipt_id: j
        for j in await db.scalars(
            select(ExportJob).join(Message, Message.id == ExportJob.receipt_id).where(*scope)
        )
    }
    ids = {UUID(ref) for row in rows for ref in (row.intent or {}).get("output_refs", [])}
    ids.update(job.id for job in jobs.values())
    outputs = (
        {
            str(o.id): OutputResponse.model_validate(o).model_dump(mode="json")
            for o in await db.scalars(
                select(Output).where(
                    Output.id.in_(ids),
                    Output.project_id
                    == select(Conversation.project_id)
                    .where(Conversation.id == conversation_id)
                    .scalar_subquery(),
                )
            )
        }
        if ids
        else {}
    )
    feedback = {
        str(f.message_id): MessageFeedbackSummary(
            rating=f.rating, reason=f.reason, tags=f.tags or [], updated_at=f.updated_at
        ).model_dump(mode="json")
        for f in await db.scalars(
            select(MessageFeedback).where(
                MessageFeedback.conversation_id == conversation_id,
                MessageFeedback.message_id.in_([r.id for r in rows]),
            )
        )
    }
    turns = [
        project_turn(
            o, groups[o.id], latest=o is openings[-1], outputs=outputs, jobs=jobs, feedback=feedback
        )
        for o in openings
    ]
    # Recover the immutable version recorded on a legacy turn, never a newer
    # project head. Only query when a completed document actually needs it.
    missing = []
    for opening, turn in zip(openings, turns):
        reply = turn.get("final_reply") or {}
        if (turn["status"] == "failed" and (opening.intent or {}).get("editor_commits")
                and "#workbench:version/" not in reply.get("text", "")):
            # Older failures persisted a separate error after the recovery row.
            from app.chat.editor_recovery import _committed_edits

            edits = await _committed_edits(db, opening)
            if edits:
                missing.append((edits[-1][1].id, reply, opening))
            continue
        for row in groups[opening.id]:
            if (row.intent or {}).get("proposal") and (vid := _saved_cut(row, turn)):
                missing.append((vid, turn["final_reply"], opening))
    if missing:
        from app.chat.editor_recovery import draft_link
        from app.models.tables import Composition, CompositionVersion

        versions = {
            v.id: v for v in await db.scalars(
                select(CompositionVersion).join(Composition, Composition.id == CompositionVersion.composition_id)
                .where(
                    CompositionVersion.id.in_([vid for vid, _, _ in missing]),
                    Composition.origin_project_id == select(Conversation.project_id)
                    .where(Conversation.id == conversation_id).scalar_subquery(),
                    Composition.owner_id == select(Conversation.user_id)
                    .where(Conversation.id == conversation_id).scalar_subquery(),
                )
            ) if any(t.get("clips") for t in v.timeline.get("tracks", []))
        }
        for vid, reply, opening in missing:
            if version := versions.get(vid):
                lang = (opening.intent or {}).get("language")
                zh = lang.startswith("zh") if lang else any("\u4e00" <= c <= "\u9fff" for c in opening.content or "")
                reply["text"] += "\n\n" + draft_link(version, zh)
    surfaces = {
        c["candidateSetId"]: (turn, c)
        for turn in turns
        for c in (turn.get("delivery") or {}).get("candidates", [])
    }
    for row in rows:
        for event in (row.intent or {}).get("events", []):
            if event.get("kind") == "selection" and event["candidate_set_id"] in surfaces:
                owner, surface = surfaces[event["candidate_set_id"]]
                surface["selected"] = event["selected"]
                owner["seq"] = max(owner["seq"], row.seq)
    return turns


def turn_changes(previous, current):
    """Emit idempotent item updates and Unicode-offset text deltas in render order."""
    old_work, work = previous.get("work") or {}, current.get("work") or {}
    old_items = {item["id"]: item for item in old_work.get("items", [])}
    current_items = work.get("items", [])
    current_ids = [item["id"] for item in current_items]
    removed = bool(set(old_items) - set(current_ids))
    timing = {k: work[k] for k in ("collapsed", "elapsed_ms", "started_at_ms") if k in work}
    if "live_label" in work or "live_label" in old_work:
        timing["live_label"] = work.get("live_label")
    prune = {"work_item_ids": current_ids} if removed else {}
    state = {"status": current["status"]}
    changed = False
    for item in current_items:
        prior = old_items.get(item["id"])
        if prior != item:
            changed = True
            yield (
                "work.item.append" if prior is None else "work.item.update",
                {"item": item, "work_meta": timing, **prune, **state},
            )
    if old_work.get("steps") != work.get("steps"):
        changed = True
        yield "work.steps.update", {"work_meta": {**timing, "steps": work.get("steps", [])}, **prune, **state}
    if work.get("collapsed") and not old_work.get("collapsed"):
        yield "work.collapse", {"work_meta": timing, **prune, **state}
    elif (removed or (work and old_work != work)) and not changed:
        yield "work.item.update", {"work_meta": timing, **prune, **state}
    if previous.get("delivery") != current.get("delivery"):
        yield "delivery.set", {"delivery": current.get("delivery"), **state}
    before, reply = previous.get("final_reply"), current.get("final_reply")
    if before != reply:
        delta = None
        if reply is not None:
            text = reply["text"]
            prior = (before or {}).get("text", "")
            offset = len(prior) if text.startswith(prior) else 0
            delta = {
                "offset": offset,
                "text": text[offset:],
                "meta": {k: v for k, v in reply.items() if k != "text"},
            }
        yield "reply.delta", {"reply_delta": delta, **state}
    if previous.get("active_dock") != current.get("active_dock"):
        yield "dock.update", {"active_dock": current.get("active_dock"), **state}
    if previous["status"] != current["status"] and current["status"] in ("completed", "failed", "stopped"):
        yield "turn.settled", {"turn": current}
