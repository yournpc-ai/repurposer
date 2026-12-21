"""Plan A reverse WebSocket tunnel for Rookie Desktop local API key forwarding.

The server builds normal vendor LLM requests (prompts, tools, caching) without any API key,
forwards them over this authenticated WebSocket to the user's Rookie Desktop app, and receives
streamed response bytes. User API keys stay exclusively in the desktop OS Keychain and never
touch the server, logs, or database.
"""

from __future__ import annotations

import asyncio
import base64
import json
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import httpx
import structlog
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from app.models.database import AsyncSessionLocal
from app.models.tables import User
from app.platform.auth import session_claims
from app.providers.llm.base import LLMError

logger = structlog.get_logger()

desktop_relay_router = APIRouter()

_AUTH_TIMEOUT_SECONDS = 10.0
_HEAD_TIMEOUT_SECONDS = 120.0
_CHUNK_TIMEOUT_SECONDS = 180.0
_HEARTBEAT_SECONDS = 25.0
_STRIP_HEADERS = {"authorization", "x-api-key", "host", "content-length", "connection", "transfer-encoding"}


@dataclass
class _PendingCall:
    head_future: asyncio.Future[tuple[int, dict[str, str]]]
    chunks: asyncio.Queue[bytes | Exception | None] = field(default_factory=asyncio.Queue)
    done: bool = False


@dataclass
class _PendingCliCall:
    events: asyncio.Queue[tuple[str, Any]] = field(default_factory=asyncio.Queue)
    done: bool = False


class _DesktopConnection:
    def __init__(self, user_id: UUID, websocket: WebSocket) -> None:
        self.user_id = user_id
        self.connection_id = uuid.uuid4().hex
        self.websocket = websocket
        self.pending: dict[str, _PendingCall] = {}
        self.pending_cli: dict[str, _PendingCliCall] = {}
        self._send_lock = asyncio.Lock()
        self.closed = False

    async def send_json(self, payload: dict[str, Any]) -> None:
        if self.closed:
            raise LLMError("Rookie Desktop disconnected", user_key="provider_unavailable")
        async with self._send_lock:
            await self.websocket.send_text(json.dumps(payload))

    def fail_all(self, message: str) -> None:
        self.closed = True
        err = LLMError(message, user_key="provider_unavailable")
        for call in list(self.pending.values()):
            if not call.head_future.done():
                call.head_future.set_exception(err)
            if not call.done:
                call.done = True
                call.chunks.put_nowait(err)
        self.pending.clear()
        for cli_call in list(self.pending_cli.values()):
            if not cli_call.done:
                cli_call.done = True
                cli_call.events.put_nowait(("error", err))
        self.pending_cli.clear()

    def handle_message(self, msg: dict[str, Any]) -> None:
        msg_type = msg.get("type")
        req_id = msg.get("requestId")
        if not isinstance(req_id, str):
            return
        if msg_type in {"cli_delta", "cli_end", "cli_error"}:
            cli_call = self.pending_cli.get(req_id)
            if cli_call is None:
                return
            if msg_type == "cli_delta":
                text = msg.get("text")
                if isinstance(text, str) and text and not cli_call.done:
                    cli_call.events.put_nowait(("delta", text))
            elif msg_type == "cli_end":
                if not cli_call.done:
                    cli_call.done = True
                    cli_call.events.put_nowait(
                        (
                            "end",
                            {
                                "text": str(msg.get("text") or ""),
                                "structured": msg.get("structured"),
                                "usage": msg.get("usage") if isinstance(msg.get("usage"), dict) else None,
                            },
                        )
                    )
                self.pending_cli.pop(req_id, None)
            elif msg_type == "cli_error":
                detail = str(msg.get("error") or "Local CLI run failed")
                if not cli_call.done:
                    cli_call.done = True
                    cli_call.events.put_nowait(("error", LLMError(detail, user_key="provider_unavailable")))
                self.pending_cli.pop(req_id, None)
            return
        call = self.pending.get(req_id)
        if call is None:
            return
        if msg_type == "llm_response_head":
            status = int(msg.get("status") or 502)
            raw_headers = msg.get("headers")
            headers = {str(k): str(v) for k, v in raw_headers.items()} if isinstance(raw_headers, dict) else {}
            if not call.head_future.done():
                call.head_future.set_result((status, headers))
        elif msg_type == "llm_response_chunk":
            b64 = msg.get("dataBase64")
            if isinstance(b64, str) and b64 and not call.done:
                try:
                    call.chunks.put_nowait(base64.b64decode(b64))
                except Exception:  # noqa: BLE001
                    pass
        elif msg_type == "llm_response_end":
            if not call.done:
                call.done = True
                call.chunks.put_nowait(None)
            self.pending.pop(req_id, None)
        elif msg_type == "llm_response_error":
            detail = str(msg.get("error") or "Local model forwarder error")
            err = LLMError(detail, user_key="provider_unavailable")
            if not call.head_future.done():
                call.head_future.set_exception(err)
            if not call.done:
                call.done = True
                call.chunks.put_nowait(err)
            self.pending.pop(req_id, None)


