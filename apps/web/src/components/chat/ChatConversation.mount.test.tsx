// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ChatConversation } from "./ChatConversation"
import { buildConversationUnits } from "./timeline/project"
import { foldActivityUnits } from "./timeline/activity"
import type { OverlayMessage, StepPlanItem } from "./timeline/types"

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("@/components/settings/settings-dialog-context", () => ({ useSettingsDialog: () => ({ openCreditTopup: vi.fn() }) }))
vi.mock("./AnchorCards", () => ({ AnchorCards: () => null }))
vi.mock("./rows/AssistantText", () => ({
  AssistantText: ({ text, stageNote }: { text: string; stageNote?: boolean }) => (
    <p data-stage-note={stageNote ? "true" : undefined}>{text}</p>
  ),
}))
vi.mock("./rows/UserMessage", () => ({ UserBubble: ({ text }: { text: string }) => <p>{text}</p> }))
vi.mock("./blocks/ComponentSlot", () => ({
  ComponentSlot: ({ slot }: { slot: { kind: string; block?: { text?: string; scrub?: { start_seconds: number } } } }) => (
    <div>{slot.kind === "storyboard" ? `Storyboard at ${slot.block?.scrub?.start_seconds}`
      : slot.kind === "systemNotice" ? slot.block?.text : "Delivered video"}</div>
  ),
}))
vi.mock("@/components/chat/MessageScroller", () => {
  const Container = ({ children, className }: { children?: ReactNode; className?: string }) => <div className={className}>{children}</div>
  const Item = ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div data-slot="message-scroller-item" className={className}>{children}</div>
  )
  return {
    MessageScroller: Container, MessageScrollerProvider: Container,
    MessageScrollerContent: Container, MessageScrollerItem: Item, MessageScrollerViewport: Container,
    MessageScrollerButton: () => null,
    useMessageScroller: () => ({ scrollToEnd: vi.fn() }),
    useMessageScrollerViewportAnchor: () => vi.fn(),
  }
})

afterEach(() => { cleanup(); vi.useRealTimers() })
function props(rows: OverlayMessage[], extra: Partial<ComponentProps<typeof ChatConversation>> = {}): ComponentProps<typeof ChatConversation> {
  return {
    conversationUnits: foldActivityUnits(buildConversationUnits(rows)),
    chatOutputs: [], skillOptions: [],
    openOutputViewer: vi.fn(), chatBusy: false,
    onSuggestionClick: vi.fn(), onStructureVisible: vi.fn(),
    presentationRecovery: null,
    currentActivityRowKeysRef: { current: new Set() }, liveWorkFoldKey: null,
    nowRow: null, bottomNowRow: null, activeTurnId: null,
    scrollerSendRef: { current: null }, ...extra,
  }
}
const user: OverlayMessage = { id: "user", role: "user", content: "Make a video", turnId: "turn" }
const opening: OverlayMessage = { id: "opening", role: "assistant", content: "Starting", turnId: "turn" }

it("keeps user outside one assistant container with prose and work inside", () => {
  const rows: OverlayMessage[] = [user, opening, {
    id: "activity", role: "assistant", content: "", turnId: "turn",
    activity: { activity_id: "a1", kind: "read", status: "completed", key: "chat.activity.uploadDone" },
  }, { id: "result", role: "assistant", content: "Done", turnId: "turn" }]
  render(<ChatConversation {...props(rows)} />)
  const response = screen.getByText("Starting").closest('[data-slot="assistant-response"]')!
  expect(response.contains(screen.getByRole("button", { name: "chat.activityFold.workedWithoutTime" }))).toBe(true)
  expect(response.contains(screen.getByText("Done"))).toBe(true)
  expect(response.contains(screen.getByText("Make a video"))).toBe(false)
})

it("does not give an empty streaming speech row its own flex gap", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  const rows: OverlayMessage[] = [user, opening, {
    id: "completed-capture", role: "assistant", content: "", turnId: "turn",
    activity: { activity_id: "a1", kind: "read", status: "completed", key: "chat.activity.videoCapturePlanDone" },
  }, {
    id: "failed-capture", role: "assistant", content: "", turnId: "turn",
    activity: { activity_id: "a2", kind: "read", status: "failed", key: "chat.activity.videoCapturePlan" },
  }, {
    id: "empty-partial", role: "assistant", content: "", turnId: "turn", streaming: true,
  }]
  const thinking = { activity_id: "__now__", seq: 0, kind: "think" as const, status: "active" as const, key: null }
  render(<ChatConversation {...props(rows, {
    chatBusy: true, activeTurnId: "turn", nowRow: thinking, bottomNowRow: thinking,
  })} />)
  act(() => vi.advanceTimersByTime(1000))
  const items = Array.from(document.querySelectorAll('[data-slot="message-scroller-item"]'))
  expect(items).toHaveLength(4)
  expect(items[0].textContent).toBe("Make a video")
  expect(items[1].textContent).toBe("Starting")
  expect(within(items[2] as HTMLElement).getByRole("button", { name: "chat.failed" })).toBeTruthy()
  expect(items[3].textContent).toMatch(/^chat\.thinking\d+s$/)
})

it("opens the saved Q&A details directly inside a standalone Worked fold on one click", () => {
  const rows: OverlayMessage[] = [user, opening, {
    id: "ask", turnId: "turn", role: "assistant", content: "", activity: {
      activity_id: "q", tool_name: "ask_user", call_state: "completed", kind: "read", status: "completed",
      key: "chat.activity.askUserDone", receipt: { kind: "ask_user", question: "Which track?", decisions: [
        { question: "Which track?", label: "Track One", description: "Quiet piano", mode: "option" },
      ] },
    },
  }]
  render(<ChatConversation {...props(rows)} />)
  const toggle = screen.getByRole("button", { name: "chat.activityFold.workedWithoutTime" })
  expect(toggle.getAttribute("aria-expanded")).toBe("false")
  const body = document.getElementById(toggle.getAttribute("aria-controls")!)
  expect(body?.getAttribute("data-open")).toBe("false")
  fireEvent.click(toggle)
  expect(toggle.getAttribute("aria-expanded")).toBe("true")
  expect(body?.getAttribute("data-open")).toBe("true")
  expect(screen.getByText("Which track?")).toBeTruthy()
  expect(screen.getByText("Track One")).toBeTruthy()
  expect(screen.getByText("Quiet piano")).toBeTruthy()
})

