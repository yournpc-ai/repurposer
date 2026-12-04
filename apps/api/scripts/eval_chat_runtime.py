"""Live HTTP journeys on the local dev stack. Template publication uses the evaluation catalog."""

import asyncio
import hashlib
import json
import mimetypes
import os
import time
from dataclasses import asdict
from pathlib import Path
from uuid import UUID

import httpx
from sqlalchemy import select

from app.chat.conversation_context import context_items
from app.models.database import AsyncSessionLocal
from app.models.tables import (
    Asset,
    Composition,
    CompositionVersion,
    Conversation,
    CreditTransaction,
    ExportJob,
    MediaJob,
    Message,
    MessageFeedback,
    Output,
)
from app.providers import storage
from scripts.eval_chat_e2e import (
    collect_sse_telemetry,
    parse_sse_frames,
    probe_mp4_audiovisual,
    score_chat_turn,
    review_image_deliveries,
)


def local_api_origin():
    from urllib.parse import urlsplit

    url = os.getenv("EVAL_LOCAL_API", "http://127.0.0.1:8000")
    parts = urlsplit(url)
    if (
        parts.scheme != "http"
        or parts.hostname not in ("localhost", "127.0.0.1")
        or parts.username
        or parts.path.strip("/")
    ):
        raise ValueError("Live Studio evaluation requires a loopback API origin")
    return url


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False, default=str))


async def request(client, method, path, **kwargs):
    response = await client.request(method, path, **kwargs)
    if response.is_error:
        raise ValueError(f"{method} {path} returned HTTP {response.status_code}: {response.text[:500]}")
    response.raise_for_status()
    return response


async def library_mentions(owner, ids):
    mentions = []
    async with AsyncSessionLocal() as db:
        for value in ids:
            asset = await db.get(Asset, UUID(value))
            if not asset or asset.user_id != owner or asset.project_id or asset.persona_id:
                raise ValueError("Library mention must belong to the signed-in owner")
            if not asset.file_url.startswith(storage.library_dir(owner, asset.id) + "/"):
                raise ValueError("Expected permanent library storage")
            if not await storage.exists(asset.file_url):
                raise ValueError("Library object missing")
            mentions.append({"type": "asset", "id": value, "label": asset.title})
    return mentions


async def history(client, conversation):
    return (await request(client, "GET", f"/api/v1/chat/conversations/{conversation}/messages")).json()[
        "items"
    ]


async def stream_turn(client, endpoint, body, path):
    # Flush frames during the request so a provider timeout retains evidence.
    async with (
        asyncio.timeout(720),
        client.stream("POST", endpoint, json=body, headers={"Accept": "text/event-stream"}) as response,
    ):
        response.raise_for_status()
        with path.open("w") as f:
            async for line in response.aiter_lines():
                f.write(line + "\n")
                f.flush()
    return read_stream(path)


def read_stream(path):
    telemetry = collect_sse_telemetry(parse_sse_frames(path.read_text()))
    if telemetry.error_payload or not telemetry.done_payload:
        raise RuntimeError(f"Chat stream ended without success: {telemetry.error_payload}")
    return telemetry


async def upload(client, project, files):
    mentions = []
    for path in files:
        mime = mimetypes.guess_type(path)[0]
        if not mime or mime.split("/")[0] not in ("video", "audio", "image"):
            raise ValueError(f"Unsupported fixture: {path.name}")
        with path.open("rb") as f:
            resp = await request(
                client,
                "POST",
                f"/api/v1/projects/{project}/assets/upload",
                data={"type": mime.split("/")[0]},
                files={"file": (path.name, f, mime)},
            )
        mentions.append({"type": "asset", "id": resp.json()["id"], "label": path.name})
    return mentions


