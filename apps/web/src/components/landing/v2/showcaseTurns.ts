import type { ActionRun, Turn } from "@/components/chat/store/threadReducer"
import type { Locale } from "./copy"
import type { projects } from "./showcaseProjects"

const tools = {
  en: {
    plan: "Planning the opening sequence", preview: "Checking the revised opening",
    proposal: "Reviewed the material and planned the opening", revision: "Reframed and checked the first shot",
  },
  zh: {
    plan: "编排开场镜头", preview: "回看修改后的开场",
    proposal: "已看完素材并编排开场", revision: "已调整取景并回看第一镜",
  },
}

type Project = (typeof projects)[number]

/** Already completed, local examples. The video is the only playback clock. */
function buildTurn(project: Project, locale: Locale, revision: boolean): Turn {
  const direction = project.copy[locale]
  const copy = tools[locale]
  const id = project.slug + (revision ? "-revision" : "-proposal")
  const calls = revision
    ? [[direction.adjust, direction.closeUp], [copy.preview, direction.middle]]
    : [[direction.inspect, direction.observation], [copy.plan, direction.opening]]
  const run: ActionRun = {
    kind: "action_run",
    id: id + "-tools",
    status: "done",
    started_at_ms: 450,
    elapsed_ms: 2200,
    summary: revision ? copy.revision : copy.proposal,
    active_label: calls[1][0],
    calls: calls.map(([label, receipt], index) => ({
      id: id + "-" + index,
      label,
      status: "done",
      receipt,
      duration_ms: 1100,
    })),
  }
  return {
    turn_id: id,
    run_id: id,
    seq: 4,
    user: { at: 0, text: revision ? direction.reply : direction.brief },
    status: "completed",
    work: { collapsed: true, started_at_ms: 0, elapsed_ms: 2650, items: [run] },
    final_reply: {
      message_id: id + "-answer",
      role: "final",
      text: revision ? direction.response : direction.observation + "\n\n" + direction.pitch,
    },
  }
}

export function showcaseTurns(project: Project, locale: Locale) {
  return [buildTurn(project, locale, false), buildTurn(project, locale, true)]
}
