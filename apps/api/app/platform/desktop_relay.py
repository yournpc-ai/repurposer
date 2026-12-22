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
import secrets
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import httpx
import structlog
from fastapi import APIRouter, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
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


CliMcpHandler = Callable[[dict[str, Any]], Awaitable[dict[str, Any] | None]]
_cli_mcp_handlers: dict[str, CliMcpHandler] = {}


def register_cli_mcp(handler: CliMcpHandler) -> str:
    """Register an ephemeral, turn-scoped MCP JSON-RPC handler and return its bearer token."""
    token = secrets.token_hex(24)
    _cli_mcp_handlers[token] = handler
    return token


def unregister_cli_mcp(token: str) -> None:
    """Remove an ephemeral turn-scoped MCP handler."""
    _cli_mcp_handlers.pop(token, None)


@dataclass
class _PendingCall:
    head_future: asyncio.Future[tuple[int, dict[str, str]]]
    chunks: asyncio.Queue[bytes | Exception | None] = field(default_factory=asyncio.Queue)
    done: bool = False


@dataclass
class _PendingCliTurn:
    events: asyncio.Queue[dict[str, Any] | Exception | None] = field(default_factory=asyncio.Queue)
    done: bool = False


class _DesktopConnection:
    def __init__(self, user_id: UUID, websocket: WebSocket) -> None:
        self.user_id = user_id
        self.connection_id = uuid.uuid4().hex
        self.websocket = websocket
        self.pending: dict[str, _PendingCall] = {}
        self.cli_pending: dict[str, _PendingCliTurn] = {}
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
        for cli_turn in list(self.cli_pending.values()):
            if not cli_turn.done:
                cli_turn.done = True
                cli_turn.events.put_nowait(err)
        self.cli_pending.clear()

    def handle_message(self, msg: dict[str, Any]) -> None:
        msg_type = msg.get("type")
        req_id = msg.get("requestId")
        if not isinstance(req_id, str):
            return
        if msg_type in {"cli_text_delta", "cli_tool_event", "cli_usage", "cli_turn_end"}:
            cli_turn = self.cli_pending.get(req_id)
            if cli_turn is None or cli_turn.done:
                return
            cli_turn.events.put_nowait(msg)
            if msg_type == "cli_turn_end":
                cli_turn.done = True
                self.cli_pending.pop(req_id, None)
                cli_turn.events.put_nowait(None)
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

    async def start_cli_turn(self, user_id: UUID, payload: dict[str, Any]) -> tuple[str, _PendingCliTurn]:
        conn = self.get(user_id)
        if conn is None:
            raise LLMError(
                "Rookie Desktop local model tunnel is offline. Open Rookie Desktop and retry.",
                user_key="provider_unavailable",
            )
        request_id = uuid.uuid4().hex
        pending = _PendingCliTurn()
        conn.cli_pending[request_id] = pending
        try:
            await conn.send_json({"type": "cli_turn_start", "requestId": request_id, **payload})
        except Exception as exc:  # noqa: BLE001
            conn.cli_pending.pop(request_id, None)
            if isinstance(exc, LLMError):
                raise
            raise LLMError(
                f"Failed to start local CLI turn: {exc}",
                user_key="provider_unavailable",
            ) from exc
        return request_id, pending

    async def cancel_cli_turn(self, user_id: UUID, request_id: str) -> None:
        conn = self.get(user_id)
        if conn is None:
            return
        pending = conn.cli_pending.pop(request_id, None)
        if pending is not None and not pending.done:
            pending.done = True
            pending.events.put_nowait(None)
        if not conn.closed:
            try:
                await conn.send_json({"type": "cli_turn_cancel", "requestId": request_id})
            except Exception:  # noqa: BLE001
                pass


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


@desktop_relay_router.post("/desktop/cli-mcp/{turn_token}")
async def desktop_cli_mcp(turn_token: str, request: Request) -> Response:
    auth_header = request.headers.get("authorization") or ""
    scheme, _, bearer = auth_header.partition(" ")
    if scheme.lower() != "bearer" or not bearer or not secrets.compare_digest(bearer, turn_token):
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    handler = _cli_mcp_handlers.get(turn_token)
    if handler is None:
        return JSONResponse({"error": "turn_not_found"}, status_code=404)
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse(
            {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
            status_code=400,
        )
    if not isinstance(body, dict):
        return JSONResponse(
            {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}},
            status_code=400,
        )
    method = body.get("method")
    if isinstance(method, str) and method.startswith("notifications/"):
        return Response(status_code=202)
    result = await handler(body)
    if result is None:
        return Response(status_code=202)
    return JSONResponse(result)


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
