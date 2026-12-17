"""Material provenance at the provider boundary of /api/v1/chat."""

import base64
import io
import json
import wave
from contextlib import asynccontextmanager
from hashlib import sha256
from uuid import UUID, uuid4

import av
import httpx
import pytest
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat

from app.config import settings
from app.models.schemas import AssetStatus, AssetType
from app.models.tables import Asset, SourceSnapshot, User
from app.providers import storage
from test.support.chat_http import bare_reply, post_chat, scripted_chat, tool
from test.support.db_helpers import _project, _user, bind_test_database, full_api_client

pytestmark = pytest.mark.chat_origin

SCREENS = {
    "old": "Checkout v1   |   Card only",
    "new": "Checkout v2   |   Pay with wallet",
    "plan": "Studio   |   $24 per month",
    "receipt": "Payment confirmed   |   View receipt",
    "person": "Studio interview",
}
SCRIPT = (
    "Meet Loop Store. Choose the Studio plan for {} dollars a month. Continue to checkout. "
    "Select Pay with wallet. Once your payment is confirmed, you can view your receipt. "
    "Loop Store. A simpler way to pay."
)
TAKES = {
    key: SCRIPT.format(price)
    for key, price in (("A", "twenty-four"), ("B", "forty-two"), ("C", "twenty-four"))
}


def screen(key):
    page = Image.new("RGB", (768, 384), "#e1eeff")
    draw = ImageDraw.Draw(page)
    draw.text((36, 150), SCREENS[key], font=ImageFont.load_default(size=36), fill="black")
    if key == "person":
        draw.ellipse((500, 60, 620, 180), fill="tan")
        draw.ellipse((410, 190, 710, 600), fill="teal")
    return page


def clip(key):
    buf = io.BytesIO()
    with av.open(buf, "w", format="mp4") as output:
        stream = output.add_stream("h264", rate=2)
        frame = key if isinstance(key, Image.Image) else screen(key)
        stream.width, stream.height = frame.size
        for _ in range(8):
            output.mux(stream.encode(av.VideoFrame.from_image(frame)))
        output.mux(stream.encode())
    return buf.getvalue()


def recording(index):
    # The fixture seeds worker results. Identical duration is deliberately uninformative.
    buf = io.BytesIO()
    with wave.open(buf, "wb") as audio:
        audio.setparams((1, 2, 8000, 0, "NONE", ""))
        audio.writeframes(bytes([index, 0]) * 8000 * 16)
    return buf.getvalue()


async def mixed_assets(database, owner, project, order):
    ids = {}
    async with database() as db:
        for index, key in enumerate(order):
            audio = key not in SCREENS
            name = "take.wav" if audio else "screen.mp4"
            uid = uuid4()
            ids[key] = str(uid)
            path = f"{owner}/projects/{project}/{uid}/{name}"
            await storage.save(
                path,
                recording(index) if audio else clip(key),
                content_type="audio/wav" if audio else "video/mp4",
            )
            text = TAKES.get(key)
            words = [
                {"word": " " + word, "start": i * 0.4, "end": i * 0.4 + 0.3}
                for i, word in enumerate((text or "").split())
            ]
            db.add(
                Asset(
                    id=uid,
                    user_id=owner,
                    project_id=project,
                    title=name,
                    type=AssetType.AUDIO if audio else AssetType.VIDEO,
                    file_url=path,
                    processing_status=AssetStatus.COMPLETED,
                    duration_seconds=16 if audio else 4,
                    transcript=text,
                    meta={"words": words, "language": "en"},
                )
            )
        await db.commit()
    return ids


def project_evidence(call):
    return next(
        json.loads(m["content"])
        for m in call["messages"]
        if m.get("name") == "project_evidence" and m["content"].startswith("{")
    )


def observation(call, call_id):
    return next(m["content"] for m in call["messages"] if m.get("tool_call_id") == call_id)


def check_takes(rows, ids):
    by_id = {row["asset_id"]: row for row in rows}
    for key, text in TAKES.items():
        assert by_id[ids[key]]["evidence"]["text"] == text
        assert by_id[ids[key]]["evidence"]["truncated"] is False
    assert by_id[ids["music"]]["evidence"]["status"] == "missing"
    assert all(by_id[ids[key]]["audio_available_to_model"] is False for key in (*TAKES, "music"))
    assert not by_id[ids["old"]]["evidence"].get("text")


