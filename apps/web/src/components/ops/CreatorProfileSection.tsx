import { useEffect, useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { StudioSidePanelPortal } from "@/components/StudioSidePanelContext"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Checkbox } from "@/components/ui/checkbox-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { EmptyState } from "@/components/ui/empty-state-clean"
import { IconButton } from "@/components/ui/icon-button-clean"
import {
  Check,
  CheckCircle2,
  Lock,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  TriangleAlert,
  Type,
  User,
} from "@/components/ui/icons"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Switch } from "@/components/ui/switch-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import {
  SOCIAL_PLATFORM_CATALOG,
  parseTagsInput,
  type DesktopCreatorProfile,
  type DesktopOpsBridge,
  type SocialPlatformId,
} from "@/lib/opsTypes"
import { PlatformIcon } from "@/components/publish/PlatformIcon"
import { cn } from "@/lib/utils"

interface CreatorProfileSectionProps {
  ops: DesktopOpsBridge
  profiles: DesktopCreatorProfile[]
  activeProfileId: string | null
  onChanged: () => Promise<void> | void
}

interface ProfileFormState {
  id?: string
  name: string
  niche: string
  targetAudience: string
  toneRules: string
  ctaGoal: string
  keywordsText: string
  primaryPlatforms: SocialPlatformId[]
  isDefault: boolean
}

type GuardrailRuleId = "humanPublish" | "aiDisclosure" | "lengthLimit" | "noHype"
type ToggleableRuleId = Exclude<GuardrailRuleId, "humanPublish">
type GuardrailMode = "enforce" | "monitor"

interface GuardrailRuleSetting {
  on: boolean
  mode: GuardrailMode
}

type GuardrailSettingsMap = Record<ToggleableRuleId, GuardrailRuleSetting>

interface GuardrailIssue {
  id: string
  ruleId: ToggleableRuleId
  mode: GuardrailMode
  severity: "danger" | "warning"
  message: string
  match?: string
}

type SelectionState =
  | { kind: "rule"; id: GuardrailRuleId }
  | { kind: "profile"; id: string }

const GUARDRAILS_STORAGE_KEY = "rookie.ops.guardrails.v1"

const DEFAULT_GUARDRAILS: GuardrailSettingsMap = {
  aiDisclosure: { on: true, mode: "enforce" },
  lengthLimit: { on: true, mode: "enforce" },
  noHype: { on: true, mode: "enforce" },
}

const HYPE_PATTERN = /100%|绝对第一|全网最强|guaranteed|best ever|必火/gi
const AI_DISCLOSURE_PATTERN =
  /ai[\s-]*(generated|assisted|created|创作|生成|声明|标注)|aigc|人工智能/i

const DEFAULT_FORM: ProfileFormState = {
  name: "",
  niche: "",
  targetAudience: "",
  toneRules: "",
  ctaGoal: "",
  keywordsText: "",
  primaryPlatforms: ["xiaohongshu", "douyin", "youtube", "x"],
  isDefault: false,
}

const ROW_DIVIDER_CLASS =
  "relative rounded-[10px] transition-colors before:pointer-events-none before:absolute before:top-0 before:right-2.5 before:left-2.5 before:h-px before:bg-border before:transition-opacity first:before:hidden [&:hover]:before:opacity-0 [&[data-open=true]]:before:opacity-0 [&:hover+*]:before:opacity-0 [&[data-open=true]+*]:before:opacity-0"

const ICON_TILE_CLASS =
  "grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-background text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.12),0_1px_1.5px_rgba(0,0,0,0.35)]"

const ICON_TILE_LG_CLASS =
  "grid size-[26px] shrink-0 place-items-center rounded-[7px] bg-background text-muted-foreground shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),0_1px_1.5px_rgba(0,0,0,0.06)] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.12),0_1px_1.5px_rgba(0,0,0,0.35)]"

function parseStoredRule(
  raw: unknown,
  fallback: GuardrailRuleSetting,
): GuardrailRuleSetting {
  // Backward compatibility with legacy boolean flags
  if (typeof raw === "boolean") {
    return { on: raw, mode: "enforce" }
  }
  if (raw && typeof raw === "object") {
    const obj = raw as { on?: unknown; mode?: unknown }
    return {
      on: typeof obj.on === "boolean" ? obj.on : fallback.on,
      mode: obj.mode === "monitor" || obj.mode === "enforce" ? obj.mode : fallback.mode,
    }
  }
  return fallback
}

function loadGuardrails(): GuardrailSettingsMap {
  if (typeof window === "undefined") return DEFAULT_GUARDRAILS
  try {
    const raw = window.localStorage.getItem(GUARDRAILS_STORAGE_KEY)
    if (!raw) return DEFAULT_GUARDRAILS
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      aiDisclosure: parseStoredRule(parsed.aiDisclosure, DEFAULT_GUARDRAILS.aiDisclosure),
      lengthLimit: parseStoredRule(parsed.lengthLimit, DEFAULT_GUARDRAILS.lengthLimit),
      noHype: parseStoredRule(parsed.noHype, DEFAULT_GUARDRAILS.noHype),
    }
  } catch {
    return DEFAULT_GUARDRAILS
  }
}