it("orders framing prose -> standalone Q&A Worked fold -> optional director ack -> StepsPlanCard -> production work fold", () => {
  const steps: StepPlanItem[] = [
    { title: "排布整片节奏与分镜", status: "in_progress" },
    { title: "定稿标题字效与荧光笔扫过", status: "pending" },
  ]
  const research: OverlayMessage = {
    id: "a-research", turnId: "turn", runId: "r1", role: "assistant", content: "",
    activity: { activity_id: "c1", call_id: "c1", tool_name: "analyze_brand", kind: "read", status: "completed", key: "chat.activity.brandAnalyzeDone", at: "2026-11-30T10:00:01Z", duration_ms: 4000 },
  }
  const framing: OverlayMessage = {
    id: "q-framing", turnId: "turn", runId: "r1", role: "assistant", displayRole: "question_framing", questionEcho: true,
    content: "下面三件事需要你拍板，其余我按默认值走。",
  }
  const askDone: OverlayMessage = {
    id: "a-ask", turnId: "turn", runId: "r1", role: "assistant", content: "",
    workStartedAtMs: Date.parse("2026-11-30T10:00:35Z"),
    workEndedAtMs: Date.parse("2026-11-30T10:00:47Z"),
    activity: {
      activity_id: "q1", tool_name: "ask_user", call_state: "completed", kind: "read", status: "completed",
      key: "chat.activity.askUserDone", at: "2026-11-30T10:00:05Z", settled_at: "2026-11-30T10:00:35Z",
      receipt: { kind: "ask_user", question: "视觉基调走哪一条?", decisions: [
        { question: "视觉基调走哪一条?", label: "新闻纸调查感", description: "暖白新闻纸与荧光笔", mode: "option" },
      ] },
    },
  }
  const directorAck: OverlayMessage = {
    id: "ack-1", turnId: "turn", runId: "r1", role: "assistant", interim: true, displayRole: "stage_note",
    clientVisibleAtMs: Date.parse("2026-11-30T10:00:47Z"),
    content: "新闻纸调查感配无旁白纯节奏很对味，这就把节奏和荧光笔重点排出来。",
  }
  const production: OverlayMessage = {
    id: "a-create", turnId: "turn", runId: "r1", role: "assistant", content: "",
    activity: { activity_id: "c2", call_id: "c2", tool_name: "create_video", kind: "read", status: "active", call_state: "running", key: "chat.activity.createVideo", at: "2026-11-30T10:00:48Z" },
  }

  // 0. Right after submit (before prose/steps/tools arrive): single in-place Thinking row,
  //    NEVER split prematurely into two rows ("Worked" + "Thinking").
  const thinkingAsk: OverlayMessage = { ...askDone, workEndedAtMs: undefined }
  const thinkingView = render(
    <ChatConversation
      {...props([user, research, framing, thinkingAsk], {
        chatBusy: true, activeTurnId: "turn", activeRunId: "r1",
        liveWorkFoldKey: "a-ask",
        liveMode: "live_post_tool_thinking",
        nowRow: { activity_id: "__now__", seq: 0, kind: "think", status: "active", key: null },
        bottomNowRow: null,
        postToolThinkingStartedAtMs: Date.parse("2026-11-30T10:00:35Z"),
      })}
    />,
  )
  const thinkingItems = Array.from(thinkingView.container.querySelectorAll('[data-slot="message-scroller-item"]'))
  // [user, research fold, framing prose, single live Thinking ask fold] -> 4 items total, no extra bottom Thinking row
  expect(thinkingItems).toHaveLength(4)
  expect(within(thinkingItems[3] as HTMLElement).getByRole("button").textContent).toContain("chat.thinking")
  thinkingView.unmount()

  // 1. Even before the production tool row arrives (and with zero ack prose),
  //    once steps arrive and seal the ask fold, StepsPlanCard renders BELOW the Worked for XXs fold.
  const preToolView = render(
    <ChatConversation
      {...props([user, research, framing, askDone], {
        chatBusy: true, activeTurnId: "turn", activeRunId: "r1", liveSteps: steps,
      })}
    />,
  )
  const preItems = Array.from(preToolView.container.querySelectorAll('[data-slot="message-scroller-item"]'))
  const framingIdx0 = preItems.findIndex((el) => el.textContent?.includes("下面三件事需要你拍板"))
  const qaIdx0 = preItems.findIndex((el) => el.textContent?.includes("视觉基调走哪一条?"))
  const stepsIdx0 = preItems.findIndex((el) => el.querySelector('[data-testid="steps-plan-card"]'))
  expect(framingIdx0).toBeGreaterThan(0)
  expect(qaIdx0).toBeGreaterThan(framingIdx0)
  expect(stepsIdx0).toBeGreaterThan(qaIdx0)
  expect(within(preItems[qaIdx0] as HTMLElement).getByRole("button").textContent).toBe("chat.activityFold.worked")
  preToolView.unmount()

  // 2. With optional director ack prose + active production fold, exact top-to-bottom order holds:
  //    research fold -> framing prose -> Q&A Worked for XXs fold -> director ack -> StepsPlanCard + production fold.
  const fullView = render(
    <ChatConversation
      {...props([user, research, framing, askDone, directorAck, production], {
        chatBusy: true, activeTurnId: "turn", activeRunId: "r1", liveSteps: steps,
        liveWorkFoldKey: "a-create",
        nowRow: production.activity!,
      })}
    />,
  )
  const fullItems = Array.from(fullView.container.querySelectorAll('[data-slot="message-scroller-item"]'))
  const framingIdx = fullItems.findIndex((el) => el.textContent?.includes("下面三件事需要你拍板"))
  const qaIdx = fullItems.findIndex((el) => el.textContent?.includes("视觉基调走哪一条?"))
  const ackIdx = fullItems.findIndex((el) => el.textContent?.includes("新闻纸调查感配无旁白纯节奏很对味"))
  const prodIdx = fullItems.findIndex((el) => el.querySelector('[data-testid="steps-plan-card"]'))
  expect(qaIdx).toBeGreaterThan(framingIdx)
  expect(ackIdx).toBeGreaterThan(qaIdx)
  expect(prodIdx).toBeGreaterThan(ackIdx)
  // Standalone Q&A fold settles as Worked for XXs (with exact post-answer elapsed) and keeps only the Q&A inside
  expect(within(fullItems[qaIdx] as HTMLElement).getByRole("button").textContent).toBe("chat.activityFold.worked")
  // Production fold owns StepsPlanCard above its own ThinkingState and does NOT mix in Q&A
  expect(fullItems[prodIdx].textContent).toContain("排布整片节奏与分镜")
  expect(fullItems[prodIdx].textContent).not.toContain("视觉基调走哪一条?")
})