def capture_provider(database, monkeypatch, actions):
    # Exercise the real streaming adapter and capture serialized HTTP bodies.
    from app.chat.intent import intent_router
    from app.providers.llm import minimax

    calls = []
    actions = iter(actions)

    def respond(request):
        calls.append(json.loads(request.content))
        call_id, name, args = next(actions)
        delta = {
            "content": "已经查看。" if name is None else "",
            "tool_calls": [
                {
                    "index": 0,
                    "id": call_id,
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args)},
                }
            ] if name else [],
        }
        chunk = {"choices": [{"delta": delta, "finish_reason": "tool_calls" if name else "stop"}]}
        return httpx.Response(200, text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n")

    @asynccontextmanager
    async def pool():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            yield client

    bind_test_database(monkeypatch, database)
    # These checks inspect native image parts on the original tool result.
    llm = minimax.MiniMaxClient(api_key="test", base_url="https://test.invalid", model="MiniMax-M4")
    monkeypatch.setattr(minimax, "_pooled_client", pool)
    monkeypatch.setattr(settings, "llm_trace_path", "")
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    return calls


@pytest.mark.parametrize(
    "order",
    [
        ["old", "new", "plan", "person", "receipt", "music", "A", "B", "C"],
        ["person", "C", "music", "B", "plan", "new", "A", "receipt", "old"],
    ],
)
@pytest.mark.parametrize("entry", ["project", "attachments", "mentions"])
async def test_nine_sources_reach_provider(database, monkeypatch, tmp_path, order, entry):
    monkeypatch.setattr(settings, "s3_endpoint_url", "local://" + str(tmp_path))
    owner = await _user(database)
    project = await _project(database, owner)
    ids = await mixed_assets(database, owner, project, order)
    calls = capture_provider(database, monkeypatch,
        [
            ("all", "prepare_video_materials", {"material_asset_ids": list(ids.values())}),
            ("repeat", "prepare_video_materials", {"material_asset_ids": [ids["old"], ids["new"]]}),
            ("done", None, {}),
        ]
    )

    async with database() as db:
        user = await db.get(User, owner)
    async with full_api_client(database, user) as client:
        attachments = [{"id": value, "type": "file", "name": key} for key, value in ids.items()]
        fields = {}
        if entry == "attachments":
            fields = {"first_message": True, "attachments": attachments}
        elif entry == "mentions":
            fields = {"mentions": [{"id": v, "type": "asset", "label": k} for k, v in ids.items()]}
        frames = await post_chat(client, project, "帮 Loop Store 制作宣传片", **fields)
        conversation = frames[-1][1]["conversation_id"]
        compact = await client.post(f"/api/v1/chat/conversations/{conversation}/compact")
        assert compact.status_code == 200
    assert len(calls) == 3
    first = calls[0]["messages"]
    opening = next(m["content"] for m in first if m.get("name") == "application_context")
    evidence = project_evidence(calls[0])
    if entry == "attachments":
        assert [a["asset_id"] for a in evidence["opening_attachments"]] == list(ids.values())
    elif entry == "mentions":
        assert {a["asset_id"] for a in evidence["mentioned_assets"]} == set(ids.values())
    assert "直接问画幅" not in str(first)
    assert "扣费确认由系统全局设置" not in str(first)
    ask = next(t["function"] for t in calls[0]["tools"] if t["function"]["name"] == "ask_user")
    assert "导演" in ask["description"]
    assert "forty-two" in str(first), opening
    assert "twenty-four" not in opening
    schema = next(
        t["function"]["parameters"]
        for t in calls[0]["tools"]
        if t["function"]["name"] == "prepare_video_materials"
    )
    assert "material_reads" in schema["properties"]
    for call in calls:
        check_takes(project_evidence(call)["assets"], ids)
    parts = observation(calls[1], "all")
    assert isinstance(parts, list), str(parts)[:500]
    resources = json.loads(parts[0]["text"])["resources"]
    check_takes(resources, ids)
    assert len([p for p in parts if p["type"] == "image_url"]) == 5
    for key in ("old", "new", "plan", "receipt"):
        sid = next(row["snapshot_id"] for row in resources if row["asset_id"] == ids[key])
        i = next(i for i, p in enumerate(parts[1:], 1) if sid in p.get("text", ""))
        url = parts[i - 1]["image_url"]["url"]
        sheet = Image.open(io.BytesIO(base64.b64decode(url.split(",")[1])))
        # Compare the actual first panel, including lettering, against both candidate pages.
        panel = sheet.crop((0, 44, 768, 428))

        def distance(candidate):
            return ImageStat.Stat(ImageChops.difference(panel, screen(candidate))).rms[0]

        assert distance(key) < min(distance(other) for other in SCREENS if other != key) / 2
    assert isinstance(observation(calls[2], "repeat"), str)
    check_takes(json.loads(observation(calls[2], "all"))["resources"], ids)

    b_snapshot = next(r["snapshot_id"] for r in resources if r["asset_id"] == ids["B"])
    async with database() as db:
        live = await db.get(Asset, UUID(ids["B"]))
        live.transcript = "Corrected source"
        await db.commit()
    follow, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "再核对刚才的版本。",
        [
            tool(
                "prepare_video_materials",
                {
                    "material_reads": [
                        {"snapshot_id": b_snapshot},
                        {"snapshot_id": b_snapshot, "layer": "words"},
                    ]
                },
                call_id="frozen",
            ),
            bare_reply("已核对。"),
        ],
        conversation_id=conversation,
    )
    current = project_evidence(follow.calls[0])
    assert current["compacted_conversation_summary"]
    updated = next(a for a in current["assets"] if a["asset_id"] == ids["B"])
    assert updated["evidence"]["text"] == "Corrected source"
    history = next(
        m["content"]
        for m in follow.calls[0]["messages"]
        if m.get("name") == "prepare_video_materials"
    )
    check_takes(json.loads(history.split("\n", 1)[1])["resources"], ids)
    frozen = json.loads(observation(follow.calls[1], "frozen"))["material_reads"]
    assert frozen[0]["snapshot_id"] == b_snapshot and frozen[0]["evidence"]["text"] == TAKES["B"]
    assert "forty-two" in [word["text"].strip() for word in frozen[1]["asr"]["words"]]
    assert frozen[1]["asr"]["clock"] == "source_seconds"
    assert frozen[1]["asr"]["snapshot_id"] == b_snapshot
    assert frozen[1]["asr"]["provenance"] == "unspecified"
    assert frozen[1]["asr"]["words"][2]["start_s"] == 0.8