class DesktopRelayHub:
    """In-process registry mapping signed-in users to their live Rookie Desktop WebSocket."""

    def __init__(self) -> None:
        self._connections: dict[UUID, _DesktopConnection] = {}

    def register(self, user_id: UUID, websocket: WebSocket) -> _DesktopConnection:
        prev = self._connections.get(user_id)
        if prev is not None:
            prev.fail_all("Replaced by a newer Rookie Desktop connection")
        conn = _DesktopConnection(user_id, websocket)
        self._connections[user_id] = conn
        return conn

    def unregister(self, conn: _DesktopConnection, reason: str = "Rookie Desktop disconnected") -> None:
        if self._connections.get(conn.user_id) is conn:
            self._connections.pop(conn.user_id, None)
        conn.fail_all(reason)

    def get(self, user_id: UUID) -> _DesktopConnection | None:
        conn = self._connections.get(user_id)
        return conn if conn is not None and not conn.closed else None

    def transport_for(self, user_id: UUID, provider: str) -> httpx.AsyncBaseTransport:
        return LocalDesktopTransport(self, user_id, provider)

    async def run_cli_turn(
        self,
        user_id: UUID,
        *,
        cli: str,
        model: str,
        prompt: str,
        effort: str | None = None,
        json_schema: dict[str, Any] | None = None,
        on_delta=None,
        timeout_s: float = 240.0,
    ) -> dict[str, Any]:
        conn = self.get(user_id)
        if conn is None:
            raise LLMError(
                "Rookie Desktop local CLI tunnel is offline. Open Rookie Desktop and retry.",
                user_key="provider_unavailable",
            )
        request_id = uuid.uuid4().hex
        call = _PendingCliCall()
        conn.pending_cli[request_id] = call
        try:
            await conn.send_json(
                {
                    "type": "cli_request",
                    "requestId": request_id,
                    "cli": cli,
                    "model": model,
                    "prompt": prompt,
                    "effort": effort,
                    "jsonSchema": json_schema,
                }
            )
            deadline = asyncio.get_running_loop().time() + timeout_s
            while True:
                remaining = max(0.5, deadline - asyncio.get_running_loop().time())
                kind, payload = await asyncio.wait_for(call.events.get(), timeout=remaining)
                if kind == "delta":
                    if on_delta is not None:
                        res = on_delta(payload)
                        if asyncio.iscoroutine(res):
                            await res
                elif kind == "end":
                    return payload
                elif kind == "error":
                    raise payload
        except TimeoutError as exc:
            conn.pending_cli.pop(request_id, None)
            if not conn.closed:
                try:
                    await conn.send_json({"type": "cli_cancel", "requestId": request_id})
                except Exception:  # noqa: BLE001
                    pass
            raise LLMError("Local CLI turn timed out.", user_key="provider_unavailable") from exc
        except asyncio.CancelledError:
            conn.pending_cli.pop(request_id, None)
            if not conn.closed:
                try:
                    await conn.send_json({"type": "cli_cancel", "requestId": request_id})
                except Exception:  # noqa: BLE001
                    pass
            raise
        finally:
            conn.pending_cli.pop(request_id, None)


desktop_relay_hub = DesktopRelayHub()


class _RelayResponseStream(httpx.AsyncByteStream):
    def __init__(self, conn: _DesktopConnection, request_id: str, call: _PendingCall) -> None:
        self._conn = conn
        self._request_id = request_id
        self._call = call
        self._closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        try:
            while True:
                item = await asyncio.wait_for(self._call.chunks.get(), timeout=_CHUNK_TIMEOUT_SECONDS)
                if item is None:
                    break
                if isinstance(item, Exception):
                    raise item
                yield item
        except TimeoutError as exc:
            raise LLMError(
                "Local model stream timed out — check Rookie Desktop connection and retry.",
                user_key="provider_unavailable",
            ) from exc

    async def aclose(self) -> None:
        if self._closed:
            return
        self._closed = True
        if not self._call.done:
            self._call.done = True
            self._conn.pending.pop(self._request_id, None)
            if not self._conn.closed:
                try:
                    await self._conn.send_json({"type": "llm_cancel", "requestId": self._request_id})
                except Exception:  # noqa: BLE001
                    pass


