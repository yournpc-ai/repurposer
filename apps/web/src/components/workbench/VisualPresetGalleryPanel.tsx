import { PresetLoading } from "./PresetLoading"
import { useEffect, useRef, useState } from "react"
import { useReducedMotion } from "motion/react"
import { Copy, MessageSquarePlus, Play, Search, Sparkles } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { getSoundRecipe } from "@repurposer/sound-engine"
import { Thumbnail } from "@remotion/player"
import { Video } from "@repurposer/video-remotion"
import type { VideoSpec } from "@repurposer/video-spec"

import MotionPresetPlayer from "@/components/chat/video/MotionPresetPlayer"
import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Select } from "@/components/ui/select-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import { useOptionalWorkbench } from "./WorkbenchContext"

type VisualKind = "block" | "text_preset" | "color_grade"

interface VisualPreset {
  id: string
  name: string
  name_zh: string | null
  category: string
  summary: string
  recommended_sfx?: string[]
  preview_duration_s: number
  preview_spec: VideoSpec | null
}

function LivePreview({ spec, title, autoPlay, focus, initialFrame }: {
  spec: VideoSpec
  title: string
  autoPlay: boolean
  focus: boolean
  initialFrame: number
}) {
  const host = useRef<HTMLDivElement>(null)
  const { t } = useTranslation()
  useEffect(() => {
    // The shared player exposes its transport through this play/pause button.
    const control = host.current?.querySelector<HTMLButtonElement>(":scope > button")
    if (focus && document.activeElement === document.body) control?.focus({ preventScroll: true })
    if (autoPlay && control?.ariaLabel === t("chat.candidates.playPreset", { title })) control.click()
  }, [autoPlay, focus, t, title])
  return <div ref={host} className="relative w-full">
    <MotionPresetPlayer spec={spec} title={title} initialFrame={initialFrame} />
  </div>
}