async def test_text_windows_roles_versions_and_permissions(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner, stranger = await _user(database), await _user(database)
    project, other = await _project(database, owner), await _project(database, owner)
    doc, ref, library, denied, foreign, failed, pending, axis = [uuid4() for _ in range(8)]
    original = "叙述 " * 61000 + "source ending"
    digest = sha256(original.encode()).hexdigest()
    async with database() as db:

        def add(
            uid,
            *,
            kind=AssetType.TRANSCRIPT,
            pid=project,
            user=owner,
            status=AssetStatus.COMPLETED,
            **fields,
        ):
            db.add(
                Asset(
                    id=uid,
                    user_id=user,
                    project_id=pid,
                    processing_status=status,
                    type=kind,
                    title="source",
                    **fields,
                )
            )

        add(doc, extracted_text=original, edited_transcript="Edited version")
        add(ref, kind=AssetType.VIDEO, meta={"reference_role": "showcase_reference"})
        add(library, pid=None, kind=AssetType.AUDIO, transcript="Library recording")
        add(denied, pid=other, transcript="Other project secret")
        add(foreign, user=stranger, pid=None, transcript="Foreign secret")
        add(failed, status=AssetStatus.FAILED, transcript="Failed stale transcript")
        add(pending, status=AssetStatus.PENDING, transcript="Pending stale transcript")
        add(axis, kind=AssetType.AUDIO, meta={"words": [{"word": "Words"}, {"word": " only"}]})
        denied_snapshot = uuid4()
        db.add(
            SourceSnapshot(
                id=denied_snapshot,
                owner_id=owner,
                origin_project_id=other,
                kind="audio",
                digest="c" * 64,
                storage_key="private.wav",
                meta={"transcript": "Private text"},
            )
        )
        await db.commit()

    def read(call_id, *reads):
        return tool("prepare_video_materials", {"material_reads": list(reads)}, call_id=call_id)

    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "核对这些资料，先不要剪。",
        [
            read(
                "compare",
                {"asset_id": str(doc), "layer": "extracted_text", "text_sha256": digest, "offset": len(original) - 13},
                {"asset_id": str(doc), "layer": "edited"},
                {"asset_id": str(library)},
            ),
            read("changed", {"asset_id": str(doc), "text_sha256": "a" * 64, "offset": 3}),
            read("denied", {"asset_id": str(denied)}),
            read("foreign", {"asset_id": str(foreign)}),
            read("private", {"snapshot_id": str(denied_snapshot)}),
            bare_reply("已核对。"),
        ],
        attachments=[{"id": str(ref), "type": "video", "name": "source"}],
        mentions=[
            {"id": str(library), "type": "asset", "label": "source"},
            {"id": str(denied), "type": "asset", "label": "source"},
        ],
    )
    first = project_evidence(llm.calls[0])
    assets = {row["asset_id"]: row for row in first["assets"]}
    assert first["material_scope"]["current_validity"] == "unknown"
    assert first["material_scope"]["authority"] == "unknown"
    assert first["opening_attachments"][0]["reference_role"] == "showcase_reference"
    assert first["mentioned_assets"][0]["asset_id"] == str(library)
    assert first["mentioned_assets"][1] == {
        "asset_id": str(denied),
        "status": "unavailable_in_project",
    }
    assert assets[str(library)]["scope"] == "library"
    assert assets[str(doc)]["scope"] == "project"
    assert assets[str(doc)]["has_edited_text"]
    assert assets[str(axis)]["evidence"]["layer"] == "words"
    assert assets[str(axis)]["evidence"]["text"] == "Words only"
    assert assets[str(ref)]["evidence"]["status"] == "missing"
    assert assets[str(failed)]["evidence"]["status"] == "failed"
    assert assets[str(pending)]["evidence"]["status"] == "pending"
    excerpt = assets[str(doc)]["evidence"]
    assert excerpt["layer"] == "extracted_text"
    assert excerpt["truncated"] and excerpt["next_offset"] == len(excerpt["text"])
    assert excerpt["text_sha256"] == digest and excerpt["total_chars"] == len(original)
    assert "source ending" not in str(first)
    reads = json.loads(observation(llm.calls[1], "compare"))["material_reads"]
    assert [item["evidence"]["text"] for item in reads] == [
        "source ending",
        "Edited version",
        "Library recording",
    ]
    assert reads[1]["evidence"]["layer"] == "edited"
    for call_id in ("changed", "denied", "foreign", "private"):
        assert "rejected" in observation(llm.calls[-1], call_id)
    for call in llm.calls:
        wire = str(call["messages"])
        for excluded in (
            "Other project secret",
            "Foreign secret",
            "Private text",
            "stale transcript",
        ):
            assert excluded not in wire