it("skips brief standalone waits and shows only the latest status after a second", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  const renderStatus = (key: string | null) => {
    const activity = key === null ? null : {
      activity_id: "__now__", kind: "think" as const, status: "active" as const, key,
    }
    return <ChatConversation {...props([user], {
      chatBusy: true, activeTurnId: "turn", nowRow: activity, bottomNowRow: activity,
    })} />
  }
  const view = render(renderStatus("chat.thinking"))
  act(() => vi.advanceTimersByTime(999))
  expect(screen.queryByText("chat.thinking")).toBeNull()
  view.rerender(renderStatus(null))
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.queryByText("chat.thinking")).toBeNull()

  view.rerender(renderStatus("chat.thinking"))
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByText("chat.thinking")).toBeTruthy()
  view.rerender(renderStatus("chat.activity.read"))
  act(() => vi.advanceTimersByTime(500))
  view.rerender(renderStatus("chat.activity.write"))
  act(() => vi.advanceTimersByTime(499))
  expect(screen.getByText("chat.thinking")).toBeTruthy()
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByText("chat.activity.write")).toBeTruthy()
  expect(screen.queryByText("chat.activity.read")).toBeNull()
  view.rerender(renderStatus(null))
  expect(screen.queryByText("chat.activity.write")).toBeNull()
})

it("renders system notices after assistant prose through the shared component slot", () => {
  const reply: OverlayMessage = {
    id: "reply",
    role: "assistant",
    content: "Here is the answer.",
    turnId: "turn",
    proseDrainedAtMs: 1,
    blocks: [{ kind: "system_notice", text: "Still waiting for your answer." }],
  }
  render(<ChatConversation {...props([user, reply])} />)
  const response = screen.getByText("Here is the answer.").closest('[data-slot="assistant-response"]')!
  expect(response.contains(screen.getByText("Still waiting for your answer."))).toBe(true)
  expect(screen.getByText("Here is the answer.").textContent).not.toContain("Still waiting")
})

it("retains both range players under a reply that also links to the storyboard", () => {
  const content = "Review the titles in the [storyboard](#workbench:storyboard/v2)."
  const ref = { kind: "video_storyboard" as const, composition_id: "film", composition_version_id: "v2", version: 2 }
  const reply: OverlayMessage = {
    id: "reply", role: "assistant", turnId: "turn", content, hydrated: true,
    blocks: [ref, ...[0, 10].map(start => ({
      ...ref, scrub: { kind: "range" as const, start_seconds: start, end_seconds: start + 2 },
    }))],
  }
  render(<ChatConversation {...props([user, reply])} />)
  expect(screen.getAllByText(/^Storyboard at/).map(el => el.textContent)).toEqual(["Storyboard at 0", "Storyboard at 10"])
})

it("keeps native receipts in declaration order and scopes job outcomes to the original opening and call", () => {
  const member = (id: string, index: number, callState: string): OverlayMessage => ({
    id: "member-" + id, turnId: "opening", role: "assistant", content: "",
    activity: { activity_id: id, call_id: id, group_id: "batch", call_index: index,
      tool_name: "export_video", kind: "read", status: "completed", call_state: callState, key: null },
  })
  const rows: OverlayMessage[] = [
    member("second", 1, "not_executed"), member("first", 0, "completed"),
    { id: "stopped", turnId: "opening", role: "assistant", content: "",
      activity: { activity_id: "stopped", call_id: "stopped", tool_name: "generate_voice",
        kind: "read", status: "cancelled", key: null } },
    { id: "uncertain", turnId: "opening", role: "assistant", content: "Reservation held",
      jobReceipt: { callId: "first", status: "provider_unknown", reservedCredits: 10 } },
    { id: "other", turnId: "another-opening", role: "assistant", content: "",
      jobReceipt: { callId: "first", role: "export", outputId: "fixed-output", status: "available" } },
  ]
  const open = vi.fn()
  render(<ChatConversation {...props(rows, { openOutputViewer: open })} />)
  const [before, after] = screen.getAllByRole("button")
  expect(before.textContent).toContain("agentReceipt.unknown")
  expect(screen.getByText("Reservation held")).toBeDefined()
  expect(screen.queryByRole("listitem")).toBeNull()
  act(() => before.click())
  const steps = screen.getAllByRole("listitem")
  expect(steps).toHaveLength(3)
  expect(steps[0].textContent).toContain("agentReceipt.unknown")
  expect(steps[0].textContent).toContain("agentReceipt.reservedCredits")
  expect(steps[1].textContent).toContain("agentReceipt.notExecuted")
  expect(steps[2].textContent).toContain("agentReceipt.cancelled")
  expect(screen.queryByRole("button", { name: "common.preview" })).toBeNull()
  act(() => after.click())
  act(() => screen.getByRole("button", { name: "common.preview" }).click())
  expect(open).toHaveBeenCalledWith("fixed-output")
})