def inputs(name, fixtures):
    fields = {
        "CASE-01": ("figure5",),
        "CASE-02": ("speaker", "harbour"),
        "CASE-03": ("city_clips", "music"),
        "CASE-04": ("harbour", "speaker"),
        "CASE-05": ("reference", "harbour"),
        "CASE-06": ("harbour", "speaker"),
        "CASE-07": (),
        "CASE-08": ("harbour",),
    }[name]
    missing = [key for key in fields if not fixtures.get(key)]
    if missing:
        raise ValueError("Missing fixtures: " + ", ".join(missing))
    files = []
    brief = ""
    if "figure5" in fields:
        figure = Path(fixtures["figure5"])
        if figure.suffix.lower() in (".txt", ".md"):
            brief = figure.read_text().strip()
            if not brief:
                raise ValueError("Figure 5 manuscript is empty")
        else:
            files.append(figure)
    if "city_clips" in fields:
        clips = [Path(p).resolve() for p in fixtures["city_clips"]]
        if len(set(clips)) < 10:
            raise ValueError("At least ten distinct city clips are required")
        files.extend([*clips, Path(fixtures["music"])])
    if "reference" in fields:
        files.append(Path(fixtures["reference"]))
    library = []
    for key in (k for k in fields if k in ("speaker", "harbour")):
        value = fixtures[key]
        if isinstance(value, dict) and name != "CASE-04":
            files.append(Path(value["file"]))
        else:
            if not isinstance(value, str):
                raise ValueError("Cross-project reuse requires the original library asset ID")
            library.append(str(UUID(value)))
    for file in files:
        if not file.is_file():
            raise ValueError(f"Missing fixture {file}")
    if "city_clips" in fields:
        digests = set()
        for clip in clips:
            with clip.open("rb") as stream:
                digests.add(hashlib.file_digest(stream, "sha256").digest())
        if len(digests) < 10:
            raise ValueError("City clips must contain ten distinct recordings")
    return brief, files, library


async def head(project):
    async with AsyncSessionLocal() as db:
        return (
            await db.scalars(
                select(CompositionVersion)
                .join(Composition, Composition.current_version_id == CompositionVersion.id)
                .where(Composition.origin_project_id == project)
            )
        ).one_or_none()


async def ledger(project):
    async with AsyncSessionLocal() as db:
        exports = [
            str(i) for i in await db.scalars(select(ExportJob.id).where(ExportJob.project_id == project))
        ]
        media = [str(i) for i in await db.scalars(select(MediaJob.id).where(MediaJob.project_id == project))]
        rows = await db.scalars(
            select(CreditTransaction)
            .where(
                CreditTransaction.ref["export_id"].astext.in_(exports)
                | CreditTransaction.ref["media_job_id"].astext.in_(media)
            )
            .order_by(CreditTransaction.created_at, CreditTransaction.id)
        )
        return [{"key": t.idempotency_key, "kind": t.kind, "amount": t.amount, "ref": t.ref} for t in rows]


async def active_jobs(project):
    async with AsyncSessionLocal() as db:
        for model in (MediaJob, ExportJob):
            if await db.scalar(
                select(model.id)
                .where(model.project_id == project, model.status.in_(["queued", "running", "pending"]))
                .limit(1)
            ):
                return True
    return False


async def settle(project):
    async with asyncio.timeout(600):
        while await active_jobs(project):
            await asyncio.sleep(1)


async def exported(client, owner, project, version, folder):
    from app.tools.video.contact_sheet import build_contact_sheets
    from app.tools.video.review import ReviewFrame

    entries = (await request(client, "GET", f"/api/v1/projects/{project}/chat/outputs")).json()
    async with AsyncSessionLocal() as db:
        for entry in entries:
            out = await db.get(Output, UUID(entry["output_id"]))
            if not out or out.project_id != project or out.composition_version_id != version.id:
                continue
            key = out.files.get("video")
            if not storage.matches_export_location(key, owner, project, out.id):
                raise ValueError("Output location is inconsistent with its receipt")
            folder.mkdir(exist_ok=True)
            path = folder / "film.mp4"
            data = await storage.read(key)
            digest = hashlib.sha256(data).hexdigest()
            if digest != out.files.get("video_sha256"):
                raise ValueError("Downloaded MP4 differs from the verified delivery digest")
            path.write_bytes(data)
            times = tuple(
                (s["range"]["start"] + s["range"]["end"]) / (2 * version.settings["timebase"])
                for s in version.scenes
            )
            probe = probe_mp4_audiovisual(path, frame_out_dir=folder / "frames", sample_seconds=times)
            if probe.extracted_pngs:
                frames = []
                for index, png in enumerate(probe.extracted_pngs):
                    data_png = Path(png).read_bytes()
                    frame_index = int(Path(png).stem.split("_f")[-1])
                    frames.append(
                        ReviewFrame(
                            str(index + 1),
                            frame_index,
                            frame_index / probe.fps,
                            version.scenes[index]["scene_id"],
                            data_png,
                            hashlib.sha256(data_png).hexdigest(),
                            None,
                        )
                    )
                for i, sheet in enumerate(
                    build_contact_sheets(frames, width=probe.width, height=probe.height)
                ):
                    (folder / ("contact-sheet.jpg" if i == 0 else f"contact-sheet-{i + 1}.jpg")).write_bytes(
                        sheet.jpeg
                    )
            return {
                **asdict(probe),
                "sha256": digest,
                "version_id": str(version.id),
                "output_id": str(out.id),
            }
    raise ValueError("Chat has no delivered Output pinned to the current version")