async def test_catalog_paging_and_pdf_page_bytes(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    owner = await _user(database)
    project = await _project(database, owner)
    page_key = f"{owner}/projects/{project}/slides-private/page-1.png"
    buf = io.BytesIO()
    screen("plan").save(buf, format="PNG")
    await storage.save(page_key, buf.getvalue(), content_type="image/png")
    pdf = uuid4()
    async with database() as db:
        for n in range(25):
            db.add(
                Asset(
                    user_id=owner,
                    project_id=project,
                    title="Brief",
                    type=AssetType.TRANSCRIPT,
                    extracted_text=f"part {n} " * 500,
                    processing_status=AssetStatus.COMPLETED,
                )
            )
        db.add(
            Asset(
                id=pdf,
                user_id=owner,
                project_id=project,
                type=AssetType.SLIDES,
                title="Deck",
                processing_status=AssetStatus.COMPLETED,
                slide_pages=[page_key],
            )
        )
        await db.commit()
    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "核对最后的幻灯片。",
        [
            tool("prepare_video_materials", {"asset_offset": 24}, call_id="catalog"),
            tool("prepare_video_materials", {"material_asset_ids": [str(pdf)]}, call_id="doc"),
            tool(
                "prepare_video_materials",
                {"material_reads": [{"asset_id": str(pdf), "layer": "page"}]},
                call_id="pdf",
            ),
            bare_reply("已核对。"),
        ],
        attachments=[{"id": str(pdf), "type": "file", "name": "Deck"}],
    )
    first = project_evidence(llm.calls[0])
    assert first["asset_catalog"]["partial"]
    assert sum(len(a["evidence"].get("text", "")) for a in first["assets"]) <= 6000
    assert next(a for a in first["assets"] if a["asset_id"] == str(pdf))["page_count"] == 1
    assert len(json.loads(observation(llm.calls[1], "catalog"))["assets"]) == 2
    doc = json.loads(observation(llm.calls[2], "doc"))["reference_documents"][0]
    assert doc["page_count"] == 1 and not doc["text"]
    parts = observation(llm.calls[3], "pdf")
    assert parts[1]["type"] == "image_url" and str(pdf) in parts[2]["text"]
    assert page_key not in str(llm.calls[3]["messages"])


