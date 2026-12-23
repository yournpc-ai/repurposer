import { randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { Ledger } from "../ledger/store"
import type { LocalCliModelStore } from "../models/cliStore"
import type { AcpPromptContentBlock, AgyAcpClient } from "./acpClient"
import { buildDirectorSystemPrompt, type CliCapabilityRegistry } from "./capabilities"
import type { ClaudeSessionRunner } from "./claudeRunner"
import type { AuthorizedFoldersStore } from "./desktopTools"
import type { LocalMcpBridge } from "./localMcpBridge"
import type {
  DesktopAgentStreamEvent,
  LocalSessionSummary,
  StartLocalTurnInput,
  WorkbenchVersionRef,
} from "./types"

const TOOL_LABELS: Record<string, string> = {
  // Core studio & low-level MCP
  rookie_project_info: "Reading project brief",
  rookie_read_timeline: "Reading timeline",
  rookie_read_media: "Inspecting media",
  rookie_editor_schema: "Checking editor schema",
  rookie_write_timeline: "Updating timeline",
  rookie_preview_timeline: "Rendering preview",
  rookie_inspect_recordings: "Inspecting recordings",
  rookie_replace_recording: "Replacing recording",
  rookie_preview_recording: "Previewing recording",
  rookie_create_media_upload: "Preparing upload",
  rookie_register_media: "Registering media",
  rookie_list_skills: "Browsing craft skills",
  rookie_read_skill: "Reading craft skill",
  rookie_search_music: "Searching music library",
  rookie_search_stickers: "Searching stickers",
  rookie_search_stock_media: "Searching stock media",
  rookie_list_outputs: "Checking exports",
  // Bridged 28 high-level EDITOR_TOOLS
  rookie_inspect_timeline: "Inspecting timeline",
  rookie_inspect_clip: "Inspecting clip",
  rookie_inspect_source_frames: "Sampling source frames",
  rookie_preview: "Rendering preview",
  rookie_configure_timeline: "Configuring canvas",
  rookie_set_sequence: "Assembling primary sequence",
  rookie_insert_visual: "Placing visual",
  rookie_insert_burst_montage: "Building montage",
  rookie_update_visual: "Adjusting visual",
  rookie_set_subtitles: "Setting subtitles",
  rookie_insert_program: "Adding motion graphic",
  rookie_insert_adjustment: "Adding adjustment layer",
  rookie_insert_audio: "Placing audio",
  rookie_edit_audio_clip: "Mixing audio",
  rookie_animate_object: "Animating motion",
  rookie_set_camera: "Directing camera",
  rookie_set_mask: "Applying mask",
  rookie_set_visual_fx: "Applying visual FX",
  rookie_set_color_grade: "Color grading",
  rookie_set_post_process: "Finishing optics",
  rookie_set_transition: "Adding transition",
  rookie_set_layer_order: "Reordering layers",
  rookie_set_clip_speed: "Adjusting speed",
  rookie_split_clip: "Splitting clip",
  rookie_trim_clip: "Trimming clip",
  rookie_move_clip: "Moving clip",
  rookie_remove_clip: "Removing clip",
  rookie_extract_frame: "Extracting still frame",
  rookie_track_motion: "Tracking motion",
  // Material & quote tools
  rookie_capture_web: "Capturing webpage",
  rookie_search_sfx_library: "Searching sound effects",
  rookie_search_voices: "Searching voices",
  rookie_probe_reference_video: "Analyzing reference video",
  rookie_quote_export: "Quoting MP4 export",
  // Desktop native tools
  desktop_list_authorized_folders: "Checking local folders",
  desktop_scan_folder: "Scanning local folder",
  desktop_probe_local_media: "Probing local media",
  desktop_extract_local_frames: "Sampling local video",
  desktop_upload_local_file: "Uploading local media",
  desktop_list_leads: "Reading today's leads",
  desktop_notify: "Sending notification",
  // Native CLI research & image tools
  search_web: "Searching web",
  read_url_content: "Reading webpage",
  generate_image: "Generating image",
  WebSearch: "Searching web",
  WebFetch: "Reading webpage",
}

function normalizeMcpToolName(rawName: string, rawInput?: Record<string, unknown>): string | null {
  if (rawName === "call_mcp_tool") {
    const inner = typeof rawInput?.ToolName === "string" ? rawInput.ToolName : ""
    return inner || "rookie_tool"
  }
  if (rawName.startsWith("mcp__rookie__")) {
    return rawName.slice("mcp__rookie__".length)
  }
  if (rawName.startsWith("rookie_") || rawName.startsWith("desktop_")) {
    return rawName
  }
  if (rawName in TOOL_LABELS) {
    return rawName
  }
  // Hide internal ACP schema file reads (`mcp/rookie/*.json`) from the calm activity timeline.
  if (rawName === "read_file" || rawName === "view_file" || rawName === "Read") {
    const pathStr = String(rawInput?.Path || rawInput?.file_path || rawInput?.path || "")
    if (pathStr.includes("/mcp/rookie/")) return null
    return "Inspecting image"
  }
  return null
}

function labelForTool(toolName: string): string {
  return TOOL_LABELS[toolName] ?? toolName.replace(/^(rookie|desktop)_/, "").replace(/_/g, " ")
}

function capacityForModel(model: string): number {
  const lower = model.toLowerCase()
  if (/claude|opus|sonnet|haiku/.test(lower)) return 200_000
  return 1_000_000
}

function extForMime(mime: string): string {
  const lower = mime.toLowerCase()
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg"
  if (lower.includes("webp")) return "webp"
  return "png"
}

interface ActiveTurn {
  sessionId: string
  turnId: string
  cancel: () => void
}

interface LiveSessionRuntime {
  mcpToken: string
  mcpUrl: string
  workDir: string
  remoteSessionId: string | null
  lastModel?: string
}

export interface LocalSessionServiceOptions {
  ledger: Ledger
  cliStore: LocalCliModelStore
  mcpBridge: LocalMcpBridge
  acpClient: AgyAcpClient
  claudeRunner: ClaudeSessionRunner
  capabilities?: CliCapabilityRegistry
  folders?: AuthorizedFoldersStore
  sessionsRoot: string
  emit: (event: DesktopAgentStreamEvent) => void
  isExternalRunning?: (sessionId: string) => boolean
}

/**
 * First-class Path B session engine for local CLI subscriptions (`agy acp` + `claude-code`).
 *
 * - Persistent sessions with KV cache reuse and native multimodal image input.
 * - Full Rookie MCP tool surface via loopback bridge with instant Studio Workbench hot-reload.
 * - Projects live CLI events into isomorphic Rookie `Turn` / `Frame` structures stored in local SQLite.
 */
export class LocalSessionService {
  private readonly activeTurns = new Map<string, ActiveTurn>() // keyed by sessionId
  private readonly runtimes = new Map<string, LiveSessionRuntime>() // keyed by sessionId

  constructor(private readonly options: LocalSessionServiceOptions) {}

  listSessions(projectId?: string): LocalSessionSummary[] {
    return this.options.ledger.listLocalSessions(projectId).map((row) => ({
      id: row.id,
      projectId: row.projectId,
      providerId: row.providerId,
      model: row.model,
      title: row.title,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      running: this.activeTurns.has(row.id) || (this.options.isExternalRunning?.(row.id) ?? false),
    }))
  }

  getSessionTurns(sessionId: string): Array<Record<string, unknown>> {
    return this.options.ledger.listLocalTurns(sessionId)
  }

  deleteSession(sessionId: string): void {
    const active = this.activeTurns.get(sessionId)
    if (active) active.cancel()
    const runtime = this.runtimes.get(sessionId)
    const existing = this.options.ledger.getLocalSession(sessionId)
    if (runtime) {
      this.options.mcpBridge.unregisterSession(runtime.mcpToken)
      if (existing?.providerId === "agy" && runtime.remoteSessionId) {
        this.options.acpClient.closeSession(runtime.remoteSessionId)
      }
      this.runtimes.delete(sessionId)
      try {
        rmSync(runtime.workDir, { recursive: true, force: true })
      } catch {
        // Ignore cleanup errors
      }
    }
    this.options.ledger.deleteLocalSession(sessionId)
    if (existing) {
      this.options.emit({ type: "sessions_changed", projectId: existing.projectId })
    }
  }

  cancelTurn(sessionId: string, _turnId?: string): boolean {
    const active = this.activeTurns.get(sessionId)
    if (!active) return false
    active.cancel()
    return true
  }

  async dispose(): Promise<void> {
    for (const active of this.activeTurns.values()) active.cancel()
    this.activeTurns.clear()
    for (const rt of this.runtimes.values()) {
      this.options.mcpBridge.unregisterSession(rt.mcpToken)
    }
    this.runtimes.clear()
    this.options.acpClient.dispose()
    await this.options.mcpBridge.close()
  }

  private async ensureRuntime(sessionId: string, projectId: string): Promise<LiveSessionRuntime> {
    const existing = this.runtimes.get(sessionId)
    if (existing) return existing
    const safeDirName = sessionId.replace(/[^A-Za-z0-9_-]/g, "_")
    const workDir = join(this.options.sessionsRoot, safeDirName)
    const framesDir = join(workDir, "frames")
    mkdirSync(framesDir, { recursive: true, mode: 0o700 })
    const { url, token } = await this.options.mcpBridge.registerSession({
      projectId,
      sessionDir: workDir,
      framesDir,
      onVersionUpdated: (ref: WorkbenchVersionRef) => {
        this.options.emit({
          type: "workbench_version_updated",
          projectId,
          versionRef: ref,
        })
      },
    })
    const saved = this.options.ledger.getLocalSession(sessionId)
    const runtime: LiveSessionRuntime = {
      mcpToken: token,
      mcpUrl: url,
      workDir,
      remoteSessionId: saved?.remoteSessionId ?? null,
    }
    this.runtimes.set(sessionId, runtime)
    return runtime
  }

  async startTurn(input: StartLocalTurnInput): Promise<{ sessionId: string; turnId: string }> {
    const titleSeed = input.prompt.trim().replace(/\s+/g, " ").slice(0, 48) || "Local CLI session"
    const session = input.sessionId
      ? this.options.ledger.getLocalSession(input.sessionId)
      : null
    const targetSession =
      session ??
      this.options.ledger.createLocalSession({
        id: input.sessionId,
        projectId: input.projectId,
        providerId: input.providerId,
        model: input.model,
        title: titleSeed,
      })

    if (this.activeTurns.has(targetSession.id)) {
      throw new Error("This local CLI session is already running a turn.")
    }

    const turnId = `local_turn_${randomUUID()}`
    const runId = `local_run_${randomUUID()}`
    const startedAtMs = Date.now()
    const replyMessageId = `local_msg_${randomUUID()}`
    const actionRunId = `local_work_${randomUUID()}`

    let seq = 1
    let replyText = ""
    let cancelled = false
    const calls: Array<{ id: string; label: string; key: string; status: string; startedAt: number; duration_ms?: number }> = []

    const buildWorkItem = (status: "running" | "done" | "failed" | "stopped") => ({
      kind: "action_run",
      id: actionRunId,
      status,
      active_label: calls.find((c) => c.status === "running")?.label,
      summary:
        calls.length > 0
          ? calls.length === 1
            ? calls[0]!.label
            : `${calls.length} Studio actions`
          : "Thinking",
      elapsed_ms: Math.max(0, Date.now() - startedAtMs),
      started_at_ms: startedAtMs,
      calls: calls.map((c) => ({
        id: c.id,
        label: c.label,
        key: c.key,
        status: c.status,
        ...(c.duration_ms !== undefined ? { duration_ms: c.duration_ms } : {}),
      })),
    })

    const initialTurn: Record<string, unknown> = {
      turn_id: turnId,
      run_id: runId,
      seq,
      status: "working",
      user: {
        text: input.prompt,
        ...(input.userAssets?.length ? { assets: input.userAssets } : {}),
        at: startedAtMs,
      },
      work: {
        collapsed: false,
        started_at_ms: startedAtMs,
        elapsed_ms: 0,
        items: [buildWorkItem("running")],
      },
    }

    this.options.ledger.upsertLocalTurn(targetSession.id, turnId, seq, initialTurn)
    this.options.emit({ type: "sessions_changed", projectId: targetSession.projectId })
    this.options.emit({
      type: "frame",
      sessionId: targetSession.id,
      projectId: targetSession.projectId,
      frame: {
        turn_id: turnId,
        seq,
        conversation_id: targetSession.id,
        turn: initialTurn,
      },
    })

    const emitWorkUpdate = (workStatus: "running" | "done" | "failed" | "stopped") => {
      seq += 1
      this.options.emit({
        type: "frame",
        sessionId: targetSession.id,
        projectId: targetSession.projectId,
        frame: {
          turn_id: turnId,
          seq,
          conversation_id: targetSession.id,
          item: buildWorkItem(workStatus),
          work_meta: {
            collapsed: workStatus !== "running",
            started_at_ms: startedAtMs,
            elapsed_ms: Math.max(0, Date.now() - startedAtMs),
          },
        },
      })
    }

    const emitTextDelta = (delta: string) => {
      if (!delta) return
      const offset = Array.from(replyText).length
      replyText += delta
      seq += 1
      this.options.emit({
        type: "frame",
        sessionId: targetSession.id,
        projectId: targetSession.projectId,
        frame: {
          turn_id: turnId,
          seq,
          conversation_id: targetSession.id,
          status: "streaming_final",
          reply_delta: {
            offset,
            text: delta,
            meta: {
              role: "final",
              message_id: replyMessageId,
              streaming: true,
            },
          },
        },
      })
    }

    const settle = (
      finalStatus: "completed" | "stopped" | "failed",
      errorText?: string,
    ) => {
      seq += 1
      const elapsedMs = Math.max(0, Date.now() - startedAtMs)
      for (const c of calls) {
        if (c.status === "running") {
          c.status = finalStatus === "stopped" ? "stopped" : finalStatus === "failed" ? "failed" : "done"
          c.duration_ms = Math.max(0, Date.now() - c.startedAt)
        }
      }
      const settledTurn: Record<string, unknown> = {
        turn_id: turnId,
        run_id: runId,
        seq,
        status: finalStatus,
        user: initialTurn.user,
        work:
          calls.length > 0
            ? {
                collapsed: true,
                started_at_ms: startedAtMs,
                elapsed_ms: elapsedMs,
                items: [
                  buildWorkItem(
                    finalStatus === "stopped" ? "stopped" : finalStatus === "failed" ? "failed" : "done",
                  ),
                ],
              }
            : undefined,
        final_reply: {
          role: finalStatus === "stopped" ? "stopped" : finalStatus === "failed" ? "error" : "final",
          message_id: replyMessageId,
          text:
            finalStatus === "failed" && !replyText
              ? (errorText ?? "Local CLI turn failed.")
              : replyText,
          streaming: false,
          created_at: new Date().toISOString(),
        },
      }
      this.options.ledger.upsertLocalTurn(targetSession.id, turnId, seq, settledTurn)
      this.options.emit({
        type: "frame",
        sessionId: targetSession.id,
        projectId: targetSession.projectId,
        frame: {
          turn_id: turnId,
          seq,
          conversation_id: targetSession.id,
          turn: settledTurn,
        },
      })
      this.activeTurns.delete(targetSession.id)
      this.options.emit({ type: "sessions_changed", projectId: targetSession.projectId })
    }

    const resolvedModel = this.options.cliStore.resolveModelForEffort(
      input.providerId,
      input.model,
      input.effort,
    )
    const effectiveModel = resolvedModel.model ?? input.model

    // Execute turn asynchronously so startTurn returns { sessionId, turnId } immediately.
    const activeRecord: ActiveTurn = {
      sessionId: targetSession.id,
      turnId,
      cancel: () => {
        cancelled = true
      },
    }
    this.activeTurns.set(targetSession.id, activeRecord)

    void (async () => {
      try {
        const runtime = await this.ensureRuntime(targetSession.id, targetSession.projectId)
        if (cancelled) {
          settle("stopped")
          return
        }

        const selectionNote =
          input.selectionContext && Object.keys(input.selectionContext).length > 0
            ? `\n\n[Studio selection context]\n${JSON.stringify(input.selectionContext)}`
            : ""
        const attachedMedia = (input.userAssets ?? [])
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
          .map((a) => ({
            asset_id: typeof a.id === "string" ? a.id : undefined,
            name: typeof a.name === "string" ? a.name : undefined,
            type: typeof a.type === "string" ? a.type : undefined,
          }))
          .filter((a) => a.asset_id || a.name)
        const attachmentsNote =
          attachedMedia.length > 0
            ? `\n\n[Attached project media — call rookie_read_media(asset_id=..., frame_seconds=[...]) to inspect video frames/transcript or rookie_project_info for durations]\n${JSON.stringify(attachedMedia)}`
            : ""
        const fullPromptText = `${input.prompt}${attachmentsNote}${selectionNote}`

        const nativeTools = this.options.capabilities?.getCached(input.providerId)?.tools ?? []
        const authorizedFolders = this.options.folders?.list() ?? []
        const directorPrompt = buildDirectorSystemPrompt({
          provider: input.providerId,
          nativeTools,
          authorizedFolders,
        })

        if (input.providerId === "agy") {
          let remoteId = runtime.remoteSessionId
          if (!remoteId) {
            remoteId = await this.options.acpClient.createSession({
              cwd: runtime.workDir,
              mcpUrl: runtime.mcpUrl,
              mcpToken: runtime.mcpToken,
              systemPromptAppend: directorPrompt,
            })
            runtime.remoteSessionId = remoteId
            this.options.ledger.updateLocalSession(targetSession.id, {
              remoteSessionId: remoteId,
              model: effectiveModel,
            })
          }
          if (effectiveModel && runtime.lastModel !== effectiveModel) {
            await this.options.acpClient.setModel(remoteId, effectiveModel)
            runtime.lastModel = effectiveModel
          }
          activeRecord.cancel = () => {
            cancelled = true
            this.options.acpClient.cancel(remoteId!)
          }

          const blocks: AcpPromptContentBlock[] = [{ type: "text", text: fullPromptText }]
          for (const img of input.images ?? []) {
            if (img.dataBase64 && img.mimeType) {
              blocks.push({ type: "image", data: img.dataBase64, mimeType: img.mimeType })
            }
          }

          let sawUsageUpdate = false
          const res = await this.options.acpClient.prompt(remoteId, blocks, (update) => {
            if (cancelled) return
            const kind = String(update.sessionUpdate || "")
            if (kind === "agent_message_chunk") {
              const content = update.content as Record<string, unknown> | undefined
              if (content?.type === "text" && typeof content.text === "string") {
                emitTextDelta(content.text)
              }
            } else if (kind === "tool_call") {
              const rawName = String(update.name || "")
              const rawInput = (update.rawInput ?? update.args) as Record<string, unknown> | undefined
              const normalized = normalizeMcpToolName(rawName, rawInput)
              if (normalized) {
                const callId = String(update.toolCallId || `call_${calls.length + 1}`)
                if (!calls.some((c) => c.id === callId)) {
                  calls.push({
                    id: callId,
                    key: normalized,
                    label: labelForTool(normalized),
                    status: "running",
                    startedAt: Date.now(),
                  })
                  emitWorkUpdate("running")
                }
              }
            } else if (kind === "tool_call_update") {
              const callId = String(update.toolCallId || "")
              const status = String(update.status || "")
              const found = calls.find((c) => c.id === callId)
              if (found && (status === "completed" || status === "failed" || status === "cancelled")) {
                found.status = status === "completed" ? "done" : "failed"
                found.duration_ms = Math.max(0, Date.now() - found.startedAt)
                emitWorkUpdate("running")
              }
            } else if (kind === "usage_update") {
              const used = typeof update.used === "number" ? update.used : 0
              const size = typeof update.size === "number" && update.size > 0 ? update.size : capacityForModel(effectiveModel)
              if (used > 0) {
                sawUsageUpdate = true
                this.options.emit({
                  type: "context_usage",
                  sessionId: targetSession.id,
                  projectId: targetSession.projectId,
                  usage: {
                    conversation_id: targetSession.id,
                    input_tokens: used,
                    capacity: size,
                    estimated: false,
                    observed_at: Date.now() / 1000,
                  },
                })
              }
            }
          })

          if (cancelled || res.stopReason === "cancelled") {
            settle("stopped")
          } else {
            if (!sawUsageUpdate && res.usage) {
              const fallbackTokens = (res.usage.inputTokens ?? 0) + (res.usage.cachedReadTokens ?? 0)
              if (fallbackTokens > 0) {
                this.options.emit({
                  type: "context_usage",
                  sessionId: targetSession.id,
                  projectId: targetSession.projectId,
                  usage: {
                    conversation_id: targetSession.id,
                    input_tokens: fallbackTokens,
                    capacity: capacityForModel(effectiveModel),
                    estimated: false,
                    observed_at: Date.now() / 1000,
                  },
                })
              }
            }
            settle("completed")
          }
          this.options.cliStore.invalidateQuotas("agy")
          return
        }

        // Claude Code path (native MCP + --resume + local uploaded images via Read)
        let promptWithUploads = fullPromptText
        if (input.images?.length) {
          const uploadsDir = join(runtime.workDir, "uploads")
          mkdirSync(uploadsDir, { recursive: true, mode: 0o700 })
          const paths: string[] = []
          for (let i = 0; i < input.images.length; i++) {
            const img = input.images[i]!
            const ext = extForMime(img.mimeType)
            const filePath = join(uploadsDir, `upload_${Date.now()}_${i}.${ext}`)
            writeFileSync(filePath, Buffer.from(img.dataBase64, "base64"), { mode: 0o600 })
            try {
              chmodSync(filePath, 0o600)
            } catch {
              // Best-effort
            }
            paths.push(filePath)
          }
          promptWithUploads += `\n\n[User attached images saved locally — use Read to inspect them visually: ${paths.join(", ")}]`
        }

        const handle = await this.options.claudeRunner.runTurn(
          {
            cwd: runtime.workDir,
            mcpUrl: runtime.mcpUrl,
            mcpToken: runtime.mcpToken,
            model: effectiveModel,
            remoteSessionId: runtime.remoteSessionId,
            systemPromptAppend: directorPrompt,
            prompt: promptWithUploads,
          },
          {
            onTextDelta: (delta) => {
              if (!cancelled) emitTextDelta(delta)
            },
            onToolStart: (callId, rawName) => {
              const normalized = normalizeMcpToolName(rawName)
              if (normalized) {
                calls.push({
                  id: callId,
                  key: normalized,
                  label: labelForTool(normalized),
                  status: "running",
                  startedAt: Date.now(),
                })
                emitWorkUpdate("running")
              }
            },
            onToolDone: (callId, failed) => {
              const found = calls.find((c) => c.id === callId)
              if (found) {
                found.status = failed ? "failed" : "done"
                found.duration_ms = Math.max(0, Date.now() - found.startedAt)
                emitWorkUpdate("running")
              }
            },
            onUsage: ({ inputTokens }) => {
              if (inputTokens > 0) {
                this.options.emit({
                  type: "context_usage",
                  sessionId: targetSession.id,
                  projectId: targetSession.projectId,
                  usage: {
                    conversation_id: targetSession.id,
                    input_tokens: inputTokens,
                    capacity: capacityForModel(effectiveModel),
                    estimated: false,
                    observed_at: Date.now() / 1000,
                  },
                })
              }
            },
          },
        )
        activeRecord.cancel = () => {
          cancelled = true
          handle.cancel()
        }
        const outcome = await handle.done
        if (outcome.sessionId && outcome.sessionId !== runtime.remoteSessionId) {
          runtime.remoteSessionId = outcome.sessionId
          this.options.ledger.updateLocalSession(targetSession.id, {
            remoteSessionId: outcome.sessionId,
            model: effectiveModel,
          })
        }
        if (cancelled || outcome.cancelled) {
          settle("stopped")
        } else if (outcome.error) {
          settle("failed", outcome.error)
        } else {
          settle("completed")
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Local CLI session failed."
        settle(cancelled ? "stopped" : "failed", message)
      }
    })()

    return { sessionId: targetSession.id, turnId }
  }
}