it("keeps interim prose visible in the main narrative flow between tool folds (zero retroactive swallowing) and never shows ActionBar on stage notes", () => {
  const rows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "给 oxvalue 制作一条宣传片", turnId: "u1" },
    {
      id: "a1",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "prepare_video_materials",
        kind: "read",
        status: "completed",
        key: "chat.activity.videoMaterialsDone",
        at: "2026-11-26T11:17:00Z",
        duration_ms: 15000,
      },
    },
    {
      id: "ip1",
      serverMessageId: "ip1",
      role: "assistant",
      content: "官网已采集完成，事实齐备。接下来直接推进 30 秒成片。",
      turnId: "u1",
      runId: "run-1",
      interim: true,
      displayRole: "stage_note",
      streaming: false,
      at: "2026-11-26T11:17:51Z",
    },
    {
      id: "a2",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "c2",
        call_id: "c2",
        tool_name: "analyze_brand",
        kind: "read",
        status: "active",
        key: "chat.activity.brandAnalyze",
      },
    },
  ]
  const liveUnits = foldActivityUnits(buildConversationUnits(rows))
  const liveFolds = liveUnits.filter((u) => u.kind === "activityFold")
  expect(liveFolds.map(fold => [fold.rowKey, fold.openTail])).toEqual([["a1", false], ["a2", true]])
  expect(liveUnits.filter(u => u.kind === "message").map(u => u.message.id)).toEqual(["u1", "ip1"])

  const { container, rerender } = render(
    <ChatConversation
      conversationUnits={liveUnits}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set(["a1", "a2"]) }}
      liveWorkFoldKey="a2"
      liveFocus={null}
      nowRow={{
        activity_id: "c2",
        seq: 2,
        kind: "read",
        status: "active",
        tool_name: "analyze_brand",
        key: "chat.activity.brandAnalyze",
      }}
      bottomNowRow={null}
      activeTurnId="u1"
      activeRunId="run-1"
      scrollerSendRef={{ current: null }}
    />,
  )
  expect(screen.getAllByText(rows[2].content)).toHaveLength(1)
  expect(container.querySelector("[data-slot='message-action-bar']")).toBeNull()

  const settledRows: OverlayMessage[] = [
    ...rows.slice(0, 3),
    {
      ...rows[3],
      activity: {
        ...rows[3].activity!,
        status: "completed",
        at: "2026-11-26T11:18:00Z",
        duration_ms: 8000,
      },
    },
    { id: "final1", serverMessageId: "final1", role: "assistant", content: "成片已交付。", turnId: "u1", runId: "run-1" },
  ]
  const settledUnits = foldActivityUnits(buildConversationUnits(settledRows))
  expect(settledUnits.filter((u) => u.kind === "activityFold")).toHaveLength(2)
  rerender(
    <ChatConversation
      conversationUnits={settledUnits}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy={false}
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set() }}
      liveWorkFoldKey={null}
      liveFocus={null}
      nowRow={null}
      bottomNowRow={null}
      activeTurnId={null}
      activeRunId={null}
      scrollerSendRef={{ current: null }}
    />,
  )
  expect(screen.getAllByText(rows[2].content)).toHaveLength(1)
  expect(screen.getByText("成片已交付。")).toBeTruthy()
  expect(container.querySelectorAll("[data-slot='message-action-bar']")).toHaveLength(1)
})

it("renders standalone StepsPlanCard above collapsed ThinkingState live and survives mid-turn + settled refresh", () => {
  const liveSteps = [
    { title: "准备素材与配音配乐", status: "done" as const },
    { title: "编排分镜与字幕动效", status: "in_progress" as const },
    { title: "渲染成片并逐帧审片", status: "pending" as const },
  ]
  const rows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "开工", turnId: "u1", steps: liveSteps },
    {
      id: "act1",
      role: "assistant",
      content: "",
      turnId: "u1",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "create_video",
        kind: "draft",
        status: "active",
        key: "chat.activity.videoDesign",
      },
    },
    { id: "ip1", role: "assistant", content: "正在编排第 1 版分镜", turnId: "u1", interim: true },
  ]
  const liveUnits = foldActivityUnits(buildConversationUnits(rows))
  const { container, rerender } = render(
    <ChatConversation
      conversationUnits={liveUnits}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set(["act1"]) }}
      liveWorkFoldKey="act1"
      liveFocus="编排分镜与字幕动效"
      liveSteps={liveSteps}
      nowRow={rows[1].activity ?? null}
      bottomNowRow={null}
      activeTurnId="u1"
      scrollerSendRef={{ current: null }}
    />,
  )

  // Standalone StepsPlanCard is visible above ThinkingState; no redundant live-brief-stream or steps inside drawer
  const card = screen.getByTestId("steps-plan-card")
  expect(card.textContent).toContain("准备素材与配音配乐")
  expect(card.textContent).toContain("编排分镜与字幕动效")
  expect(screen.queryByTestId("live-brief-stream")).toBeNull()
  expect(container.querySelector(".ui-thinkc__plan")).toBeNull()
  expect(container.querySelector(".ui-thinkc__steps-badge")).toBeNull()

  // Mid-turn refresh (liveSteps=null, hydrated from opening user.steps with in_progress) keeps StepsPlanCard open
  rerender(
    <ChatConversation
      conversationUnits={liveUnits}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy={false}
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set() }}
      liveWorkFoldKey={null}
      liveFocus={null}
      liveSteps={null}
      nowRow={null}
      bottomNowRow={null}
      activeTurnId={null}
      scrollerSendRef={{ current: null }}
    />,
  )
  expect(screen.getByTestId("steps-plan-card").textContent).toContain("编排分镜与字幕动效")

  // Settled state (and post-refresh): collapses into compact "3/3 steps" pill beside "Worked for …",
  // and clicking the pill independently opens StepsPlanCard without expanding the tool drawer
  const doneSteps = liveSteps.map((s) => ({ ...s, status: "done" as const }))
  const settledRows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "开工", turnId: "u1", steps: doneSteps },
    {
      ...rows[1],
      activity: {
        ...rows[1].activity!,
        status: "completed",
        at: "2026-11-26T12:00:00Z",
        duration_ms: 9000,
      },
    },
    { id: "final1", serverMessageId: "final1", role: "assistant", content: "成片已交付。", turnId: "u1", steps: doneSteps, turnProse: true },
  ]
  const settledUnits = foldActivityUnits(buildConversationUnits(settledRows))
  rerender(
    <ChatConversation
      conversationUnits={settledUnits}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy={false}
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set() }}
      liveWorkFoldKey={null}
      liveFocus={null}
      liveSteps={null}
      nowRow={null}
      bottomNowRow={null}
      activeTurnId={null}
      scrollerSendRef={{ current: null }}
    />,
  )
  expect(screen.queryByTestId("steps-plan-card")).toBeNull()
  expect(screen.queryByTestId("steps-toggle-pill")).toBeNull()
  // Tool drawer remains independently closed
  expect(container.querySelector(".ui-thinkc__body")?.getAttribute("data-open")).toBe("false")
})