def decision(question, direction, opening):
    topics = question.get("items") or [question]
    # Creative slot names are supplied by the real model. Send the scripted
    # user's brief with the card reply so rendering can't begin on a guessed brief.
    brief_slot = next((item for item in topics if item.get("allow_freeform")
                       and item.get("slot") not in {"aspect", "duration"}), None)

    def answer(item):
        if item is brief_slot:
            return {"kind": "freeform", "text": direction}
        options = item.get("options") or []
        if options:
            # An explicit sound brief takes precedence over a recommended voice-over.
            silent = ("不加旁白", "不加新旁白", "无旁白", "不要旁白", "不需要旁白")
            if any(term in direction for term in silent):
                for opt in options:
                    if any(term in str(opt.get("label") or opt.get("value", "")) for term in silent):
                        return {"kind": "option", "option_id": opt["id"]}
            requested = {
                "aspect": "16:9" if "横屏" in opening else None,
                "duration": 6 if "六秒" in opening else None,
            }.get(item.get("slot"))
            chosen = next(
                (
                    opt["id"]
                    for opt in options
                    if requested is not None and str(opt.get("value")) == str(requested)
                ),
                None,
            )
            return {"kind": "option", "option_id": chosen or item.get("recommended_id") or options[0]["id"]}
        if not item.get("allow_freeform"):
            raise ValueError("Question has no available answer")
        return {"kind": "freeform", "text": direction}

    if question.get("items"):
        return {
            "kind": "group",
            "group_digest": question["group_digest"],
            "answers": [{"slot": item["slot"], **answer(item)} for item in question["items"]],
        }
    return answer(question)