class LocalDesktopTransport(httpx.AsyncBaseTransport):
    """httpx transport that forwards key-free LLM requests to Rookie Desktop over WebSocket."""

    def __init__(self, hub: DesktopRelayHub, user_id: UUID, provider: str) -> None:
        self._hub = hub
        self._user_id = user_id
        self._provider = provider

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        conn = self._hub.get(self._user_id)
        if conn is None:
            raise LLMError(
                "Rookie Desktop local model tunnel is offline. Open Rookie Desktop and retry.",
                user_key="provider_unavailable",
            )

        body_bytes = await request.aread()
        headers = {
            k: v
            for k, v in request.headers.items()
            if k.lower() not in _STRIP_HEADERS
        }
        request_id = uuid.uuid4().hex
        loop = asyncio.get_running_loop()
        call = _PendingCall(head_future=loop.create_future())
        conn.pending[request_id] = call

        try:
            await conn.send_json(
                {
                    "type": "llm_request",
                    "requestId": request_id,
                    "provider": self._provider,
                    "url": str(request.url),
                    "method": request.method,
                    "headers": headers,
                    "body": body_bytes.decode("utf-8") if body_bytes else None,
                }
            )
            status, res_headers = await asyncio.wait_for(call.head_future, timeout=_HEAD_TIMEOUT_SECONDS)
        except TimeoutError as exc:
            conn.pending.pop(request_id, None)
            if not conn.closed:
                try:
                    await conn.send_json({"type": "llm_cancel", "requestId": request_id})
                except Exception:  # noqa: BLE001
                    pass
            raise LLMError(
                "Timed out waiting for Rookie Desktop local model response.",
                user_key="provider_unavailable",
            ) from exc
        except LLMError:
            conn.pending.pop(request_id, None)
            raise
        except Exception as exc:  # noqa: BLE001
            conn.pending.pop(request_id, None)
            raise LLMError(f"Desktop relay transport failed: {exc}", user_key="provider_unavailable") from exc

        return httpx.Response(
            status_code=status,
            headers=res_headers,
            stream=_RelayResponseStream(conn, request_id, call),
            request=request,
        )


async def _authenticate_ws_token(token: str) -> UUID | None:
    claims = session_claims(token)
    if claims is None:
        return None
    user_id, _session_id, _expires, _legacy = claims
    async with AsyncSessionLocal() as db:
        exists = await db.scalar(select(User.id).where(User.id == user_id))
        return user_id if exists is not None else None


@desktop_relay_router.websocket("/desktop/llm-relay")
async def desktop_llm_relay(websocket: WebSocket) -> None:
    await websocket.accept()
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), timeout=_AUTH_TIMEOUT_SECONDS)
        first = json.loads(raw)
    except Exception:  # noqa: BLE001
        await websocket.close(code=4401)
        return

    if not isinstance(first, dict) or first.get("type") != "auth" or not isinstance(first.get("token"), str):
        await websocket.close(code=4401)
        return

    user_id = await _authenticate_ws_token(first["token"])
    if user_id is None:
        await websocket.close(code=4401)
        return

    conn = desktop_relay_hub.register(user_id, websocket)
    logger.info("desktop_relay_connected", user_id=str(user_id), connection_id=conn.connection_id)
    try:
        await conn.send_json({"type": "auth_ok", "sessionId": conn.connection_id})
        while True:
            try:
                raw_msg = await asyncio.wait_for(websocket.receive_text(), timeout=_HEARTBEAT_SECONDS)
            except TimeoutError:
                await conn.send_json({"type": "ping"})
                continue
            try:
                msg = json.loads(raw_msg)
            except json.JSONDecodeError:
                continue
            if isinstance(msg, dict):
                if msg.get("type") == "pong":
                    continue
                conn.handle_message(msg)
    except WebSocketDisconnect:
        pass
    except Exception as exc:  # noqa: BLE001
        logger.warning("desktop_relay_error", user_id=str(user_id), error=str(exc))
    finally:
        desktop_relay_hub.unregister(conn)
        logger.info("desktop_relay_disconnected", user_id=str(user_id), connection_id=conn.connection_id)
