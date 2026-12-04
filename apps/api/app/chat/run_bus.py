"""Fan out live TurnView patches. PostgreSQL owns the replay snapshot."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from uuid import UUID


@dataclass
class RunState:
    run_id: str
    turn_id: UUID
    subscribers: set[asyncio.Queue] = field(default_factory=set)


class RunEventBus:
    def __init__(self):
        self._active: dict[UUID, RunState] = {}

    def start_run(self, conversation_id: UUID, *, run_id: str, turn_id: UUID):
        previous = self._active.get(conversation_id)
        if previous:
            self.finish_run(conversation_id, previous.run_id)
        self._active[conversation_id] = RunState(run_id, turn_id)

    def observe_frame(self, conversation_id: UUID, run_id: str, frame: str):
        state = self._active.get(conversation_id)
        if state is None or state.run_id != run_id:
            return
        for q in tuple(state.subscribers):
            if q.full():
                state.subscribers.discard(q)
                self._close(q)
            else:
                q.put_nowait(frame)

    @staticmethod
    def _close(q):
        # A saturated subscriber switches to the committed snapshot before reading further.
        if q.full():
            while not q.empty():
                q.get_nowait()
        q.put_nowait(None)

    def finish_run(self, conversation_id: UUID, run_id: str):
        state = self._active.get(conversation_id)
        if state and state.run_id == run_id:
            self._active.pop(conversation_id)
            for q in state.subscribers:
                self._close(q)

    def active_run(self, conversation_id: UUID):
        return self._active.get(conversation_id)

    @asynccontextmanager
    async def subscribe(self, conversation_id: UUID):
        state = self.active_run(conversation_id)
        if state is None:
            yield None, None
            return
        q = asyncio.Queue(maxsize=512)
        state.subscribers.add(q)
        try:
            yield state, q
        finally:
            state.subscribers.discard(q)


run_bus = RunEventBus()