export default function VisualPresetGalleryPanel({
  kind,
  view = "grid",
  hideToolbar = false,
  hideEmpty = false,
  query: queryProp,
  category: categoryProp,
  onCategoriesChange,
  onCountChange,
  onUsePreset,
}: {
  kind: VisualKind
  /** "grid" = cards with live hover preview; "list" = official Clean table layout. */
  view?: "grid" | "list"
  /** Hide built-in search/category bar when hosted inside /presets's shared toolbar. */
  hideToolbar?: boolean
  /** Suppress empty-state banner when composed inside a multi-section page. */
  hideEmpty?: boolean
  query?: string
  category?: string
  onCategoriesChange?: (categories: { value: string; label: string }[]) => void
  onCountChange?: (count: number) => void
  /** Optional handler in standalone /presets page (e.g. jump to /home with prefilled prompt). */
  onUsePreset?: (instruction: string) => void
}) {
  const { t, i18n } = useTranslation()
  const workbench = useOptionalWorkbench()
  const showActions = Boolean(workbench || onUsePreset)
  const reducedMotion = useReducedMotion()
  const [rows, setRows] = useState<VisualPreset[]>([])
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading")
  const [retry, setRetry] = useState(0)
  const [innerCategory, setInnerCategory] = useState("")
  const [innerQuery, setInnerQuery] = useState("")
  const [hovered, setHovered] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const zh = i18n.language.startsWith("zh")

  const category = categoryProp ?? innerCategory
  const query = queryProp ?? innerQuery

  useEffect(() => {
    const abort = new AbortController()
    const path = kind === "block" ? "blocks" : kind === "color_grade" ? "color-grades" : "text-presets"
    async function load() {
      setState("loading")
      const collected: VisualPreset[] = []
      for (let offset = 0; !abort.signal.aborted; offset += 20) {
        const response = await apiFetch(`/api/v1/catalog/${path}?limit=20&offset=${offset}`,
          { signal: abort.signal, toast: false })
        if (!response.ok) throw Error("catalog")
        const { items }: { items: VisualPreset[] } = await response.json()
        collected.push(...items)
        if (items.length < 20) break
      }
      if (!abort.signal.aborted) {
        setRows(collected)
        setState("ready")
      }
    }
    load().catch(() => { if (!abort.signal.aborted) setState("failed") })
    return () => abort.abort()
  }, [kind, retry])

  const categoryLabel = (value: string) => t(`visualGallery.categories.${value}`, { defaultValue: value })
  const categories = [...new Set(rows.map(row => row.category))].sort()

  useEffect(() => {
    onCategoriesChange?.(categories.map((value) => ({ value, label: categoryLabel(value) })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, i18n.language])

  const needle = query.trim().toLowerCase()
  const filtered = rows.filter(row => (!category || row.category === category) &&
    [row.name, row.name_zh, row.id, row.summary, categoryLabel(row.category),
      t(`visualGallery.summaries.${row.id}`, { defaultValue: row.summary })]
      .join(" ").toLowerCase().includes(needle))

  useEffect(() => {
    if (state === "ready") onCountChange?.(filtered.length)
  }, [state, filtered.length, onCountChange])

  const active = reducedMotion ? selected : hovered ?? selected
  function renderPreview(row: VisualPreset, title: string) {
    const spec = row.preview_spec
    if (!spec || !(spec.width > 0 && spec.height > 0 && spec.duration_frames > 0)) {
      return <span className="p-1 text-xs text-muted-foreground">
        {view === "list" ? "—" : t("chat.candidates.presetUnavailable")}
      </span>
    }

    const posterFrame = Math.floor(spec.duration_frames * (kind === "block" ? 0.75 : 0.5))
    if (active === row.id) {
      return <LivePreview spec={spec} title={title} initialFrame={posterFrame} autoPlay={!reducedMotion || selected === row.id} focus={selected === row.id} />
    }

    return <button type="button" onClick={() => setSelected(row.id)}
      aria-label={t("chat.candidates.playPreset", { title })}
      className="absolute inset-0 grid place-items-center focus-visible:outline-2 focus-visible:-outline-offset-2">
      <Thumbnail component={Video} inputProps={{ spec }} frameToDisplay={posterFrame}
        durationInFrames={spec.duration_frames} fps={spec.fps.num / spec.fps.den}
        compositionWidth={spec.width} compositionHeight={spec.height} style={{ width: "100%" }}
        errorFallback={() => <span>{t("chat.candidates.presetUnavailable")}</span>} />
      <span className="absolute right-2 bottom-2 grid size-8 place-items-center rounded-full border border-subtle bg-card text-foreground">
        <Play size={14} />
      </span>
    </button>
  }

  const handleAction = (row: VisualPreset, title: string) => {
    const key =
      kind === "block"
        ? "visualGallery.blockInstruction"
        : kind === "color_grade"
          ? "visualGallery.colorGradeInstruction"
          : "visualGallery.textInstruction"
    const instruction = t(key, { name: title, id: row.id })
    if (workbench) {
      if (workbench.citeText(instruction + " ")) toast.success(t("soundLab.cited"))
      else toast.error(t("visualGallery.citeFailed"))
      return
    }
    if (onUsePreset) {
      onUsePreset(instruction)
      return
    }
    void navigator.clipboard?.writeText(instruction).then(() => {
      toast.success(t("common.copied"))
    })
  }

  const handleCopy = (row: VisualPreset, title: string) => {
    const key =
      kind === "block"
        ? "visualGallery.blockInstruction"
        : kind === "color_grade"
          ? "visualGallery.colorGradeInstruction"
          : "visualGallery.textInstruction"
    const instruction = t(key, { name: title, id: row.id })
    void navigator.clipboard?.writeText(instruction).then(() => {
      toast.success(t("common.copied"))
    })
  }

  function renderActions(row: VisualPreset, title: string) {
    return (
      <div className="inline-flex items-center justify-end gap-1.5">
        {!workbench ? (
          <Button
            variant="ghost"
            size="sm"
            icon={<Copy size={13} />}
            onClick={() => handleCopy(row, title)}
          >
            {t("common.copy")}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          icon={workbench ? <MessageSquarePlus size={13} /> : <Sparkles size={13} />}
          onClick={() => handleAction(row, title)}
        >
          {workbench ? t("soundLab.cite") : t("presetsPage.usePreset")}
        </Button>
      </div>
    )
  }

  if (hideEmpty && state === "ready" && filtered.length === 0) return null

  const sectionLabel = t(
    kind === "block"
      ? "visualGallery.blocks"
      : kind === "color_grade"
        ? "visualGallery.colorGrades"
        : "visualGallery.text",
  )

  return <section className="flex min-h-0 flex-1 flex-col" aria-label={sectionLabel}>
    {!hideToolbar ? (
      <div className="flex shrink-0 items-center gap-2 px-3 py-3">
        <TextField size="sm" type="search" className="min-w-0 flex-1" prefix={<Search size={14} />}
          aria-label={t("visualGallery.search")} placeholder={t("visualGallery.search")}
          value={query} onChange={e => setInnerQuery(e.target.value)} />
        <Select size="sm" aria-label={t("soundLab.category")} value={category} onChange={setInnerCategory}
          options={[{ value: "", label: t("visualGallery.all") },
            ...categories.map(value => ({ value, label: categoryLabel(value) }))]} />
      </div>
    ) : null}
    <div className={hideToolbar ? "min-h-0 flex-1" : "min-h-0 flex-1 overflow-y-auto px-3 pb-3 thin-scroll"}>
      {state === "ready" && filtered.length > 0 && view === "list" ? (
        <div className="ui-th-table-frame !w-full">
          <table className="ui-th-table ui-th-table--middle">
            <thead className="ui-th-table__head">
              <tr>
                <th className="ui-th-table__th w-52">{t("presetsPage.colPreview")}</th>
                <th className="ui-th-table__th">{t("presetsPage.colName")}</th>
                <th className="ui-th-table__th">{t("presetsPage.colCategory")}</th>
                <th className="ui-th-table__th">{t("presetsPage.colSummary")}</th>
                <th className="ui-th-table__th">{t("presetsPage.colSound")}</th>
                {showActions && <th className="ui-th-table__th text-right">{t("presetsPage.colActions")}</th>}
              </tr>
            </thead>
            <tbody className="ui-th-table__body">
              {filtered.map((row) => {
                const title = (zh && row.name_zh) || row.name
                const alternate = zh ? row.name : row.name_zh
                const sounds = row.recommended_sfx?.map(id => {
                  const recipe = getSoundRecipe(id.replace(/^dsp_/, ""))
                  return (zh ? recipe?.name_zh : recipe?.name) || id
                })
                return (
                  <tr
                    key={row.id}
                    className="ui-th-table__row"
                    onMouseEnter={() => setHovered(row.id)}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <td className="ui-th-table__td w-52">
                      <div className="relative grid aspect-video w-48 place-items-center overflow-hidden rounded-md bg-muted">
                        {renderPreview(row, title)}
                      </div>
                    </td>
                    <td className="ui-th-table__td">
                      <div className="font-medium text-foreground">{title}</div>
                      {alternate && alternate !== title ? (
                        <div lang={zh ? "en" : "zh"} className="mt-0.5 text-xs font-normal text-muted-foreground">
                          {alternate}
                        </div>
                      ) : null}
                    </td>
                    <td className="ui-th-table__td">
                      <Badge size="sm">{categoryLabel(row.category)}</Badge>
                    </td>
                    <td className="ui-th-table__td max-w-sm text-xs text-muted-foreground">
                      {t(`visualGallery.summaries.${row.id}`, { defaultValue: row.summary })}
                    </td>
                    <td className="ui-th-table__td text-xs text-muted-foreground">
                      {sounds?.length ? sounds.join(zh ? "、" : ", ") : "—"}
                    </td>
                    {showActions && (
                      <td className="ui-th-table__td whitespace-nowrap text-right">{renderActions(row, title)}</td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : state === "ready" && filtered.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
          {filtered.map(row => {
            const title = (zh && row.name_zh) || row.name
            const alternate = zh ? row.name : row.name_zh
            const sounds = row.recommended_sfx?.map(id => {
              const recipe = getSoundRecipe(id.replace(/^dsp_/, ""))
              return (zh ? recipe?.name_zh : recipe?.name) || id
            })
            return <article key={row.id} aria-label={title}
              onMouseEnter={() => setHovered(row.id)} onMouseLeave={() => setHovered(null)}
              className="flex flex-col gap-3 rounded-xl border border-subtle bg-card p-3 text-foreground">
              <div className="flex flex-col gap-3">
                <div className="relative grid aspect-video w-full place-items-center overflow-hidden rounded-md bg-muted">
                  {renderPreview(row, title)}
                </div>
                <div className="min-w-0 flex-1">
                  <Badge size="sm">{categoryLabel(row.category)}</Badge>
                  <h3 className="mt-1 text-sm font-semibold">{title}</h3>
                  {alternate && alternate !== title && <p lang={zh ? "en" : "zh"} className="text-xs text-muted-foreground">{alternate}</p>}
                  <p className="mt-2 text-xs leading-relaxed">{t(`visualGallery.summaries.${row.id}`, { defaultValue: row.summary })}</p>
                </div>
              </div>
              {(showActions || Boolean(sounds?.length)) && (
                <div className="mt-auto flex items-center justify-between gap-2 border-t border-subtle pt-2">
                  <span className="min-w-0 text-xs text-muted-foreground">
                    {sounds?.length ? t("visualGallery.sound", { name: sounds.join(zh ? "、" : ", ") }) : null}
                  </span>
                  {showActions && renderActions(row, title)}
                </div>
              )}
            </article>
          })}
        </div>
      ) : null}
      {state === "loading" && <PresetLoading view={view} />}
      {state !== "loading" && (state === "failed" || !filtered.length) && <div role="status" className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
        {t(state === "ready" ? "visualGallery.empty" : `visualGallery.${state}`)}
        {state === "failed" && <Button size="sm" variant="ghost" onClick={() => setRetry(v => v + 1)}>{t("soundLab.retry")}</Button>}
      </div>}
    </div>
  </section>
}