async def test_web_snapshots_and_matching_speech_remain_independent(database, monkeypatch):
    owner = await _user(database)
    project = await _project(database, owner)
    web, voice, old, new = [uuid4() for _ in range(4)]
    url = "https://store.example.test/"
    async with database() as db:
        db.add_all(
            [
                Asset(
                    id=web,
                    project_id=project,
                    user_id=owner,
                    title="Page",
                    type=AssetType.WEB_PAGE,
                    meta={"capture_url": url},
                    extracted_text="New terms",
                    processing_status=AssetStatus.COMPLETED,
                ),
                Asset(
                    id=voice,
                    project_id=project,
                    user_id=owner,
                    title="Take",
                    type=AssetType.AUDIO,
                    transcript="New terms",
                    processing_status=AssetStatus.COMPLETED,
                ),
            ]
        )
        await db.flush()
        for index, (sid, text) in enumerate(((old, "Old terms"), (new, "New terms"))):
            db.add(
                SourceSnapshot(
                    id=sid,
                    owner_id=owner,
                    origin_project_id=project,
                    asset_id=web,
                    kind="web",
                    digest=str(index) * 64,
                    storage_key=f"manifest-{index}.json",
                    meta={"canonical_url": url, "lines": [{"line_id": "L1", "text": text}]},
                )
            )
        await db.commit()
    llm, _ = await scripted_chat(
        database,
        monkeypatch,
        owner,
        project,
        "对照两版条款。",
        [
            tool(
                "prepare_video_materials",
                {"material_reads": [{"snapshot_id": str(s)} for s in (old, new)]},
                call_id="versions",
            ),
            bare_reply("已查看两版。"),
        ],
    )
    first = project_evidence(llm.calls[0])
    by_id = {row["asset_id"]: row for row in first["assets"]}
    assert by_id[str(voice)]["evidence"]["text"] == "New terms"
    assert by_id[str(web)]["text_snapshot_id"] == str(new)
    pages = {s["snapshot_id"]: s["citable_lines"][0]["text"] for s in first["available_sources"]}
    assert pages == {str(old): "Old terms", str(new): "New terms"}
    pair = json.loads(observation(llm.calls[1], "versions"))["material_reads"]
    assert all(s["evidence"]["text"] == pages[s["snapshot_id"]] for s in pair)


