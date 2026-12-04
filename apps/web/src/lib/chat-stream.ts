import { apiFetch } from "./api"
import { rememberContextUsage } from "./contextUsage"
import type { Frame } from "@/components/chat/store/threadReducer"

export class TurnRequestError extends Error {
  constructor(readonly detail: unknown, statusText: string) {
    super(typeof detail === "string" ? detail : statusText)
  }
}

export async function streamTurns(path: string, body: unknown, signal: AbortSignal, receive: (frame: Frame) => void) {
  const response = await apiFetch(path, { method: body === undefined ? "GET" : "POST", signal,
    body, headers: { Accept: "text/event-stream" }, toast: false })
  if (!response.ok || !response.body) {
    const payload = await response.json().catch(() => ({}))
    throw new TurnRequestError((payload as { detail?: unknown })?.detail, response.statusText)
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ""
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      pending += value
      let boundary
      while ((boundary = /\r?\n\r?\n/.exec(pending))) {
        const block = pending.slice(0, boundary.index)
        pending = pending.slice(boundary.index + boundary[0].length)
        const event = /^event: (.+)$/m.exec(block)?.[1]?.trim()
        const data = /^data: (.+)$/m.exec(block)?.[1]
        if (!event || !data) continue
        const frame = JSON.parse(data)
        if (frame.error) throw new TurnRequestError(frame.error, frame.error.code)
        if (event === "conversation.context_usage") rememberContextUsage(frame)
        else receive(frame)
      }
    }
  } finally {
    reader.releaseLock()
  }
}