async def drive(case, fixtures, client, owner, folder, card):
    from app.skills import SKILL_REGISTRY
    from app.providers.llm.trace import _trace_path
    from scripts.eval_case_checks import check_case, browser_evidence, home_opening, publish_case_template, delete_reused_source_project, stop_export, cache_state

    brief, files, library_ids = inputs(case.name, fixtures)
    mentions = await library_mentions(owner, library_ids)
    projects, versions, exchanges = [], [], []
    conversation = None
    last_row = None
    budget = int(os.environ.get("EVAL_EXPORT_CREDITS_PER_CASE", 36 if case.name == "CASE-05" else 24))
    if budget < 0:
        raise ValueError("The evaluation export budget must be nonnegative")
    observed_calls = set()
    proof = card["evidence"]
    proof["export_budget_credits"] = budget
    trace = _trace_path()
    for index, prompt in enumerate(case.turns, 1):
        offset = trace.stat().st_size if trace and trace.exists() else 0

        def audit_images(score, conversation_id, opening_id):
            if trace is None or not trace.exists():
                score["checks"]["provider_image_audit_available"] = False
            else:
                audit = review_image_deliveries(trace, offset, str(conversation_id), str(opening_id))
                proof.setdefault("provider_media", {})[index] = audit
                score["checks"]["no_repeated_images"] = not audit["duplicates"]
                score["checks"]["provider_image_audit_available"] = bool(audit["requests"]) or not score["model_iterations"]
            score["passed"] = all(score["checks"].values())

        if index == 4 and case.name == "CASE-04":
            proof["preview_after_delete"] = await delete_reused_source_project(client, owner, projects, versions, fixtures)
        new_project = index == 1 or (index == 3 and case.name in ("CASE-04", "CASE-06"))
        body = {}
        home = case.name == "CASE-06" and new_project
        home_started = time.monotonic() if home else None
        if home:
            key = "harbour" if index == 1 else "speaker"
            launch = await home_opening(client, index, prompt, fixtures[key], mentions, folder,
                                        card_title=proof.get("published_template", {}).get("title"))
            if index == 3 and launch["template"] != proof["published_template"]["skill_version_id"]:
                raise ValueError("Home did not open the published version of the first cut")
            proof.setdefault("home_openings", []).append(launch)
            proof.setdefault("source_assets", {})[key] = launch["asset"]
            project = UUID(launch["project"])
            projects.append(project)
            proof["projects"] = list(map(str, projects))
            proof["template"] = launch["template"]
            conversation = last_row = None
        elif new_project:
            project = UUID(
                (
                    await request(
                        client,
                        "POST",
                        "/api/v1/projects",
                        json={"title": f"WS-3A {case.name}", "language": "zh"},
                    )
                ).json()["id"]
            )
            projects.append(project)
            proof["projects"] = list(map(str, projects))
            conversation = None
            last_row = None
            body["first_message"] = True
            uploaded = await upload(client, project, files)
            proof["source_assets"] = {
                key: (
                    next(m["id"] for f, m in zip(files, uploaded, strict=True) if f == Path(value["file"]))
                    if isinstance(value, dict)
                    else value
                )
                for key, value in fixtures.items()
                if key in ("speaker", "harbour")
                and (not isinstance(value, dict) or Path(value["file"]) in files)
            }
            body["mentions"] = mentions + uploaded[: 10 - len(mentions)]
            body["attachments"] = [
                {"id": m["id"], "name": m["label"], "type": mimetypes.guess_type(m["label"])[0].split("/")[0]}
                for m in uploaded[10 - len(mentions) : 15 - len(mentions)]
            ]
            if len(uploaded) + len(mentions) > 15:
                # All project uploads remain available to prepare_video_materials.
                prompt += " 项目素材中还有其余实拍，也请一并使用。"
            if index == 1 and case.skill:
                body["skill"] = {
                    "kind": "builtin",
                    "skill_id": case.skill,
                    "version": SKILL_REGISTRY[case.skill].metadata["version"],
                }
        if index == 1 and brief:
            prompt += "\n" + brief
        body.update(project_id=str(project), message=prompt)
        if conversation:
            body["conversation_id"] = conversation
        endpoint = "/api/v1/chat"
        if conversation and last_row and last_row.get("question") and not last_row.get("answer"):
            endpoint = f"/api/v1/chat/messages/{last_row['id']}/answer"
            answer_body = decision(last_row["question"], prompt, case.turns[0])
            proof.setdefault("decisions", []).append({"index": index, "answer": answer_body})
            supplies_direction = answer_body["kind"] == "freeform" or any(
                item.get("text") == prompt for item in answer_body.get("answers", ())
            )
            if supplies_direction and not (case.name in ("CASE-07", "CASE-08") and index == 3):
                body = answer_body
            else:
                clarification = await stream_turn(
                    client, endpoint, answer_body, folder / f"turn-{index}-decision.sse"
                )
                follow = clarification.done_payload.get("follow_up")
                for further in range(3):
                    if not follow or not follow.get("question"):
                        break
                    async with AsyncSessionLocal() as db:
                        receipt = await db.get(Message, UUID(follow["id"]))
                        permission = (receipt.intent or {}).get("media_permission")
                    if permission:
                        high = permission["quote"]["total"][1]
                        approved = receipt.intent["tool"] == "export_video" and "导出" in prompt and 0 <= high <= budget
                        reply = {"kind": "option", "option_id": "approve" if approved else "decline"}
                        if approved:
                            budget -= high
                        proof.setdefault("quote_decisions", []).append(
                            {"index": index, "tool": receipt.intent["tool"], "maximum": high, "answer": reply}
                        )
                    else:
                        reply = decision(follow["question"], prompt, case.turns[0])
                    clarification = await stream_turn(
                        client, f"/api/v1/chat/messages/{follow['id']}/answer", reply,
                        folder / f"turn-{index}-decision-{further+2}.sse",
                    )
                    follow = clarification.done_payload.get("follow_up")
                if follow and follow.get("question"):
                    raise ValueError("Clarifications did not converge before the requested edit")
                await settle(project)
                endpoint = "/api/v1/chat"
        started = home_started or time.monotonic()
        if case.name == "CASE-08" and index == 3:
            proof["stop"] = await stop_export(client, project, conversation, endpoint, body, folder, budget)
            stopped = proof["stop"]
            rows = await history(client, conversation)
            write_json(folder / "history-3.json", rows)
            stopped_rows = [
                r
                for r in rows
                if r["turn_id"] == stopped["opening"]
                and (r.get("intent") or {}).get("type") == "turn_stopped"
            ]
            frames = []
            for leg in sorted(folder.glob("turn-3*.sse")):
                frames.extend(parse_sse_frames(leg.read_text()))
            telemetry = collect_sse_telemetry(frames)
            telemetry.assistant_chunks.extend(
                r["content"]
                for r in rows
                if r["turn_id"] == stopped["opening"] and r["role"] == "assistant" and r["content"]
            )
            score = asdict(
                score_chat_turn(
                    turn_index=index,
                    prompt=prompt,
                    telemetry=telemetry,
                    elapsed_seconds=time.monotonic() - started,
                )
            )
            # A stopped stream can end before a done frame. Its terminal evidence is the persisted Stop notice.
            terminal = {
                "cancelled": stopped["turn_state"] == "cancelled",
                "single_stop_notice": len(stopped_rows) == 1,
                "export_receipt": stopped["tool"] == "export_video",
            }
            score["checks"] = {
                k: score["checks"][k]
                for k in ("zero_internal_id_leaks", "within_turn_deadline")
            }
            score["checks"].update(terminal)
            audit_images(score, conversation, stopped["opening"])
            card["turns"].append(score)
            last_row = None
            versions.append(await head(project))
            continue
        if home:
            telemetry = read_stream(folder / f"turn-{index}.sse")
        elif index == 3 and case.name == "CASE-07":
            proof["hit"] = await browser_evidence(client, project, conversation, folder, edit_prompt=prompt)
            telemetry = read_stream(folder / "turn-3.sse")
        else:
            telemetry = await stream_turn(client, endpoint, body, folder / f"turn-{index}.sse")
        done = telemetry.done_payload
        conversation = conversation or done["conversation_id"]
        opening = done.get("user_message") or done.get("answered_question") or {}
        opening_id = opening.get("turn_id") or opening.get("id")
        last_row = done.get("assistant_message") or done.get("follow_up")
        # Preserve the completed exchange even if a later quote or worker blocks this turn.
        proof.setdefault("openings", []).append(
            {"index": index, "opening": opening_id, "conversation": conversation}
        )
        # Quotes are validated from the persisted receipt that the answer endpoint will settle.
        card["turns"].append(
            asdict(
                score_chat_turn(
                    turn_index=index,
                    prompt=prompt,
                    telemetry=telemetry,
                    elapsed_seconds=time.monotonic() - started,
                )
            )
        )
        for attempt in range(3):
            if not last_row or not last_row.get("question"):
                break
            async with AsyncSessionLocal() as db:
                receipt = await db.get(Message, UUID(last_row["id"]))
                permission = receipt.intent.get("media_permission") if receipt and receipt.intent else None
            if not permission:
                break
            tool = receipt.intent["tool"]
            high = permission["quote"]["total"][1]
            if tool != "export_video" or "导出" not in prompt or not 0 <= high <= budget:
                await stream_turn(
                    client,
                    f"/api/v1/chat/messages/{receipt.id}/answer",
                    {"kind": "option", "option_id": "decline"},
                    folder / f"turn-{index}-declined.sse",
                )
                proof.setdefault("declined_quotes", []).append(
                    {"index": index, "tool": tool, "maximum": high}
                )
                if tool == "export_video" and "导出" in prompt:
                    raise ValueError(f"Export quote {high} exceeds remaining budget {budget}")
                last_row = None
                break
            budget -= high
            follow = await stream_turn(
                client,
                f"/api/v1/chat/messages/{receipt.id}/answer",
                {"kind": "option", "option_id": "approve"},
                folder / f"turn-{index}-permission-{attempt}.sse",
            )
            last_row = follow.done_payload.get("assistant_message") or follow.done_payload.get("follow_up")
            for event, count in follow.event_counts.items():
                telemetry.event_counts[event] = telemetry.event_counts.get(event, 0) + count
            telemetry.activities.extend(follow.activities)
            telemetry.assistant_chunks.extend(follow.assistant_chunks)
            telemetry.steps_snapshots.extend(follow.steps_snapshots)
            telemetry.focus_messages.extend(follow.focus_messages)
            telemetry.activity_details.extend(follow.activity_details)
        await settle(project)
        rows = await history(client, conversation)
        from scripts.eval_chat_e2e import check_internal_id_leaks

        visible = [r["content"] for r in rows if r["role"] == "assistant" and r["content"]]
        leaks = [leak for line in visible for leak in check_internal_id_leaks(line)]
        card["overall_checks"][f"turn_{index}_history_no_id_leaks"] = not leaks
        if leaks:
            proof.setdefault("replay_leaks", {})[index] = leaks
        write_json(folder / f"history-{index}.json", rows)
        async with AsyncSessionLocal() as db:
            conv = await db.get(Conversation, UUID(conversation))
            items = [item for item in context_items(conv.context) if item["turn_id"] == opening_id]
        items = [item for item in items if (opening_id, item["call_id"]) not in observed_calls]
        observed_calls.update((opening_id, item["call_id"]) for item in items)
        exchanges.append(items)
        write_json(folder / "exchanges.json", exchanges)
        if case.name in ("CASE-02", "CASE-05"):
            for item in items:
                if item["tool"] != "probe_reference_video" or not item["ok"] or not item["media_refs"]:
                    continue
                observed = json.loads(item["text"])
                pages = {sheet["sha256"]: sheet["page"] for sheet in observed["contact_sheets"]}
                for ref in item["media_refs"]:
                    if ref["digest"] not in pages:
                        continue
                    jpeg = await storage.read(ref["storage_key"])
                    if hashlib.sha256(jpeg).hexdigest() != ref["digest"]:
                        raise ValueError("Reference sheet differs from its tool receipt")
                    name = f"reference-{ref['digest'][:16]}-p{pages[ref['digest']]}.jpg"
                    (folder / name).write_bytes(jpeg)
                    proof.setdefault("reference_sheets", {})[name] = ref["digest"]
        telemetry.activities.extend({"call_id": i["call_id"], "tool_name": i["tool"]} for i in items)
        if last_row:
            # eval_meta is deliberately removed from public SSE and transcript DTOs.
            async with AsyncSessionLocal() as db:
                settled = await db.get(Message, UUID(last_row["id"]))
                meta = (settled.intent or {}).get("eval_meta") or {}
            telemetry.done_payload = {**done, "assistant_message": {
                **last_row, "intent": {**(last_row.get("intent") or {}), "eval_meta": meta},
            }}
        score = score_chat_turn(
            turn_index=index, prompt=prompt, telemetry=telemetry, elapsed_seconds=time.monotonic() - started
        )
        card["turns"][-1] = asdict(score)
        audit_images(card["turns"][-1], conversation, opening_id)
        version = await head(project)
        versions.append(version)
        if version:
            write_json(
                folder / f"version-{index}.json",
                {
                    key: getattr(version, key)
                    for key in (
                        "id",
                        "content_digest",
                        "timeline",
                        "sources",
                        "scenes",
                        "settings",
                        "skill_provenance",
                    )
                },
            )
        proof.setdefault("heads", []).append(str(version.id) if version else None)
        if index == 2 and case.name in ("CASE-01", "CASE-04", "CASE-05", "CASE-06", "CASE-07"):
            if not version:
                raise ValueError("First cut missing before comparison")
            proof["first_delivery"] = await exported(client, owner, project, version, folder / "before")
        if index == 2 and case.name == "CASE-06":
            proof["published_template"] = await publish_case_template(client, owner, project, version, folder)
        if index == 2 and case.name in ("CASE-01", "CASE-07"):
            proof["cache_before"] = await cache_state(client, project, version)
        if index == 3 and case.name == "CASE-05" and version:
            proof["second_delivery"] = await exported(client, owner, project, version, folder / "revised")
        if last_row and last_row.get("question") and index == len(case.turns):
            raise ValueError("Delivery ended at a question")
    if not versions[-1]:
        raise ValueError("No saved current version after final turn")
    checks = card["overall_checks"]
    checks["all_turns_passed"] = len(card["turns"]) == len(case.turns) and all(
        t["passed"] for t in card["turns"]
    )
    tools = {e["tool"] for turn in exchanges for e in turn if e["ok"]}
    checks.update({f"tool_{name}": name in tools for name in case.expected_tools})
    card["media_probe"] = await exported(client, owner, project, versions[-1], folder)
    checks["export_media_probe"] = card["media_probe"]["passed"]
    checks.update(
        await check_case(case.name, client, owner, projects, versions, exchanges, fixtures, card, folder)
    )
    rows = await history(client, conversation)
    charges = await ledger(project)
    proof["ledger"] = charges
    front = await browser_evidence(client, project, conversation, folder)
    again = await history(client, conversation)
    ids = [r["id"] for r in rows]

    def replay_facts(items):
        return [
            (
                r["id"],
                r["seq"],
                r["turn_state"],
                r["display_role"],
                r["content"],
                r["steps"],
                r["question"],
                r["answer"],
                (r.get("intent") or {}).get("output_refs"),
            )
            for r in items
        ]

    checks["hard_refresh"] = bool(
        front
        and replay_facts(rows) == replay_facts(again)
        and len(ids) == len(set(ids))
        and [r["seq"] for r in rows] == sorted({r["seq"] for r in rows})
    )
    checks["refresh_kept_version"] = (await head(project)).id == versions[-1].id
    checks["refresh_kept_ledger"] = charges == await ledger(project)
    if last_row:
        await request(
            client,
            "POST",
            f"/api/v1/chat/messages/{last_row['id']}/feedback",
            json={"rating": "good" if all(checks.values()) else "bad", "reason": "WS-3A", "tags": ["eval"]},
        )
        async with AsyncSessionLocal() as db:
            feedback = await db.scalar(
                select(MessageFeedback).where(
                    MessageFeedback.message_id == UUID(last_row["id"]), MessageFeedback.user_id == owner
                )
            )
            card["feedback_snapshot_verified"] = bool(feedback and feedback.context_snapshot)
    checks["feedback_snapshot_verified"] = card["feedback_snapshot_verified"]