async def test_frame_recall_and_reinspection(database, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    uid = await _user(database)
    pid = await _project(database, uid)
    videos = {}
    async with database() as db:
        for name in ("plan", "person"):
            data = clip(name)
            key = f"{uid}/projects/{pid}/{name}.mp4"
            await storage.save(key, data, content_type="video/mp4")
            sid = uuid4()
            videos[name] = str(sid)
            db.add(
                SourceSnapshot(
                    id=sid,
                    owner_id=uid,
                    origin_project_id=pid,
                    kind="video",
                    digest=sha256(data).hexdigest(),
                    duration_ticks=360000,
                    storage_key=key,
                    meta={"title": name},
                )
            )
        await db.commit()

    def inspect(name, cid, **extra):
        return tool(
            "inspect_source_frames",
            {"source_id": videos[name], "timestamps_seconds": [0.5, 1.5], **extra},
            "The plan shows the price." if cid == "person" else "",
            call_id=cid,
        )

    llm, events = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        "Check these clips.",
        [
            inspect("plan", "plan"),
            inspect("person", "person"),
            inspect("plan", "repeat"),
            inspect("plan", "detail", recheck_reason="Verify small print."),
            bare_reply("Checked."),
        ],
    )
    held = observation(llm.calls[2], "plan")
    assert isinstance(held, list) and len([b for b in held if b["type"] == "image_url"]) == 1
    assert videos["plan"] in held[0]["text"] and "The plan shows the price." in str(llm.calls[2])
    assert videos["plan"] in observation(llm.calls[3], "repeat")
    assert len([b for b in observation(llm.calls[4], "detail") if b["type"] == "image_url"]) == 2
    cid = events[-1][1]["conversation_id"]
    async with database() as db:
        async with full_api_client(database, await db.get(User, uid)) as client:
            assert (
                await client.post(f"/api/v1/chat/conversations/{cid}/compact")
            ).status_code == 200
    replay, _ = await scripted_chat(
        database, monkeypatch, uid, pid, "Compare them.", [bare_reply("OK")]
    )
    notes = project_evidence(replay.calls[0])["creative_review"]["prior_director_notes"]
    assert {
        "note": "The plan shows the price.",
        "source_turn_id": events[-1][1]["turn_id"],
    } in notes
    sources = [
        m["content"]
        for m in replay.calls[0]["messages"]
        if m.get("name") == "inspect_source_frames" and isinstance(m["content"], list)
    ]
    assert len(sources) == 2
    assert all(any(sid in parts[0]["text"] for parts in sources) for sid in videos.values())


async def test_skip_delegates_without_new_upload(database, monkeypatch, tmp_path):
    from app.chat.creative_review import from_message
    from app.models.tables import Message
    from scripts.eval_chat_e2e import parse_sse_frames

    monkeypatch.setattr(settings, "s3_endpoint_url", "local://" + str(tmp_path))
    uid = await _user(database)
    pid = await _project(database, uid)
    aid = (await mixed_assets(database, uid, pid, ["plan"]))["plan"]
    sid = uuid4()
    async with database() as db:
        asset = await db.get(Asset, UUID(aid))
        db.add(
            SourceSnapshot(
                id=sid,
                asset_id=asset.id,
                owner_id=uid,
                origin_project_id=pid,
                kind="video",
                digest=sha256(await storage.read(asset.file_url)).hexdigest(),
                duration_ticks=360000,
                storage_key=asset.file_url,
                meta={"title": "plan.mp4"},
            )
        )
        await db.commit()
    sample = {"source_id": str(sid), "timestamps_seconds": [1.5]}
    prompt = "做一支宣传片。"
    ask = tool(
        "ask_user",
        {
            "question": "如何结尾？",
            "options": [
                {"id": "a", "label": "留白", "description": "只写脚本"},
                {"id": "b", "label": "定格", "description": "定格落版"},
            ],
            "recommended_id": "a",
            "default_path": "留白",
        },
        "我建议让最后一幅画面多停留一拍。",
    )
    llm, events = await scripted_chat(
        database,
        monkeypatch,
        uid,
        pid,
        prompt,
        [
            tool("prepare_video_materials", {"material_asset_ids": [aid]}),
            tool("inspect_source_frames", sample),
            ask,
            tool("inspect_source_frames", sample, call_id="repeat-after-skip"),
            ask,
            bare_reply("准备把结尾留给画面。"),
        ],
        attachments=[{"id": aid, "type": "video", "name": "plan.mp4"}],
    )
    qid = events[-1][1]["turn"]["active_dock"]["id"]
    async with database() as db:
        async with full_api_client(database, await db.get(User, uid)) as client:
            reply = await client.post(
                f"/api/v1/chat/messages/{qid}/answer",
                headers={"Accept": "text/event-stream"},
                json={"kind": "bail"},
            )
        result = parse_sse_frames(reply.text)
        assert result[-1][0] == "turn.settled", reply.text[-500:]
        turn = result[-1][1]["turn"]
        assert not turn["user"]["assets"]
        review = from_message(await db.get(Message, UUID(turn["turn_id"])))
        assert not review.can_make and review.basis.limit != "script"
    resumed = llm.calls[3]
    assert "Already sampled" in observation(llm.calls[4], "repeat-after-skip")
    repaired = llm.calls[5]["messages"]
    assert any(m["role"] == "tool" and "delegated this choice" in m["content"] for m in repaired)
    assert not any(m.get("name") == "tool_feedback" for m in repaired)
    evidence = project_evidence(resumed)
    assert (
        "opening_attachments" not in evidence
        and evidence["inherited_attachments"][0]["asset_id"] == aid
    )
    users = [m["content"] for m in resumed["messages"] if m["role"] == "user"]
    (delegated,) = [line for line in users if "[Skipped, delegated" in line]
    assert prompt in str(users) and "留白" not in delegated
    assert sum("attached:" in line for line in users) == 1
    assert any(m.get("name") == "prepare_video_materials" for m in resumed["messages"])
    assert turn["final_reply"]["text"] == "准备把结尾留给画面。"


