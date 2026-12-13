"""The four advertised read-only tools must work without writes to product data."""

import json

from sqlalchemy import func, select, text

from app.models.tables import CreditTransaction, Output, Project, User, Wallet
from app.platform.api_keys import _dispatch_mcp_tool
from app.platform.configs import get_config


async def test_mcp_queries_in_read_only_transaction(database):
    async with database() as db:
        user = User(email="queries@example.test")
        db.add(user)
        await db.flush()
        project = Project(user_id=user.id, title="Checkout")
        db.add(project)
        await db.flush()
        db.add(Output(project_id=project.id, type="material_understanding"))
        await db.commit()

        async def call(name, **fields):
            result = await _dispatch_mcp_tool(db, user, "rookie_" + name, fields)
            assert not result.get("isError")
            return json.loads(result["content"][0]["text"])

        await db.execute(text("SET TRANSACTION READ ONLY"))
        grant = await get_config(db, "wallet.signup_grant")
        assert await call("get_wallet") == {"balance": grant, "held": 0, "available": grant}
        assert await db.get(Wallet, user.id) is None
        assert await db.scalar(select(func.count(CreditTransaction.id))) == 0
        pid = str(project.id)
        assert (await call("list_projects"))["projects"][0]["project_id"] == pid
        assert (await call("list_assets", project_id=pid))["assets"] == []
        outputs = (await call("list_outputs", project_id=pid))["outputs"]
        assert len(outputs) == 1 and outputs[0]["video_url"] is None
        await db.commit()

        db.add(Wallet(user_id=user.id, balance=9))
        db.add(
            CreditTransaction(
                user_id=user.id,
                kind="hold",
                amount=-2,
                balance_after=9,
                idempotency_key="test-hold",
            )
        )
        await db.commit()
        await db.execute(text("SET TRANSACTION READ ONLY"))
        assert await call("get_wallet") == {"balance": 9, "held": 2, "available": 7}


async def test_mcp_delegate_reports_ledger_even_if_generated_text_claims_free(
    database, monkeypatch
):
    from types import SimpleNamespace
    from uuid import uuid4

    from app.chat import routes, service
    from app.platform.billing import charge_chat_tokens, chat_turn_credits

    async with database() as db:
        user = User(email="delegate@example.test")
        db.add(user)
        await db.flush()
        project = Project(user_id=user.id, title="Loop Checkout")
        db.add_all([project, Wallet(user_id=user.id, balance=100)])
        await db.commit()
        opening = SimpleNamespace(id=uuid4(), conversation_id=uuid4())
        expected = None

        async def run_chat_turn(session, owner, request):
            nonlocal expected
            assert request.project_id == project.id
            expected = await charge_chat_tokens(
                session,
                user_id=owner,
                turn_id=opening.id,
                cost_usd=0.055084,
            )
            assert expected > 0
            for turn_id, phase in [(uuid4(), "turn"), (opening.id, "resume")]:
                await charge_chat_tokens(
                    session,
                    user_id=owner,
                    turn_id=turn_id,
                    cost_usd=0.01,
                    billing_phase=phase,
                )
            await session.commit()
            return opening

        async def envelope(session, conversation_id, turn_id):
            assert (conversation_id, turn_id) == (opening.conversation_id, opening.id)
            return {"turn_id": str(turn_id), "turn": {"reply": "No credits spent."}}

        monkeypatch.setattr(service, "chat", run_chat_turn)
        monkeypatch.setattr(routes, "_turn_envelope", envelope)
        result = await _dispatch_mcp_tool(
            db,
            user,
            "rookie_send_instruction",
            {"project_id": str(project.id), "message": "Show the update."},
        )
        payload = json.loads(result["content"][0]["text"])
        assert payload["billing"] == {
            "scope": "initial_chat_turn",
            "chat_credits_charged": expected,
        }
        assert payload["turn"]["reply"] == "No credits spent."
        assert payload["turn_id"] == str(opening.id)
        assert await chat_turn_credits(db, user_id=uuid4(), turn_id=opening.id) == 0
        assert await chat_turn_credits(db, user_id=user.id, turn_id=uuid4()) == 0
