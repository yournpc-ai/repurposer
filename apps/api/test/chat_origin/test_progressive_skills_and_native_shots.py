"""Chat creation, package discovery and templating native shots."""
import json
from uuid import uuid4

from test.support.chat_http import bare_reply
import pytest
from sqlalchemy import select

from app.chat.intent import intent_router
from app.models.tables import CompositionVersion, SourceSnapshot, User
from app.providers.llm.base import ToolCall, ToolGeneration
from app.skills import SKILL_REGISTRY
from app.skills.external import build_skill_draft
from app.skills.store import import_external_skill
from scripts.eval_chat_e2e import parse_sse_frames
from test.support.db_helpers import ScriptedToolClient, _project, _user, bind_test_database, full_api_client

pytestmark = [pytest.mark.chat_origin, pytest.mark.asyncio]


def call(name, args, text=""):
    return ToolGeneration(content=text, tool_calls=[ToolCall(id=str(uuid4()), name=name, arguments=args)])


async def post(client, project, message, **fields):
    response = await client.post("/api/v1/chat", json={"project_id": str(project), "message": message, **fields},
                                 headers={"Accept": "text/event-stream"})
    assert response.status_code == 200
    frames = parse_sse_frames(response.text)
    assert not [payload for kind, payload in frames if kind == "error"]
    return frames


def wire(client, index):
    return json.dumps(client.calls[index]["messages"], ensure_ascii=False)


def methods(client, index):
    return {tool["function"]["name"] for tool in client.calls[index]["tools"]}


async def test_launch_from_free_text_through_saved_template(database, monkeypatch):
    bind_test_database(monkeypatch, database)
    uid = await _user(database)
    pid = await _project(database, uid)
    screens = [uuid4(), uuid4()]
    async with database() as db:
        owner = await db.get(User, uid)
        for i, sid in enumerate(screens):
            db.add(SourceSnapshot(id=sid, owner_id=uid, origin_project_id=pid, kind="image",
                                  storage_key=f"screens/{i}.png", digest=str(i + 1) * 64))
        await db.commit()

    items = []
    start = 0
    for i in range(30):
        end = start + (0.35 if i % 2 else 1.25)
        items.append({"text": f"Beat {i}", "start_seconds": start, "end_seconds": end})
        start = end
    words = "跳过审稿，按鼓点给产品直接做一条无旁白发布片。"
    llm = ScriptedToolClient([
        call("load_skill", {"skill_id": "minimalist-product-ad"}),
        call("record_creative_decision", {"kind": "skip_review", "quote": words}),
        call("insert_text", {"items": items}),
        bare_reply("初稿已保存。"),
    ], streaming=True)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with full_api_client(database, owner) as client:
        await post(client, pid, words)
        assert "available_skills" in wire(llm, 0) and "minimalist-product-ad" in wire(llm, 0)
        assert "creative_catalog" not in wire(llm, 0)
        pack = SKILL_REGISTRY["minimalist-product-ad"]
        assert all(pack.body not in str(m["content"]) for m in llm.calls[0]["messages"])
        loaded = json.loads(next(m["content"] for m in llm.calls[1]["messages"]
                                 if m["role"] == "tool" and m["name"] == "load_skill"))
        assert loaded["source"] == "builtin" and loaded["skill_id"] == pack.name
        assert loaded["version"] == pack.metadata["version"] and loaded["instructions"] == pack.body
        assert "load_skill" in methods(llm, 0) and "read_skill_reference" not in methods(llm, 0)
        async with database() as db:
            version = await db.scalar(select(CompositionVersion).order_by(CompositionVersion.version.desc()))
            assert version.skill_provenance["skill_reference"]["skill_id"] == "minimalist-product-ad"
            assert len(version.scenes) == 30
            tracks = [t for t in version.timeline["tracks"] if t["role"] == "title"]
            clips = [c for t in tracks for c in t["clips"]]
            assert [c["object"]["text"] for c in clips] == [item["text"] for item in items]
            assert clips[1]["range"]["end"] - clips[1]["range"]["start"] == round(0.35 * version.settings["timebase"])
        response = await client.post("/api/v1/skills/templatize", json={"composition_version_id": str(version.id), "save": True})
        assert response.status_code == 200, response.text
        template_id = response.json()["skill_version_id"]
        preview = await client.get(f"/api/v1/skills/{template_id}/slot-preview")
        assert preview.status_code == 200
        assert len(preview.json()["slots"]) == len(items)


async def test_external_package_reads_require_binding_at_opening(database, monkeypatch):
    bind_test_database(monkeypatch, database)
    uid, foreign = await _user(database), await _user(database)
    pid = await _project(database, uid)
    async with database() as db:
        owner = await db.get(User, uid)
        for who, slug in [(uid, "my-method"), (foreign, "foreign-method")]:
            draft = build_skill_draft({
                "SKILL.md": f"---\nname: {slug}\ndescription: Screen direction\n---\nDirector notes for {slug}.".encode(),
                "references/cuts.md": b"Align the cut with the pickup.",
            }, declared_capabilities=[])
            version, _ = await import_external_skill(db, owner_id=who, draft=draft)
            if who == foreign:
                foreign_id = str(version.skill_id)
            else:
                bound = {"kind": "external", "skill_version_id": str(version.id)}
        await db.commit()
    llm = ScriptedToolClient([
        call("load_skill", {"skill_id": foreign_id}), call("load_skill", {"skill_id": "my-method"}),
        bare_reply("Direction is ready."),
        call("read_skill_reference", {"path": "references/cuts.md"}), bare_reply("Read."),
    ], streaming=True)
    monkeypatch.setattr(intent_router, "client", llm)
    monkeypatch.setattr("app.providers.llm.get_llm_client", lambda: llm)
    async with full_api_client(database, owner) as client:
        await post(client, pid, "Plan the screen cuts.")
        await post(client, pid, "Read the selected method.", skill=bound)
    assert "my-method" in wire(llm, 0) and "foreign-method" not in wire(llm, 0)
    assert "unavailable" in wire(llm, 1) and "read_skill_reference" not in methods(llm, 1)
    assert "Director notes for my-method" in wire(llm, 2)
    assert methods(llm, 2) == methods(llm, 0)
    assert {"read_skill_reference", "read_skill_demo", "list_skill_shots", "get_skill_preview"} <= methods(llm, 3)
    assert "Align the cut with the pickup" in wire(llm, 4)