it("preserves a turnProse handoff message between interleaved work folds on the same turnId", () => {
  const rows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "修完后跑测试", turnId: "u1" },
    {
      id: "act1",
      role: "assistant",
      content: "",
      turnId: "u1",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "edit_timeline",
        kind: "draft",
        status: "completed",
        key: null,
        at: "2026-11-26T12:00:00Z",
        duration_ms: 4000,
      },
    },
    { id: "handoff", serverMessageId: "handoff", role: "assistant", content: "已定位并修复，正在等待后台导出完成。", turnId: "u1", turnProse: true },
    {
      id: "act2",
      role: "assistant",
      content: "",
      turnId: "u1",
      activity: {
        activity_id: "c2",
        call_id: "c2",
        tool_name: "review_video",
        kind: "read",
        status: "completed",
        key: null,
        at: "2026-11-26T12:01:00Z",
        duration_ms: 5000,
      },
    },
    { id: "final", serverMessageId: "final", role: "assistant", content: "成片已交付。", turnId: "u1", turnProse: true },
  ]
  const units = foldActivityUnits(buildConversationUnits(rows))
  expect(units.map((u) => u.kind)).toEqual(["message", "activityFold", "message", "activityFold", "message"])
  expect(units[2].kind === "message" && units[2].message.content).toBe("已定位并修复，正在等待后台导出完成。")
  expect(units[4].kind === "message" && units[4].message.content).toBe("成片已交付。")
})

it("keeps orphan asset-reading rows folded with their tool batch, preserves stage notes visibly, and hides ActionBar on short questionEcho stubs", () => {
  const rows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "制作宣传片", turnId: "u1" },
    { id: "q1-echo", serverMessageId: "q1", role: "assistant", questionEcho: true, displayRole: "question_framing_stub", content: "下面是规格卡，请确认。", turnId: "u1", hydrated: true },
    { id: "q1", role: "assistant", content: "", turnId: "u1", independentKind: "qa", qa: { question: "成片多长?", answer: "45 秒", muted: false, questionId: "q1" } },
    { id: "ip0", role: "assistant", content: "规格已定，开始检索素材。", turnId: "u1", runId: "run-2", interim: true, displayRole: "stage_note" },
    {
      id: "a1",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-2",
      activity: { activity_id: "c1", call_id: "c1", tool_name: "capture_web", kind: "read", status: "completed", key: null, at: "2026-11-26T17:00:00Z", duration_ms: 5000 },
    },
    {
      id: "orphan-asset-reading",
      role: "assistant",
      content: "",
      activity: { activity_id: "asset-reading:83e1b6cb", kind: "read", status: "completed", key: "chat.material.readingDoneProgress", at: "2026-11-26T17:00:31Z", duration_ms: 25000 },
    },
    { id: "ip1", role: "assistant", content: "品牌视觉语言已摸清，补拍关键面板。", turnId: "u1", runId: "run-2", interim: true, displayRole: "stage_note" },
    {
      id: "a2",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-2",
      activity: { activity_id: "c2", call_id: "c2", tool_name: "get_blocks", kind: "read", status: "completed", key: null, at: "2026-11-26T17:01:00Z", duration_ms: 2000 },
    },
  ]
  const units = foldActivityUnits(buildConversationUnits(rows))
  expect(units.filter(u => u.kind === "activityFold").map(u => u.rows.map(a => a.activity_id)))
    .toEqual([["c1", "asset-reading:83e1b6cb"], ["c2"]])
  expect(units.filter(u => u.kind === "message").map(u => u.message.id)).toContain("ip1")

  const { container } = render(
    <ChatConversation
      conversationUnits={units}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy={false}
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set() }}
      liveWorkFoldKey={null}
      nowRow={null}
      bottomNowRow={null}
      activeTurnId={null}
      scrollerSendRef={{ current: null }}
    />,
  )
  // Short questionEcho stub renders without MessageActionBar; stage notes render visibly without ActionBar
  expect(screen.getByText("下面是规格卡，请确认。")).toBeTruthy()
  expect(screen.getByText("规格已定，开始检索素材。")).toBeTruthy()
  expect(container.querySelector("[data-slot='message-action-bar']")).toBeNull()
})