function HighlightedMessage({
  message,
  match,
  severity,
  isMonitor,
}: {
  message: string
  match?: string
  severity: "danger" | "warning"
  isMonitor: boolean
}): ReactNode {
  if (!match) return message
  const idx = message.indexOf(match)
  if (idx < 0) return message
  return (
    <>
      {message.slice(0, idx)}
      <mark
        className={cn(
          "rounded-[3px] px-0.5 font-medium text-inherit",
          isMonitor
            ? "bg-foreground/[0.08]"
            : severity === "danger"
              ? "bg-red-500/15 text-red-700 dark:text-red-300"
              : "bg-amber-500/20 text-amber-800 dark:text-amber-200",
        )}
      >
        {match}
      </mark>
      {message.slice(idx + match.length)}
    </>
  )
}

export function CreatorProfileSection({
  ops,
  profiles,
  activeProfileId,
  onChanged,
}: CreatorProfileSectionProps) {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language.startsWith("zh")

  const [guardrails, setGuardrails] = useState<GuardrailSettingsMap>(() => loadGuardrails())
  const [testCopy, setTestCopy] = useState("")
  const [selection, setSelection] = useState<SelectionState>({
    kind: "rule",
    id: "humanPublish",
  })

  const [modalOpen, setModalOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [form, setForm] = useState<ProfileFormState>(DEFAULT_FORM)

  useEffect(() => {
    if (typeof window === "undefined") return
    try {
      window.localStorage.setItem(GUARDRAILS_STORAGE_KEY, JSON.stringify(guardrails))
    } catch {
      // ignore storage quota errors
    }
  }, [guardrails])

  const selectedProfile = useMemo(() => {
    if (selection.kind === "profile") {
      const matched = profiles.find((p) => p.id === selection.id)
      if (matched) return matched
    }
    if (activeProfileId) {
      const matched = profiles.find((p) => p.id === activeProfileId)
      if (matched) return matched
    }
    return profiles.find((p) => p.isDefault) ?? profiles[0] ?? null
  }, [activeProfileId, profiles, selection])

  const effectiveSelection: SelectionState = useMemo(() => {
    if (selection.kind === "rule") return selection
    if (profiles.some((p) => p.id === selection.id)) return selection
    return { kind: "rule", id: "humanPublish" }
  }, [profiles, selection])

  const rules = useMemo(
    () => [
      {
        id: "humanPublish" as const,
        locked: true,
        on: true,
        mode: "enforce" as GuardrailMode,
        name: t("ops.profiles.ruleHumanPublishName"),
        desc: t("ops.profiles.ruleHumanPublishDesc"),
        condition: isZh ? "任意平台点击最终发布 / 发送" : "Any final Publish / Send action",
        action: isZh ? "仅预填充内容，必须由本人点击发布" : "Pre-fill only — hold for manual click",
        icon: <Lock className="size-3.5 text-emerald-600 dark:text-emerald-400" />,
      },
      {
        id: "aiDisclosure" as const,
        locked: false,
        on: guardrails.aiDisclosure.on,
        mode: guardrails.aiDisclosure.mode,
        name: t("ops.profiles.ruleAiDisclosureName"),
        desc: t("ops.profiles.ruleAiDisclosureDesc"),
        condition: isZh ? "生成发布包且未包含 AI 辅助标注" : "Publish pack lacks AI-assisted label",
        action: isZh ? "自动启用标注并在检测中提示" : "Enable disclosure label & flag drafts",
        icon: <Sparkles className="size-3.5" />,
      },
      {
        id: "lengthLimit" as const,
        locked: false,
        on: guardrails.lengthLimit.on,
        mode: guardrails.lengthLimit.mode,
        name: t("ops.profiles.ruleLengthLimitName"),
        desc: t("ops.profiles.ruleLengthLimitDesc"),
        condition: isZh ? "首行标题超过平台字数上限" : "Title or copy exceeds channel cap",
        action: isZh ? "超出 16 / 20 / 30 / 280 字时提示" : "Flag caps (16 / 20 / 30 / 280 chars)",
        icon: <Type className="size-3.5" />,
      },
      {
        id: "noHype" as const,
        locked: false,
        on: guardrails.noHype.on,
        mode: guardrails.noHype.mode,
        name: t("ops.profiles.ruleNoHypeName"),
        desc: t("ops.profiles.ruleNoHypeDesc"),
        condition: isZh ? "出现绝对化承诺词（100%、必火等）" : "Matches hype claims (100%, guaranteed…)",
        action: isZh ? "标记夸张表述供发布前修改" : "Highlight exaggerated claims before publish",
        icon: (
          <TriangleAlert
            className={cn(
              "size-3.5",
              guardrails.noHype.on &&
                guardrails.noHype.mode === "enforce" &&
                "text-amber-600 dark:text-amber-400",
            )}
          />
        ),
      },
    ],
    [guardrails, isZh, t],
  )

  const selectedRule =
    effectiveSelection.kind === "rule"
      ? rules.find((r) => r.id === effectiveSelection.id) ?? rules[0]!
      : null

  const summary = useMemo(() => {
    const hardLock = 1
    let enforced = 0
    let monitor = 0
    let off = 0
    for (const key of ["aiDisclosure", "lengthLimit", "noHype"] as const) {
      const rule = guardrails[key]
      if (!rule.on) off += 1
      else if (rule.mode === "enforce") enforced += 1
      else monitor += 1
    }
    return {
      total: 4,
      active: hardLock + enforced + monitor,
      hardLock,
      enforced,
      monitor,
      off,
    }
  }, [guardrails])

  const guardrailIssues = useMemo<GuardrailIssue[]>(() => {
    const trimmed = testCopy.trim()
    if (!trimmed) return []
    const issues: GuardrailIssue[] = []
    const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? ""

    if (guardrails.lengthLimit.on) {
      const mode = guardrails.lengthLimit.mode
      if (firstLine.length > 16) {
        issues.push({
          id: "len-channels",
          ruleId: "lengthLimit",
          mode,
          severity: "warning",
          message: isZh
            ? `首行标题 ${firstLine.length} 字，超出视频号 16 字上限`
            : `First line is ${firstLine.length} chars (WeChat Channels cap: 16).`,
        })
      }
      if (firstLine.length > 20) {
        issues.push({
          id: "len-xhs",
          ruleId: "lengthLimit",
          mode,
          severity: "warning",
          message: isZh
            ? `首行标题 ${firstLine.length} 字，超出小红书 20 字上限`
            : `First line is ${firstLine.length} chars (Xiaohongshu cap: 20).`,
        })
      }
      if (firstLine.length > 30) {
        issues.push({
          id: "len-douyin",
          ruleId: "lengthLimit",
          mode,
          severity: "danger",
          message: isZh
            ? `首行标题 ${firstLine.length} 字，超出抖音 30 字上限`
            : `First line is ${firstLine.length} chars (Douyin cap: 30).`,
        })
      }
      if (trimmed.length > 280) {
        issues.push({
          id: "len-x",
          ruleId: "lengthLimit",
          mode,
          severity: "warning",
          message: isZh
            ? `全文 ${trimmed.length} 字，超出 X 280 字符上限`
            : `Full copy is ${trimmed.length} chars (X cap: 280).`,
        })
      }
    }

    if (guardrails.noHype.on) {
      const matches = Array.from(new Set(trimmed.match(HYPE_PATTERN) ?? []))
      if (matches.length > 0) {
        const joined = matches.join(isZh ? "、" : ", ")
        issues.push({
          id: "no-hype",
          ruleId: "noHype",
          mode: guardrails.noHype.mode,
          severity: "danger",
          match: matches[0],
          message: isZh
            ? `检测到夸张承诺词：${joined}`
            : `Exaggerated claim detected: ${joined}.`,
        })
      }
    }

    if (guardrails.aiDisclosure.on && !AI_DISCLOSURE_PATTERN.test(trimmed)) {
      issues.push({
        id: "ai-disclosure",
        ruleId: "aiDisclosure",
        mode: guardrails.aiDisclosure.mode,
        severity: "warning",
        message: isZh
          ? "未检测到 AI 辅助创作声明，建议在发布包中保留标注"
          : "No AI disclosure mention found — keep the AI-assisted label enabled before publishing.",
      })
    }

    return issues
  }, [guardrails, isZh, testCopy])

  const enforcedIssues = guardrailIssues.filter((i) => i.mode === "enforce")
  const hasEnforcedDanger = enforcedIssues.some((i) => i.severity === "danger")

  const updateRule = (id: ToggleableRuleId, patch: Partial<GuardrailRuleSetting>) => {
    setGuardrails((prev) => ({
      ...prev,
      [id]: { ...prev[id], ...patch },
    }))
  }

  const openCreateModal = () => {
    setForm({ ...DEFAULT_FORM, isDefault: profiles.length === 0 })
    setModalOpen(true)
  }

  const openEditModal = (profile: DesktopCreatorProfile) => {
    setForm({
      id: profile.id,
      name: profile.name,
      niche: profile.niche,
      targetAudience: profile.targetAudience,
      toneRules: profile.toneRules,
      ctaGoal: profile.ctaGoal,
      keywordsText: profile.keywords.join(", "),
      primaryPlatforms: [...profile.primaryPlatforms],
      isDefault: profile.isDefault,
    })
    setModalOpen(true)
  }

  const togglePlatform = (platformId: SocialPlatformId) => {
    setForm((prev) => ({
      ...prev,
      primaryPlatforms: prev.primaryPlatforms.includes(platformId)
        ? prev.primaryPlatforms.filter((id) => id !== platformId)
        : [...prev.primaryPlatforms, platformId],
    }))
  }

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error(t("ops.profiles.nameRequired"))
      return
    }
    setSaving(true)
    try {
      await ops.upsertProfile({
        id: form.id,
        name: form.name.trim(),
        niche: form.niche.trim(),
        targetAudience: form.targetAudience.trim(),
        toneRules: form.toneRules.trim(),
        ctaGoal: form.ctaGoal.trim(),
        keywords: parseTagsInput(form.keywordsText),
        primaryPlatforms: form.primaryPlatforms,
        isDefault: form.isDefault,
      })
      toast.success(t("ops.profiles.saved"))
      setModalOpen(false)
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setSaving(false)
    }
  }

  const handleSetDefault = async (profile: DesktopCreatorProfile) => {
    setBusyId(profile.id)
    try {
      await ops.setDefaultProfile(profile.id)
      toast.success(t("ops.profiles.defaultUpdated"))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setBusyId(null)
    }
  }

  const handleRemove = async (profile: DesktopCreatorProfile) => {
    if (profile.isBuiltin || profile.id === "preset-rookie-growth") {
      toast.error(t("ops.profiles.removeBuiltinBlocked"))
      return
    }
    setBusyId(profile.id)
    try {
      await ops.removeProfile(profile.id)
      toast.success(t("ops.profiles.removed"))
      await onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.requestFailed"))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Center Pane: Flat agent-guardrails screen (zero Card boxes) */}
      <div className="flex min-h-0 flex-1 flex-col gap-7 overflow-y-auto px-5 pt-4 pb-10">
        {/* 1. Guardrails Summary Bar (.ui-agd-sum) */}
        <section className="flex flex-col gap-4">
          <div className="grid gap-2.5 px-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                <h2 className="text-[13px] font-medium leading-5 text-foreground">
                  {t("ops.profiles.guardrailsTitle")}
                </h2>
                <span className="text-[13px] text-muted-foreground tabular-nums">
                  <strong className="font-medium text-foreground">
                    {summary.active}
                  </strong>
                  {" / "}
                  {summary.total} {isZh ? "条规则运行中" : "active"}
                </span>
              </div>
              <span className="text-[12px] text-muted-foreground">
                {t("ops.profiles.guardrailsDesc")}
              </span>
            </div>

            <div
              className="flex h-1.5 gap-[2px] overflow-hidden rounded-[3px] bg-foreground/[0.04]"
              aria-hidden="true"
            >
              <span
                className="min-w-[2px] rounded-[1.5px] bg-emerald-600/85 transition-all duration-500 dark:bg-emerald-400/85"
                style={{ flexGrow: summary.hardLock, flexBasis: 0 }}
              />
              {summary.enforced > 0 ? (
                <span
                  className="min-w-[2px] rounded-[1.5px] bg-foreground/[0.45] transition-all duration-500"
                  style={{ flexGrow: summary.enforced, flexBasis: 0 }}
                />
              ) : null}
              {summary.monitor > 0 ? (
                <span
                  className="min-w-[2px] rounded-[1.5px] bg-foreground/[0.16] transition-all duration-500"
                  style={{ flexGrow: summary.monitor, flexBasis: 0 }}
                />
              ) : null}
              {summary.off > 0 ? (
                <span
                  className="min-w-[2px] rounded-[1.5px] bg-foreground/[0.06] transition-all duration-500"
                  style={{ flexGrow: summary.off, flexBasis: 0 }}
                />
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-[2px] bg-emerald-600/85 dark:bg-emerald-400/85"
                />
                <span className="text-foreground tabular-nums">{summary.hardLock}</span>
                <span>{t("ops.profiles.guardrailsLocked")}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-[2px] bg-foreground/[0.45]"
                />
                <span className="text-foreground tabular-nums">{summary.enforced}</span>
                <span>{t("ops.profiles.guardrailsEnforced")}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-[2px] bg-foreground/[0.18]"
                />
                <span className="text-foreground tabular-nums">{summary.monitor}</span>
                <span>{t("ops.profiles.guardrailsMonitor")}</span>
              </span>
            </div>
          </div>

          {/* Flat Guardrails Rule Rows */}
          <div className="flex flex-col">
            <div
              aria-hidden="true"
              className="grid h-7 grid-cols-[minmax(0,1fr)_96px_92px_48px] items-center gap-3 px-2.5 text-[11.5px] text-muted-foreground/70"
            >
              <span>{isZh ? "规则" : "Rule"}</span>
              <span>{isZh ? "模式" : "Mode"}</span>
              <span>{isZh ? "状态" : "Status"}</span>
              <span className="text-right">{isZh ? "启用" : "On"}</span>
            </div>

            <div className="flex flex-col">
              {rules.map((rule) => {
                const isSelected =
                  effectiveSelection.kind === "rule" && effectiveSelection.id === rule.id
                return (
                  <div
                    key={rule.id}
                    role="button"
                    tabIndex={0}
                    data-open={isSelected || undefined}
                    aria-pressed={isSelected}
                    onClick={() => setSelection({ kind: "rule", id: rule.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        setSelection({ kind: "rule", id: rule.id })
                      }
                    }}
                    className={cn(
                      ROW_DIVIDER_CLASS,
                      "grid min-h-[56px] cursor-pointer grid-cols-[minmax(0,1fr)_96px_92px_48px] items-center gap-3 px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                      isSelected
                        ? "bg-foreground/[0.05]"
                        : "hover:bg-foreground/[0.03]",
                    )}
                  >
                    {/* Col 1: Icon tile + Name + Desc */}
                    <div
                      className={cn(
                        "flex min-w-0 items-center gap-2.5 transition-opacity",
                        !rule.on && "opacity-45",
                      )}
                    >
                      <span className={ICON_TILE_CLASS}>{rule.icon}</span>
                      <div className="grid min-w-0 gap-[1px]">
                        <span className="truncate text-[13px] font-medium leading-[18px] text-foreground">
                          {rule.name}
                        </span>
                        <span className="truncate text-[12px] leading-4 text-muted-foreground">
                          {rule.desc}
                        </span>
                      </div>
                    </div>

                    {/* Col 2: Mode pill */}
                    <div
                      className={cn(
                        "flex items-center transition-opacity",
                        !rule.on && "opacity-45",
                      )}
                    >
                      {rule.locked ? (
                        <span className="inline-flex h-5 items-center rounded-[6px] bg-emerald-500/12 px-1.5 text-[11.5px] font-medium whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                          {t("ops.profiles.guardrailsLocked")}
                        </span>
                      ) : rule.mode === "enforce" ? (
                        <span className="inline-flex h-5 items-center rounded-[6px] bg-foreground/[0.06] px-1.5 text-[11.5px] font-medium whitespace-nowrap text-foreground/85">
                          {t("ops.profiles.guardrailsEnforced")}
                        </span>
                      ) : (
                        <span className="inline-flex h-5 items-center rounded-[6px] px-1.5 text-[11.5px] font-medium whitespace-nowrap text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]">
                          {t("ops.profiles.guardrailsMonitor")}
                        </span>
                      )}
                    </div>

                    {/* Col 3: Status */}
                    <div
                      className={cn(
                        "flex items-center transition-opacity",
                        !rule.on && "opacity-45",
                      )}
                    >
                      {rule.locked ? (
                        <Badge tone="success" dot>
                          {isZh ? "锁定" : "Locked"}
                        </Badge>
                      ) : rule.on ? (
                        <span className="text-[12px] text-foreground/80">
                          {isZh ? "运行中" : "Active"}
                        </span>
                      ) : (
                        <span className="text-[12px] text-muted-foreground">
                          {isZh ? "已关闭" : "Off"}
                        </span>
                      )}
                    </div>

                    {/* Col 4: Switch */}
                    <div
                      className="flex items-center justify-end"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <Switch
                        size="sm"
                        aria-label={rule.name}
                        checked={rule.on}
                        disabled={rule.locked}
                        onChange={(e) => {
                          if (rule.id !== "humanPublish") {
                            updateRule(rule.id, { on: e.target.checked })
                          }
                        }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </section>

        {/* 2. Flat Creator Profiles Section */}
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3 px-2.5 pb-1">
            <div className="min-w-0">
              <h2 className="text-[13px] font-medium leading-5 text-foreground">
                {t("ops.profiles.title")}
              </h2>
              <p className="text-[12px] text-muted-foreground">
                {t("ops.profiles.desc")}
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus className="size-3.5" />}
              onClick={openCreateModal}
            >
              {t("ops.profiles.newProfile")}
            </Button>
          </div>

          {profiles.length === 0 ? (
            <EmptyState
              bare
              icon={<User className="size-6" />}
              title={t("ops.profiles.emptyTitle")}
              text={t("ops.profiles.emptyText")}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="size-3.5" />}
                  onClick={openCreateModal}
                >
                  {t("ops.profiles.newProfile")}
                </Button>
              }
            />
          ) : (
            <div className="flex flex-col">
              {profiles.map((profile) => {
                const isBuiltin = Boolean(
                  profile.isBuiltin || profile.id === "preset-rookie-growth",
                )
                const isSelected =
                  effectiveSelection.kind === "profile" &&
                  effectiveSelection.id === profile.id
                const metaLine = [profile.niche, profile.targetAudience]
                  .filter(Boolean)
                  .join(" · ")

                return (
                  <div
                    key={profile.id}
                    role="button"
                    tabIndex={0}
                    data-open={isSelected || undefined}
                    aria-pressed={isSelected}
                    onClick={() => setSelection({ kind: "profile", id: profile.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        setSelection({ kind: "profile", id: profile.id })
                      }
                    }}
                    className={cn(
                      ROW_DIVIDER_CLASS,
                      "flex min-h-[56px] cursor-pointer items-center justify-between gap-3 px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                      isSelected
                        ? "bg-foreground/[0.05]"
                        : "hover:bg-foreground/[0.03]",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className={ICON_TILE_CLASS}>
                        <User className="size-3.5" />
                      </span>
                      <div className="grid min-w-0 gap-[1px]">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium leading-[18px] text-foreground">
                            {profile.name}
                          </span>
                          {isBuiltin ? (
                            <Badge tone="neutral">{t("ops.profiles.builtinBadge")}</Badge>
                          ) : null}
                          {profile.isDefault ? (
                            <Badge tone="success" dot>
                              {t("ops.profiles.defaultBadge")}
                            </Badge>
                          ) : null}
                        </div>
                        {metaLine ? (
                          <span className="truncate text-[12px] leading-4 text-muted-foreground">
                            {metaLine}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="hidden shrink-0 items-center gap-1 sm:flex">
                      {profile.primaryPlatforms.slice(0, 3).map((pid) => (
                        <span
                          key={pid}
                          className="inline-flex h-5 items-center gap-1 rounded-[6px] bg-foreground/[0.045] px-1.5 text-[11px] text-muted-foreground"
                        >
                          <PlatformIcon platform={pid} className="size-3" />
                          <span>{t(`ops.platforms.${pid}`)}</span>
                        </span>
                      ))}
                      {profile.primaryPlatforms.length > 3 ? (
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {`+${profile.primaryPlatforms.length - 3}`}
                        </span>
                      ) : null}
                    </div>

                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      {!profile.isDefault ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={busyId === profile.id}
                          icon={<Check className="size-3.5" />}
                          onClick={() => void handleSetDefault(profile)}
                        >
                          {t("ops.profiles.setDefault")}
                        </Button>
                      ) : null}
                      <IconButton
                        variant="ghost"
                        size="sm"
                        icon={<Pencil className="size-3.5" />}
                        label={t("ops.profiles.editProfile")}
                        onClick={() => openEditModal(profile)}
                      />
                      {!isBuiltin ? (
                        <IconButton
                          variant="ghost"
                          size="sm"
                          disabled={busyId === profile.id}
                          icon={<Trash2 className="size-3.5" />}
                          label={t("common.delete")}
                          onClick={() => void handleRemove(profile)}
                        />
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </div>

      {/* Right Persistent Flat Sidebar (zero Card boxes) */}
      <StudioSidePanelPortal fallbackClassName="lg:w-[400px] xl:w-[430px]">
        <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-5 py-4">
          {/* Selected Rule Inspector */}
          {selectedRule ? (
            <div className="flex flex-col gap-5">
              <div className="flex items-start gap-2.5">
                <span className={cn(ICON_TILE_LG_CLASS, "mt-0.5")}>
                  {selectedRule.icon}
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <h2 className="text-[13px] font-medium leading-5 text-foreground">
                    {selectedRule.name}
                  </h2>
                  <p className="text-[12px] leading-4 text-muted-foreground">
                    {selectedRule.desc}
                  </p>
                </div>
                <div className="shrink-0 pt-0.5">
                  <Switch
                    size="sm"
                    aria-label={selectedRule.name}
                    checked={selectedRule.on}
                    disabled={selectedRule.locked}
                    onChange={(e) => {
                      if (selectedRule.id !== "humanPublish") {
                        updateRule(selectedRule.id, { on: e.target.checked })
                      }
                    }}
                  />
                </div>
              </div>

              <dl className="grid grid-cols-[76px_minmax(0,1fr)] items-start gap-y-2.5 text-[12.5px] leading-5">
                <dt className="text-muted-foreground">
                  {isZh ? "触发条件" : "Condition"}
                </dt>
                <dd className="text-foreground">{selectedRule.condition}</dd>

                <dt className="text-muted-foreground">
                  {isZh ? "执行动作" : "Action"}
                </dt>
                <dd className="text-foreground">{selectedRule.action}</dd>

                <dt className="pt-0.5 text-muted-foreground">
                  {isZh ? "运行模式" : "Mode"}
                </dt>
                <dd className="flex flex-col gap-1.5">
                  {selectedRule.locked ? (
                    <span className="inline-flex h-5 w-fit items-center rounded-[6px] bg-emerald-500/12 px-1.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                      {t("ops.profiles.guardrailsLocked")}
                    </span>
                  ) : (
                    <SegmentedControl<GuardrailMode>
                      size="sm"
                      variant="tray"
                      value={selectedRule.mode}
                      onChange={(nextMode) => {
                        if (selectedRule.id !== "humanPublish") {
                          updateRule(selectedRule.id, { mode: nextMode })
                        }
                      }}
                      options={[
                        {
                          value: "enforce",
                          label: t("ops.profiles.guardrailsEnforced"),
                        },
                        {
                          value: "monitor",
                          label: t("ops.profiles.guardrailsMonitor"),
                        },
                      ]}
                    />
                  )}
                </dd>
              </dl>
            </div>
          ) : selectedProfile ? (
            /* Selected Profile Inspector */
            <div className="flex flex-col gap-5">
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className={cn(ICON_TILE_LG_CLASS, "mt-0.5")}>
                    <User className="size-3.5" />
                  </span>
                  <div className="grid min-w-0 gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="truncate text-[13px] font-medium leading-5 text-foreground">
                        {selectedProfile.name}
                      </h2>
                      {selectedProfile.isDefault ? (
                        <Badge tone="success" dot>
                          {t("ops.profiles.defaultBadge")}
                        </Badge>
                      ) : null}
                    </div>
                    {selectedProfile.niche ? (
                      <span className="text-[12px] leading-4 text-muted-foreground">
                        {selectedProfile.niche}
                      </span>
                    ) : null}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Pencil className="size-3.5" />}
                  onClick={() => openEditModal(selectedProfile)}
                >
                  {t("ops.profiles.editProfile")}
                </Button>
              </div>

              <dl className="grid grid-cols-[76px_minmax(0,1fr)] items-start gap-y-2.5 text-[12.5px] leading-5">
                {selectedProfile.targetAudience ? (
                  <>
                    <dt className="text-muted-foreground">
                      {t("ops.profiles.audienceMeta")}
                    </dt>
                    <dd className="text-foreground">
                      {selectedProfile.targetAudience}
                    </dd>
                  </>
                ) : null}

                {selectedProfile.toneRules ? (
                  <>
                    <dt className="text-muted-foreground">
                      {t("ops.profiles.toneMeta")}
                    </dt>
                    <dd className="text-foreground">{selectedProfile.toneRules}</dd>
                  </>
                ) : null}

                {selectedProfile.ctaGoal ? (
                  <>
                    <dt className="text-muted-foreground">
                      {t("ops.profiles.ctaMeta")}
                    </dt>
                    <dd className="text-foreground">{selectedProfile.ctaGoal}</dd>
                  </>
                ) : null}

                {selectedProfile.keywords.length > 0 ? (
                  <>
                    <dt className="pt-0.5 text-muted-foreground">
                      {isZh ? "关键词" : "Keywords"}
                    </dt>
                    <dd className="flex flex-wrap gap-1.5">
                      {selectedProfile.keywords.map((kw) => (
                        <span
                          key={kw}
                          className="inline-flex h-5 items-center rounded-[6px] bg-foreground/[0.05] px-1.5 text-[11.5px] text-foreground/85"
                        >
                          {kw}
                        </span>
                      ))}
                    </dd>
                  </>
                ) : null}

                {selectedProfile.primaryPlatforms.length > 0 ? (
                  <>
                    <dt className="pt-0.5 text-muted-foreground">
                      {isZh ? "平台" : "Platforms"}
                    </dt>
                    <dd className="flex flex-wrap gap-1.5">
                      {selectedProfile.primaryPlatforms.map((pid) => (
                        <span
                          key={pid}
                          className="inline-flex h-5 items-center gap-1 rounded-[6px] bg-foreground/[0.05] px-1.5 text-[11.5px] text-foreground/85"
                        >
                          <PlatformIcon platform={pid} className="size-3" />
                          <span>{t(`ops.platforms.${pid}`)}</span>
                        </span>
                      ))}
                    </dd>
                  </>
                ) : null}
              </dl>

              {!selectedProfile.isDefault ? (
                <div className="flex justify-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busyId === selectedProfile.id}
                    icon={<Check className="size-3.5" />}
                    onClick={() => void handleSetDefault(selectedProfile)}
                  >
                    {t("ops.profiles.setDefault")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Live Copy Guardrail Tester (.ui-agd-test unified flat box) */}
          <section className="flex flex-col gap-2.5 border-t border-border pt-5">
            <div className="flex flex-col gap-0.5">
              <h3 className="text-[12px] font-medium leading-4 text-muted-foreground">
                {t("ops.profiles.testerTitle")}
              </h3>
              <p className="text-[11.5px] leading-4 text-muted-foreground/75">
                {t("ops.profiles.testerDesc")}
              </p>
            </div>

            <div className="overflow-hidden rounded-[10px] bg-background shadow-[0_0_0_0.5px_rgba(0,0,0,0.09),inset_0_0_0_1px_rgba(0,0,0,0.05)] transition-shadow focus-within:shadow-[0_0_0_0.5px_rgba(0,0,0,0.14),inset_0_0_0_1px_rgba(0,0,0,0.2)] dark:shadow-[0_0_0_0.5px_rgba(255,255,255,0.12)] dark:focus-within:shadow-[0_0_0_0.5px_rgba(255,255,255,0.22),inset_0_0_0_1px_rgba(255,255,255,0.2)]">
              <TextArea
                placeholder={t("ops.profiles.testerPlaceholder")}
                minRows={3}
                maxRows={8}
                value={testCopy}
                onChange={(e) => setTestCopy(e.target.value)}
                className="[&_.ui-tac__box]:rounded-none! [&_.ui-tac__box]:bg-transparent! [&_.ui-tac__box]:shadow-none!"
              />

              {testCopy.trim() ? (
                guardrailIssues.length === 0 ? (
                  <div
                    role="status"
                    className="flex items-center gap-2 border-t border-border/50 bg-emerald-500/[0.06] px-3 py-2 text-[12px] text-emerald-700 dark:text-emerald-400"
                  >
                    <CheckCircle2 className="size-3.5 shrink-0" />
                    <span className="font-medium">{t("ops.profiles.testerPass")}</span>
                  </div>
                ) : (
                  <div
                    role="status"
                    className={cn(
                      "flex flex-col gap-2 border-t border-border/50 px-3 py-2.5 text-[12px]",
                      hasEnforcedDanger
                        ? "bg-red-500/[0.06]"
                        : enforcedIssues.length > 0
                          ? "bg-amber-500/[0.08]"
                          : "bg-foreground/[0.03]",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <TriangleAlert
                        className={cn(
                          "size-3.5 shrink-0",
                          hasEnforcedDanger
                            ? "text-red-600 dark:text-red-400"
                            : enforcedIssues.length > 0
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-muted-foreground",
                        )}
                      />
                      <span
                        className={cn(
                          "font-medium",
                          hasEnforcedDanger
                            ? "text-red-700 dark:text-red-300"
                            : enforcedIssues.length > 0
                              ? "text-amber-800 dark:text-amber-200"
                              : "text-foreground/85",
                        )}
                      >
                        {t("ops.profiles.testerWarnings", {
                          count: guardrailIssues.length,
                        })}
                      </span>
                    </div>

                    <ul className="flex flex-col gap-1.5">
                      {guardrailIssues.map((issue) => {
                        const isMonitor = issue.mode === "monitor"
                        return (
                          <li
                            key={issue.id}
                            className="flex items-start justify-between gap-2 text-[12px] leading-snug text-foreground/90"
                          >
                            <span className="min-w-0">
                              <HighlightedMessage
                                message={issue.message}
                                match={issue.match}
                                severity={issue.severity}
                                isMonitor={isMonitor}
                              />
                            </span>
                            {isMonitor ? (
                              <span className="shrink-0 text-[10.5px] text-muted-foreground">
                                {t("ops.profiles.guardrailsMonitor")}
                              </span>
                            ) : null}
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )
              ) : null}
            </div>
          </section>
        </div>
      </StudioSidePanelPortal>

      <Dialog
        open={modalOpen}
        onOpenChange={setModalOpen}
        size="lg"
        title={
          form.id ? t("ops.profiles.modalEditTitle") : t("ops.profiles.modalCreateTitle")
        }
        description={t("ops.profiles.modalDesc")}
        closeLabel={t("common.close")}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setModalOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={() => void handleSave()}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label={t("ops.profiles.nameLabel")}
              placeholder={t("ops.profiles.namePlaceholder")}
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
            />
            <TextField
              label={t("ops.profiles.nicheLabel")}
              placeholder={t("ops.profiles.nichePlaceholder")}
              value={form.niche}
              onChange={(e) => setForm((p) => ({ ...p, niche: e.target.value }))}
            />
          </div>

          <TextField
            label={t("ops.profiles.audienceLabel")}
            placeholder={t("ops.profiles.audiencePlaceholder")}
            value={form.targetAudience}
            onChange={(e) => setForm((p) => ({ ...p, targetAudience: e.target.value }))}
          />

          <TextArea
            label={t("ops.profiles.toneLabel")}
            placeholder={t("ops.profiles.tonePlaceholder")}
            minRows={2}
            maxRows={5}
            value={form.toneRules}
            onChange={(e) => setForm((p) => ({ ...p, toneRules: e.target.value }))}
          />

          <TextField
            label={t("ops.profiles.ctaLabel")}
            placeholder={t("ops.profiles.ctaPlaceholder")}
            value={form.ctaGoal}
            onChange={(e) => setForm((p) => ({ ...p, ctaGoal: e.target.value }))}
          />

          <TextField
            label={t("ops.profiles.keywordsLabel")}
            placeholder={t("ops.profiles.keywordsPlaceholder")}
            hint={t("ops.profiles.keywordsHint")}
            value={form.keywordsText}
            onChange={(e) => setForm((p) => ({ ...p, keywordsText: e.target.value }))}
          />

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">
              {t("ops.profiles.platformsLabel")}
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SOCIAL_PLATFORM_CATALOG.map((platform) => (
                <Checkbox
                  key={platform.id}
                  variant="card"
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <PlatformIcon platform={platform.id} className="size-3.5" />
                      <span>{t(`ops.platforms.${platform.id}`)}</span>
                    </span>
                  }
                  checked={form.primaryPlatforms.includes(platform.id)}
                  onChange={() => togglePlatform(platform.id)}
                />
              ))}
            </div>
          </div>

          <Switch
            placement="end"
            label={t("ops.profiles.isDefaultLabel")}
            checked={form.isDefault}
            onChange={(e) => setForm((p) => ({ ...p, isDefault: e.target.checked }))}
          />
        </div>
      </Dialog>
    </div>
  )
}
