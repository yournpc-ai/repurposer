"""Turn blocks derived from ordered domain facts. Both transports use this projection."""

from collections import defaultdict
from datetime import datetime
from uuid import UUID

from sqlalchemy import select

from app.models.schemas import MessageFeedbackSummary, OutputResponse
from app.models.tables import Conversation, ExportJob, Message, MessageFeedback, Output


def milliseconds(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    return int(value.timestamp() * 1000)


def question_pairs(question, answer):
    picks = {p["slot"]: p for p in answer.get("answers", [])}
    pairs = []
    for question_item in question.get("items") or [question]:
        pick = picks.get(question_item.get("slot"), answer)
        option_id = pick.get("option_id")
        if pick.get("kind") == "bail":
            option_id = question_item.get("recommended_id")
        label = next((o["label"] for o in question_item.get("options", []) if o["id"] == option_id), None)
        upload_text = pick.get("text") if pick.get("kind") == "upload" else None
        pairs.append(
            {
                "question": question_item["question"],
                "answer": label or upload_text or pick.get("text") or question_item.get("default_path") or "",
                "muted": answer["kind"] == "bail",
            }
        )
    return pairs


_KEY_LABELS = {
    "chat.activity.prepareWebMaterials": ("浏览官网", "Browse website"),
    "chat.activity.prepareWebMaterialsDone": ("浏览官网", "Browse website"),
    "chat.activity.importMusic": ("导入配乐", "Import music"),
}


_VERBS = (
    (("get_web_page",), "读取网页", "Read the web page"),
    (("capture_web",), "采集网页画面", "Capture the web page"),
    (("analyze_brand",), "分析品牌", "Analyze the brand"),
    (("freeze_director_ledger",), "确定导演方案", "Save the directing plan"),
    (("instantiate_template",), "载入模板", "Apply template"),
    (("configure_timeline",), "设置时间线", "Configure the timeline"),
    (("load_skill",), "查阅制作方法", "Read the editing guide"),
    (("extract_subject",), "主体抠像", "Cut out subject"),
    (("track_motion",), "运动跟踪", "Track motion"),
    (("search_stickers",), "检索贴纸", "Find stickers"),
    (("search_stock_media",), "检索图库", "Find stock media"),
    (("import_stock_media",), "导入图库素材", "Import stock media"),
    (("search_voices",), "检索音色", "Find voices"),
    (("search_sfx",), "检索音效", "Find sound effects"),
    (("insert_program",), "制作动效", "Build motion scene"),
    (("color_grade",), "画面调色", "Color grade"),
    (("post_process",), "光学与介质后处理", "Post-processing"),
    (("text", "subtitle", "caption"), "调整字幕", "Edit text"),
    (("trim", "split", "speed", "transition"), "剪辑节奏", "Trim and pace"),
    (("shape", "mask", "animate", "layer"), "精修画面", "Refine visuals"),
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


def append_call(items, row_id, frame, start, zh, *, run_id=None):
    if not items or items[-1]["kind"] != "action_run":
        items.append(
            {
                "kind": "action_run",
                "id": run_id or row_id,
                "started_at_ms": start,
                "elapsed_ms": 0,
                "calls": [],
            }
        )
    run = items[-1]
    label = action_label(frame.get("tool_name") or frame.get("key") or "", zh, key=frame.get("key"))
    call = {
        k: frame[k] for k in ("tool_name", "detail", "receipt", "error", "duration_ms", "key") if k in frame
    }
    raw_status = frame.get("status", "completed")
    if frame.get("call_state") == "awaiting_authorization":
        raw_status = "awaiting_approval"
    call.update(id=row_id, label=label, status=raw_status)
    # Fold superseded internal retries of the same tool once a subsequent call succeeds.
    tool_name = call.get("tool_name")
    if tool_name and raw_status == "completed":
        run["calls"] = [
            c for c in run["calls"]
            if not (c.get("tool_name") == tool_name and c.get("status") == "failed")
        ]
    run["calls"].append(call)
    active = next((c for c in reversed(run["calls"]) if c["status"] == "active"), None)
    run["status"] = "running" if active else "thinking"
    run["active_label"] = active["label"] if active else ""
    run["summary"] = ("、" if zh else ", ").join(dict.fromkeys(c["label"] for c in run["calls"]))
    end = (
        milliseconds(frame["settled_at"])
        if frame.get("settled_at")
        else start + (frame.get("duration_ms") or 0)
    )
    run["elapsed_ms"] = max(run["elapsed_ms"], end - run["started_at_ms"])


def _fold_recovered_internal_failures(items, turn_status, zh):
    """Hide self-healed internal tool failures from the user-facing WorkFold.

    Developer audit evidence remains persisted in DB / activity_forensics.
    Paid/delivery media receipts and terminal unrecovered failures stay visible.
    """
    flat: list[tuple[int, int, dict]] = []
    for item_idx, item in enumerate(items):
        if item.get("kind") == "action_run":
            for call_idx, call in enumerate(item.get("calls") or []):
                flat.append((item_idx, call_idx, call))
    if not flat:
        return items

    last_progress_pos = -1
    for pos, (_, _, call) in enumerate(flat):
        if call.get("status") in ("completed", "active", "awaiting_approval"):
            last_progress_pos = pos

    turn_settled_ok = turn_status in ("completed", "streaming_final", "awaiting_user_reply")
    hide: set[tuple[int, int]] = set()
    for pos, (item_idx, call_idx, call) in enumerate(flat):
        if call.get("status") != "failed":
            continue
        if call.get("receipt"):
            continue
        if turn_settled_ok or pos < last_progress_pos:
            hide.add((item_idx, call_idx))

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
    status = {"cancelled": "cancelled", "failed": "failed", "quality_blocked": "failed"}.get(
        state, "completed" if result else "active"
    )
    keys = ("status", "role", "reserved_credits", "charged_credits", "delivered_to_chat", "error")
    return {
        "tool_name": intent["tool"],
        "status": status,
        "receipt": {key: result[key] for key in keys if key in result},
    }


def project_turn(opening, rows, *, latest, outputs, jobs, feedback):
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
        "user": {"at": start, "text": opening.content or "", "assets": opening.attachments or []},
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
    steps, waited = meta.get("steps"), 0
    work_finished = None
    run_anchor = str(opening.id)
    last_boundary_seq = opening.seq or 0
    media = {}
    represented = set()
    for row in rows:
        intent = row.intent or {}
        if intent.get("editor_media") and (intent.get("media_job") or intent.get("export_job")):
            media[(intent.get("tool"), intent.get("native_call_id"))] = media_receipt(intent)
    for row in rows:
        intent = row.intent or {}
        kind = intent.get("type")
        at = milliseconds(row.created_at)
        end = max(end, milliseconds(row.updated_at or row.created_at))
        mid = str(row.id)
        turn["seq"] = max(turn["seq"], row.seq or 0, intent.get("revision_seq", 0))
        if row.id == opening.id:
            continue
        for block in row.blocks or []:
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
                if frame.get("call_state") == "not_executed":
                    continue
                key = (frame.get("tool_name"), frame.get("call_id"))
                if key in media and key[1]:
                    frame = {**frame, **media[key]}
                    represented.add(key)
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
                    item.update(
                        status="skipped" if row.answer["kind"] == "bail" else "answered",
                        answer_summary=" · ".join(
                            p["answer"] for p in question_pairs(row.question, row.answer)
                        ),
                    )
                    waited += max(0, milliseconds(row.answer["answered_at"]) - at)
                items.append(item)
                run_anchor = mid
                last_boundary_seq = max(last_boundary_seq, row.seq or 0)
            else:
                work_finished = (
                    milliseconds(intent["reply_started_at"]) if intent.get("reply_started_at") else at
                )
                turn["final_reply"] = {"role": "framing", "message_id": mid, "text": row.content or ""}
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
            key = (intent.get("tool"), intent.get("native_call_id"))
            if key not in represented:
                append_call(items, mid, media[key], at, zh, run_id=f"run:{run_anchor}")
            if opening.turn_state != "refused" and not intent.get("media_result") and turn["status"] == "completed":
                turn["status"] = "working"
        elif (
            kind != "turn_stopped"
            and row.content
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
        reply.update(role=role, streaming=False)
        steps = [
            {**s, "status": "stopped"} if s["status"] in ("failed", "in_progress") else s
            for s in steps or []
        ]
    if items or steps or status == "working" or turn.get("final_reply") is not None:
        items = _fold_recovered_internal_failures(items, status, zh)
        inline = (turn.get("active_dock") or {}).get("inline")
        collapsed = status in ("completed", "streaming_final") or (
            status == "awaiting_user_reply" and not inline
        )
        focus_seq = meta.get("focus_seq")
        focus_fresh = focus_seq is None or focus_seq > last_boundary_seq
        if status != "working":
            seal(items, {"stopped": "stopped", "failed": "failed"}.get(status, "done"))
        elif (
            meta.get("focus")
            and focus_fresh
            and items
            and items[-1]["kind"] == "action_run"
            and items[-1]["status"] == "running"
            and not any(
                c["status"] == "active" and "export" in (c.get("tool_name") or "")
                for c in items[-1]["calls"]
            )
        ):
            items[-1]["active_label"] = meta["focus"]
        turn["work"] = {
            "collapsed": collapsed or (not latest and status in ("failed", "stopped")),
            "items": items,
            "started_at_ms": start,
            "elapsed_ms": max(0, (work_finished or end) - start - waited),
        }
        if steps:
            turn["work"]["steps"] = steps
    if blocks or cards or candidates:
        turn["delivery"] = {
            "blocks": blocks,
            "outputs": list(cards.values()),
            "candidates": list(candidates.values()),
        }
    return turn


async def conversation_turns(db, conversation_id, *, current_turn=None):
    scope = [Message.conversation_id == conversation_id, Message.turn_id.is_not(None)]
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