it("keeps hover ActionBar stable across Live QA, post-QA run_2 busy state, and refresh, and isolates run_2 failure checkpoint with failed StepsPlanCard", () => {
  const onRetry = vi.fn()
  const substantiveSummary =
    "官网已经采到真实内容了。OxValue 是一家做专利与无形资产估值的受治理 AI 工作台，技术底座是 VEST 框架、8 个行业数据库和 27 个 AI 算法。下面确认几个关键偏好。"
  const rows: OverlayMessage[] = [
    {
      id: "u1",
      role: "user",
      content: "给 https://agent.oxvalue.ai/ 制作一个宣传片",
      turnId: "u1",
      steps: [
        { title: "采集官网真实界面与文案证据", status: "done" },
        { title: "编排 16 幕工作流实演分镜与旁白", status: "failed" },
        { title: "导出并交付成片", status: "pending" },
      ],
    },
    {
      id: "a1",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "prepare_video_materials",
        kind: "read",
        status: "completed",
        key: "chat.activity.viewWebPageDone",
        at: "2026-11-26T18:37:59Z",
        duration_ms: 45000,
      },
    },
    {
      id: "q1-echo",
      serverMessageId: "q1",
      role: "assistant",
      questionEcho: true,
      displayRole: "question_framing",
      runId: "run-1",
      content: substantiveSummary,
      turnId: "u1",
      hydrated: true,
    },
    {
      id: "q1",
      role: "assistant",
      content: "",
      turnId: "u1",
      independentKind: "qa",
      qa: {
        question: "OxValue 宣传片的关键偏好",
        answer: "产品工作流实演 · 45 秒",
        muted: false,
        questionId: "q1",
      },
    },
    {
      id: "a2",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-2",
      activity: {
        activity_id: "c2",
        call_id: "c2",
        tool_name: "create_video",
        kind: "read",
        status: "failed",
        key: "chat.activity.createVideo",
        at: "2026-11-26T18:43:01Z",
        duration_ms: 2400,
      },
    },
    {
      id: "fail-1",
      role: "assistant",
      content: "执行后续创作时遇到系统异常，你的确认选项与已采集素材已安全保留，点击重试即可继续。",
      turnId: "u1",
      runId: "run-2",
      meta: "error",
      displayRole: "failure_checkpoint",
      failureCheckpoint: {
        code: "execution_error",
        run_id: "run-2",
        retryable: true,
        decision_committed: true,
      },
    },
  ]

  const units = foldActivityUnits(buildConversationUnits(rows))
  // Run 1 and Run 2 are strictly isolated into 2 separate folds; Run 2 failure never hijacks Run 1
  const folds = units.filter((u) => u.kind === "activityFold")
  expect(folds).toHaveLength(2)

  const { container } = render(
    <ChatConversation
      conversationUnits={units}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy={false}
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      onRetryCheckpoint={onRetry}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set() }}
      liveWorkFoldKey={null}
      nowRow={null}
      bottomNowRow={null}
      activeTurnId="u1"
      activeRunId="run-2"
      scrollerSendRef={{ current: null }}
    />,
  )

  // Per CHAT_ARCHITECTURE.md §4: question_framing never renders MessageActionBar
  const actionBar = container.querySelector("[data-slot='message-action-bar']")
  expect(actionBar).toBeNull()

  // Failed StepsPlanCard stays open with the failed step marked red
  const stepsCard = container.querySelector("[data-testid='steps-plan-card']")
  expect(stepsCard).toBeTruthy()
  expect(stepsCard?.querySelector("[data-status='failed']")?.textContent).toContain(
    "编排 16 幕工作流实演分镜与旁白",
  )

  // FailureCheckpointCard renders with clickable Retry CTA
  const checkpointCard = container.querySelector("[data-slot='failure-checkpoint-card']")
  expect(checkpointCard).toBeTruthy()
  const retryBtn = checkpointCard?.querySelector("button")
  expect(retryBtn).toBeTruthy()
  retryBtn?.click()
  expect(onRetry).toHaveBeenCalledTimes(1)
})

it("keeps the waiting rail and active checklist visible with the composer idle", () => {
  const waiting = { activity_id: "q", tool_name: "ask_user", kind: "read" as const, status: "active" as const,
    key: "chat.activity.askUser", call_state: "awaiting_user" }
  const rows: OverlayMessage[] = [
    { ...user, steps: [{ title: "Choose music", status: "in_progress" }, { title: "Export", status: "pending" }] },
    { id: "ask", role: "assistant", turnId: "turn", content: "", activity: waiting },
  ]
  render(<ChatConversation {...props(rows, { chatBusy: false, liveMode: "live_working", liveWorkFoldKey: "ask",
    activeTurnId: "turn", nowRow: waiting })} />)
  expect(screen.getByRole("button", { name: /chat.activity.askUser/ })).toBeTruthy()
  expect(screen.getByText("Choose music")).toBeTruthy()
  expect(screen.queryByText(/chat.activityFold.worked/)).toBeNull()
})