@pytest.mark.parametrize("size", [(160, 80), (1280, 192), (192, 1280)])
async def test_clean_provider_frame(database, monkeypatch, tmp_path, size):
    monkeypatch.setattr(settings, "s3_endpoint_url", "local://" + str(tmp_path))
    uid = await _user(database)
    pid = await _project(database, uid)
    image = Image.new("RGB", size, "white")
    w, h = size
    draw = ImageDraw.Draw(image)
    for x in (0, w - 14):
        for y in (0, h - 14):
            draw.rectangle((x, y, x + 13, y + 13), fill="navy")
    draw.text((14, 8), "BRAND", fill="black")
    draw.text((16, h - 16), "User subtitle", fill="black")
    data = clip(image)
    key = f"{uid}/projects/{pid}/edges.mp4"
    await storage.save(key, data, content_type="video/mp4")
    sid = uuid4()
    async with database() as db:
        db.add(
            SourceSnapshot(
                id=sid,
                owner_id=uid,
                origin_project_id=pid,
                kind="video",
                digest=sha256(data).hexdigest(),
                duration_ticks=360000,
                storage_key=key,
                meta={},
            )
        )
        await db.commit()
    calls = capture_provider(
        database,
        monkeypatch,
        [
            ("edge", "inspect_source_frames", {"source_id": str(sid), "timestamps_seconds": [0]}),
            ("ok", None, {}),
        ],
    )
    async with database() as db:
        async with full_api_client(database, await db.get(User, uid)) as client:
            await post_chat(client, pid, "Check edges.")
    parts = observation(calls[1], "edge")
    assert str(sid) in parts[2]["text"] and "0.000s" in parts[2]["text"]
    actual = base64.b64decode(parts[1]["image_url"]["url"].split(",")[1])
    with av.open(io.BytesIO(data)) as container:
        clean = next(container.decode(video=0)).to_image().convert("RGB")
    clean.thumbnail((960, 960), Image.Resampling.LANCZOS)
    labelled = clean.copy()
    ImageDraw.Draw(labelled).rectangle((8, 8, 176, 34), fill="black")

    def jpeg(frame):
        buf = io.BytesIO()
        frame.save(buf, format="JPEG", quality=82)
        return buf.getvalue()

    assert actual != jpeg(labelled)
    assert actual == jpeg(clean)