async def run(case, fixtures, folder):
    from scripts.eval_chat_e2e import render_eval_report

    folder.mkdir(parents=True, exist_ok=True)
    if (
        (folder / "eval_scorecard.json").exists()
        or any(folder.glob("turn-*.sse"))
        or (folder / "film.mp4").exists()
    ):
        raise ValueError("Use a fresh output directory to preserve prior attempts")
    started = time.monotonic()
    card = {
        "scenario": case.name,
        "title": case.title,
        "turns": [],
        "evidence": {},
        "overall_checks": {},
        "feedback_snapshot_verified": False,
        "passed": False,
    }
    try:
        inputs(case.name, fixtures)
        token = os.getenv("EVAL_STUDIO_TOKEN")
        if not token and (state_path := os.getenv("EVAL_STUDIO_STATE")):
            state = json.loads(Path(state_path).read_text())
            origin = os.getenv("EVAL_STUDIO_ORIGIN", "http://localhost:3000")
            token = next(
                (
                    entry["value"]
                    for site in state["origins"]
                    if site["origin"] == origin
                    for entry in site["localStorage"]
                    if entry["name"] == "repurposer-token"
                ),
                None,
            )
        if not token:
            raise ValueError("Studio login required (EVAL_STUDIO_TOKEN or EVAL_STUDIO_STATE)")
        async with httpx.AsyncClient(
            base_url=local_api_origin(),
            trust_env=False,
            timeout=720,
            headers={"Authorization": f"Bearer {token}"},
        ) as client:
            profile = (await request(client, "GET", "/api/v1/auth/profile")).json()
            prefs = (await request(client, "GET", "/api/v1/auth/settings")).json()
            if prefs["confirm_credits"] != "ask":
                raise ValueError(
                    "Use a Studio evaluation account with per-request credit confirmation enabled"
                )
            card["environment"] = {
                "api": str(client.base_url),
                "storage": "local" if storage.is_local_storage() else "TOS",
            }
            await drive(case, fixtures, client, UUID(profile["id"]), folder, card)
        card["passed"] = bool(card["overall_checks"]) and all(card["overall_checks"].values())
    except Exception as exc:
        card["status"] = "FAIL" if any(folder.glob("turn-*.sse")) else "BLOCKED"
        card["error"] = (
            str(exc) or "Operation timed out"
            if isinstance(exc, TimeoutError)
            else f"{type(exc).__name__}: {exc}"
        )
    finally:
        card.setdefault("status", "PASS" if card["passed"] else "FAIL")
        card["total_elapsed_seconds"] = round(time.monotonic() - started, 2)
        write_json(folder / "eval_scorecard.json", card)
        (folder / "EVAL_REPORT.md").write_text(render_eval_report(card))
    return card