it("keeps opening and legacy rail notes visible across a decision and the resumed run", () => {
  const rows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "给官网做一个 45 秒宣传片", turnId: "u1" },
    {
      id: "qa1",
      role: "assistant",
      content: "",
      turnId: "u1",
      independentKind: "qa",
      qa: { question: "成片做多长?", answer: "45 秒", muted: false },
    },
    {
      id: "open-note",
      role: "assistant",
      content: "方向已确认：工作流实演、英文旁白、45 秒。我现在同步备料。",
      turnId: "u1",
      runId: "run-2",
      interim: true,
      displayRole: "stage_note",
    },
    {
      id: "a1",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-2",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "analyze_brand",
        kind: "read",
        status: "completed",
        key: "chat.activity.brandDone",
        at: "2026-11-26T18:10:00Z",
        duration_ms: 6000,
      },
    },
    {
      id: "mid-note-1",
      role: "assistant",
      content: "官网截图齐了，现在读积木参数。",
      turnId: "u1",
      runId: "run-2",
      interim: true,
      displayRole: "rail_note",
    },
    {
      id: "a2",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-2",
      activity: {
        activity_id: "c2",
        call_id: "c2",
        tool_name: "create_video",
        kind: "read",
        status: "completed",
        key: "chat.activity.videoCreateDone",
        at: "2026-11-26T18:10:10Z",
        duration_ms: 35000,
      },
    },
    {
      id: "final",
      role: "assistant",
      content: "成片已经交付完成。",
      turnId: "u1",
      runId: "run-2",
      displayRole: "prose",
      serverMessageId: "final",
    },
  ]

  const units = foldActivityUnits(buildConversationUnits(rows))
  // Opening stage_note stays visible outside the fold (never swallowed)
  expect(units.some((u) => u.kind === "message" && u.message.id === "open-note")).toBe(true)
  expect(units.some(u => u.kind === "message" && u.message.id === "mid-note-1")).toBe(true)
  expect(units.filter(u => u.kind === "activityFold").map(u => u.rowKey)).toEqual(["a1", "a2"])

  const pendingQaRows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "给官网做宣传片", turnId: "u1" },
    {
      id: "open1",
      role: "assistant",
      content: "我先采集官网内容。",
      turnId: "u1",
      runId: "run-1",
      interim: true,
      displayRole: "stage_note",
    },
    {
      id: "a1",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "prepare_video_materials",
        kind: "read",
        status: "completed",
        key: "chat.activity.viewWebPageDone",
        at: "2026-11-26T20:27:48Z",
        duration_ms: 48000,
      },
    },
    {
      id: "summary-rail",
      role: "assistant",
      content: "网站采集已完成，我核对了官网真实内容：OxValue 是受治理 AI 估值工作台。下面先确认几项。",
      turnId: "u1",
      runId: "run-1",
      interim: true,
      displayRole: "rail_note",
    },
  ]
  const rescuedUnits = foldActivityUnits(buildConversationUnits(pendingQaRows))
  expect(rescuedUnits.some((u) => u.kind === "message" && u.message.id === "summary-rail")).toBe(true)

  // Even AFTER the user submits QA and Run 2 starts live on the SAME turnId ("u1"),
  // the rescued pre-QA summary from frozen Run 1 must stay visible outside Run 1's fold!
  const afterQaSubmitRows: OverlayMessage[] = [
    ...pendingQaRows,
    {
      id: "qa-submitted",
      role: "assistant",
      content: "",
      turnId: "u1",
      independentKind: "qa",
      qa: { question: "制作偏好", answer: "产品工作流实演", muted: false },
    },
    {
      id: "run2-open",
      role: "assistant",
      content: "收到，方向确定。",
      turnId: "u1",
      runId: "run-2",
      interim: true,
      displayRole: "stage_note",
    },
  ]
  const liveAfterQaUnits = foldActivityUnits(buildConversationUnits(afterQaSubmitRows))
  expect(liveAfterQaUnits.some((u) => u.kind === "message" && u.message.id === "summary-rail")).toBe(true)
})

it("suppresses running export boilerplate so active export never shatters the work fold, and displays the delivered card with the closing note", () => {
  const runningExportRows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "制作宣传片", turnId: "u1" },
    {
      id: "a1",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "preview_range",
        kind: "read",
        status: "completed",
        key: "chat.activity.previewRangeDone",
      },
    },
    {
      id: "a2",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "c2",
        call_id: "c2",
        tool_name: "export_video",
        kind: "read",
        status: "active",
        call_state: "running",
        key: "chat.activity.exportVideo",
      },
    },
    {
      id: "job-export-running",
      role: "assistant",
      content: "正在渲染 MP4。",
      turnId: "u1",
      runId: "run-1",
      jobReceipt: {
        callId: "c2",
        operation: "export_video",
        status: "running",
      },
    },
  ]
  const units = foldActivityUnits(buildConversationUnits(runningExportRows))
  // Running export receipt must NEVER appear as a standalone prose message or close the fold
  expect(units.some((u) => u.kind === "message" && u.message.content.includes("正在渲染 MP4"))).toBe(false)
  const folds = units.filter((u) => u.kind === "activityFold")
  expect(folds).toHaveLength(1)
  expect(folds[0].openTail).toBe(true)
  expect(folds[0].liveActivity?.tool_name).toBe("export_video")

  // Running MediaJob receipts ("正在生成旁白。" / "正在生成音乐。" / "正在生成图片。")
  // must likewise NEVER leak as standalone prose or shatter the active work fold.
  const runningVoiceRows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "制作宣传片", turnId: "u1" },
    {
      id: "act-voice-1",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "cv1",
        call_id: "cv1",
        tool_name: "generate_voice",
        kind: "read",
        status: "active",
        call_state: "running",
        key: "chat.activity.recordVoice",
      },
    },
    {
      id: "job-voice-1",
      role: "assistant",
      content: "正在生成旁白。",
      turnId: "u1",
      runId: "run-1",
      jobReceipt: {
        callId: "cv1",
        operation: "generate_voice",
        role: "narration",
        status: "running",
      },
    },
    {
      id: "act-voice-2",
      role: "assistant",
      content: "",
      turnId: "u1",
      runId: "run-1",
      activity: {
        activity_id: "cv2",
        call_id: "cv2",
        tool_name: "generate_voice",
        kind: "read",
        status: "active",
        call_state: "running",
        key: "chat.activity.recordVoice",
      },
    },
    {
      id: "job-voice-2",
      role: "assistant",
      content: "正在生成旁白。",
      turnId: "u1",
      runId: "run-1",
      jobReceipt: {
        callId: "cv2",
        operation: "generate_voice",
        role: "narration",
        status: "running",
      },
    },
  ]
  const voiceUnits = foldActivityUnits(buildConversationUnits(runningVoiceRows))
  expect(voiceUnits.some((u) => u.kind === "message" && u.message.content.includes("正在生成旁白"))).toBe(false)
  const voiceFolds = voiceUnits.filter((u) => u.kind === "activityFold")
  expect(voiceFolds).toHaveLength(1)
  expect(voiceFolds[0].rows).toHaveLength(2)

  // The attachment has its own durable row, followed by the director’s closing note.
  const deliveredRows: OverlayMessage[] = [
    { id: "u2", role: "user", content: "制作宣传片", turnId: "u2" },
    {
      id: "del-1",
      serverMessageId: "del-1",
      role: "assistant",
      content: "",
      turnId: "u2",
      hydrated: true,
      outputRefs: ["out-1"],
    },
    {
      id: "final-1",
      serverMessageId: "final-1",
      role: "assistant",
      content: "成片做好了，右侧可以直接看。",
      turnId: "u2",
      hydrated: true,
      turnProse: true,
    },
  ]
  const rendered = render(
    <ChatConversation
      conversationUnits={foldActivityUnits(buildConversationUnits(deliveredRows))}
      chatOutputs={[
        {
          id: "out-1",
          project_id: "p1",
          type: "video",
          render_status: "completed",
          files: { video: "https://cdn.example.com/final.mp4" },
          payload: { duration_seconds: 45 },
          created_at: "2026-11-27T00:00:00Z",
        } as never,
      ]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy={false}
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set() }}
      liveWorkFoldKey={null}
      nowRow={null}
      bottomNowRow={null}
      activeTurnId={null}
      scrollerSendRef={{ current: null }}
    />,
  )
  expect(rendered.getByText("成片做好了，右侧可以直接看。")).toBeTruthy()
})