async def test_native_web_resources_and_tight_cutout(database, monkeypatch, tmp_path):
    from unittest.mock import AsyncMock

    from app.editing.advanced_ops import build_insert_visual_ops
    from app.models.schemas import PrepareVideoMaterialsArgs
    from app.pipeline import web_capture
    from app.tools.research.capture import CaptureOutcome, NativeMediaAsset, ShotCapture, extract_research
    from app.tools.video import design, preparation
    from test.support.composition_fixtures import base_content

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    bind_test_database(monkeypatch, database)
    owner = await _user(database)
    project = await _project(database, owner)
    url = "https://store.example.test/"
    asset = Asset(id=uuid4(), user_id=owner, project_id=project, type=AssetType.WEB_PAGE,
                  processing_status=AssetStatus.COMPLETED, title="Store", meta={"capture_url": url})

    def png(image):
        buf = io.BytesIO()
        image.save(buf, "PNG")
        return buf.getvalue()

    fold = png(screen("plan"))
    badge = png(Image.new("RGBA", (120, 40), (80, 0, 0, 120)))
    movie = clip("new")
    outcome = CaptureOutcome(
        research=extract_research("<title>Store</title>", url), final_url=url, screenshot=fold, text="Store",
        shots=[ShotCapture(y=0, heading="Store", png=fold),
               ShotCapture(y=0, heading="Logo", png=badge, view_id="logo", artifact_role="cutout",
                           transparent=True, output_id="logo")],
        native_media=[NativeMediaAsset("app", "badge", "App Store", badge, 120, 40, True, url + "app.svg"),
                      NativeMediaAsset("extra", "icon", "Extra", fold, 768, 384, False, url + "extra.png")],
        recordings={"demo": movie},
    )
    monkeypatch.setattr(web_capture, "capture_page", AsyncMock(return_value=outcome))
    monkeypatch.setattr(settings, "web_capture_max_bytes", len(fold) + len(movie) + 2 * len(badge))
    asset.meta = (await web_capture.web_capture_processor(asset, None)).meta
    assert len(asset.meta["native_media"]) == 1
    async with database() as db:
        db.add(asset)
        await db.commit()

    video_bytes = AsyncMock(wraps=preparation._snapshot_video_bytes)
    monkeypatch.setattr(preparation, "_snapshot_video_bytes", video_bytes)
    result, images = await design.prepare_video_materials(
        owner_id=owner, project_id=project, args=PrepareVideoMaterialsArgs(material_asset_ids=[asset.id]),
    )
    assert video_bytes.await_args.kwargs["allow_transcription"] is False
    assert len(images) == result["media_files"] == 1
    web, view, cutout, video, native = result["resources"]
    assert video["kind"] == "video" and video["clip_source"]["source_range"]["end"] > 0
    assert native["origin"] == "web_native_media" and native["role"] == "badge"
    assert native["title"] == "App Store" and native["has_alpha"] is True
    assert native["web_snapshot_id"] == video["web_snapshot_id"] == web["snapshot_id"]
    assert len({r["snapshot_id"] for r in result["resources"]}) == 5
    assert cutout["transparent"] and cutout["coordinate_space"] == "cutout_pixels"
    assert view["consumption"] == "image_resource"
    for row in (cutout, native):
        assert row["consumption"] == "image_resource" and (row["width"], row["height"]) == (120, 40)
        assert await storage.read(row["fixed_resource"]["path"]) == badge
    async with database() as db:
        for row in (native, cutout, video):
            snapshot = await db.get(SourceSnapshot, UUID(row["snapshot_id"]))
            assert snapshot.origin_project_id == project and snapshot.owner_id == owner
            assert snapshot.digest == row["digest"] and snapshot.kind == row["kind"]
            ops, _ = build_insert_visual_ops(
                base_content(), source_id=snapshot.id, source_kind=snapshot.kind,
                source_digest=snapshot.digest, source_meta=snapshot.meta,
                source_duration_ticks=snapshot.duration_ticks, identity=snapshot.id.hex,
                start_seconds=0, end_seconds=1, layout_preset="fullscreen",
                **({"source_start_seconds": 0, "source_end_seconds": 1} if row is video else {}),
            )
            assert ops[-1].clip.source.snapshot_id == snapshot.id
            assert ops[-1].clip.object.crop is None

    llm, _ = await scripted_chat(
        database, monkeypatch, owner, project, "查看商店徽章。",
        [tool("prepare_video_materials", {"material_reads": [{"snapshot_id": native["snapshot_id"]}]},
              call_id="badge"), bare_reply("已查看。")],
    )
    parts = observation(llm.calls[1], "badge")
    assert len([part for part in parts if part["type"] == "image_url"]) == 1
    assert native["snapshot_id"] in parts[0]["text"]