it("shows Thinking honestly during live_post_tool_thinking instead of snapping back to stale liveFocus", () => {
  const rows: OverlayMessage[] = [
    { id: "u1", role: "user", content: "制作宣传片", turnId: "u1" },
    {
      id: "act1",
      role: "assistant",
      content: "",
      turnId: "u1",
      activity: {
        activity_id: "c1",
        call_id: "c1",
        tool_name: "capture_web",
        kind: "read",
        key: "chat.activity.captureWebDone",
        status: "completed",
        duration_ms: 4000,
      },
    },
  ]
  const units = foldActivityUnits(buildConversationUnits(rows))
  const { container } = render(
    <ChatConversation
      conversationUnits={units}
      chatOutputs={[]}
      skillOptions={[]}
      openOutputViewer={vi.fn()}
      chatBusy
      onSuggestionClick={vi.fn()}
      onStructureVisible={vi.fn()}
      presentationRecovery={null}
      currentActivityRowKeysRef={{ current: new Set(["act1"]) }}
      liveWorkFoldKey="act1"
      liveMode="live_post_tool_thinking"
      liveFocus="正在编排 45 秒分镜与字幕"
      postToolThinkingStartedAtMs={Date.now() - 3000}
      nowRow={{ activity_id: "__think__", kind: "think", status: "active", key: null }}
      bottomNowRow={null}
      activeTurnId="u1"
      scrollerSendRef={{ current: null }}
    />,
  )
  const title = container.querySelector(".ui-thinkc__title")?.textContent ?? ""
  expect(title).toContain("chat.thinking")
  expect(title).not.toContain("正在编排 45 秒分镜与字幕")
})

it.each(["standalone marker", "folded marker"])("keeps only the actionable checkpoint beside a %s", (shape) => {
  const checkpoint: OverlayMessage = {
    id: "checkpoint", role: "assistant", content: "The step was interrupted.", turnId: "turn",
    meta: "error", failureCheckpoint: { retryable: true },
  }
  const marker: OverlayMessage = {
    id: "marker", role: "assistant", content: "", turnId: "turn",
    activity: { activity_id: "repair", kind: "repair", status: "failed", key: "chat.activity.repair", duration_ms: 2000 },
  }
  const options = props([user, checkpoint, marker], { onRetryCheckpoint: vi.fn() })
  if (shape === "folded marker") {
    options.conversationUnits = options.conversationUnits.map(slot => slot.kind !== "activity" ? slot : ({
      kind: "activityFold", rows: [], failure: slot.activity, trail: [], rowKey: slot.rowKey, turnId: slot.turnId,
      firstActivityAt: undefined, startedAtMs: null, endedAtMs: null,
      elapsedMs: 2000, openTail: false,
    }))
  }
  const { container, rerender } = render(<ChatConversation {...options} />)
  expect(screen.getByRole("button", { name: "chat.checkpoint.retry" })).toBeTruthy()
  expect(screen.queryByText("chat.activity.repair")).toBeNull()
  expect(screen.queryByText("chat.activityFold.worked")).toBeNull()

  rerender(<ChatConversation {...options} conversationUnits={[
    ...options.conversationUnits,
    { kind: "message", message: { id: "done", role: "assistant", turnId: "turn", content: "Your video is ready." } },
  ]} />)
  expect(screen.getByText("Your video is ready.")).toBeTruthy()
  expect(container.querySelector('[data-slot="failure-checkpoint-note"]')?.textContent).toBe("chat.checkpoint.continued")
  expect(container.querySelector('[data-slot="failure-checkpoint-card"]')).toBeNull()
  expect(screen.queryByText(checkpoint.content)).toBeNull()
  expect(screen.queryByRole("button", { name: "chat.checkpoint.retry" })).toBeNull()
})
