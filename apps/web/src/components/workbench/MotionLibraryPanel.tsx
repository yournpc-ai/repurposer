import { useEffect, useState } from "react"
import { Copy, MessageSquarePlus, Search, Sparkles } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Pagination } from "@/components/ui/pagination-clean"
import { Select } from "@/components/ui/select-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { apiFetch } from "@/lib/api"
import "@/styles/preset-motion-previews.css"
import { PresetLoading } from "./PresetLoading"
import { usePresetPagination } from "./usePresetPagination"
import { useOptionalWorkbench } from "./WorkbenchContext"

interface CuratedMotionPreset {
  id: string
  name: string
  name_zh: string
  category: string
  energy: string
  moods: string[]
  summary: string
  summary_zh: string
  default_duration_seconds: number | null
  properties: string[]
  use_for: string[]
  avoid: string[]
}

function MotionStage({ id, compact = false }: { id: string; compact?: boolean }) {
  return (
    <div
      className={
        compact
          ? "preset-stage flex h-14 w-full items-center justify-center"
          : "preset-stage flex h-24 w-full items-center justify-center"
      }
      aria-hidden="true"
    >
      <div className={`preset-motion-card preset-mp-${id}`}>
        <span>CLIP</span>
      </div>
    </div>
  )
}

export default function MotionLibraryPanel({
  view = "grid",
  hideToolbar = false,
  query: queryProp,
  category: categoryProp,
  onCategoriesChange,
  onCountChange,
  onUsePreset,
}: {
  view?: "grid" | "list"
  hideToolbar?: boolean
  query?: string
  category?: string
  onCategoriesChange?: (categories: { value: string; label: string }[]) => void
  onCountChange?: (count: number) => void
  onUsePreset?: (instruction: string) => void
}) {
  const { t, i18n } = useTranslation()
  const workbench = useOptionalWorkbench()
  const [rows, setRows] = useState<CuratedMotionPreset[]>([])
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading")
  const [retry, setRetry] = useState(0)
  const [innerCategory, setInnerCategory] = useState("")
  const [innerQuery, setInnerQuery] = useState("")
  const zh = i18n.language.startsWith("zh")

  const category = categoryProp ?? innerCategory
  const query = queryProp ?? innerQuery

  useEffect(() => {
    const abort = new AbortController()
    async function load() {
      setState("loading")
      const response = await apiFetch("/api/v1/catalog/motions?limit=20", {
        signal: abort.signal,
        toast: false,
      })
      if (!response.ok) throw Error("motions")
      const { items }: { items: CuratedMotionPreset[] } = await response.json()
      if (!abort.signal.aborted) {
        setRows(items)
        setState("ready")
      }
    }
    load().catch(() => {
      if (!abort.signal.aborted) setState("failed")
    })
    return () => abort.abort()
  }, [retry])

  const categoryLabel = (value: string) =>
    t(`visualGallery.motionCategories.${value}`, { defaultValue: value })
  const categories = [...new Set(rows.map((row) => row.category))]

  useEffect(() => {
    onCategoriesChange?.(categories.map((value) => ({ value, label: categoryLabel(value) })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, i18n.language])

  const needle = query.trim().toLowerCase()
  const filtered = rows.filter(
    (row) =>
      (!category || row.category === category) &&
      [
        row.name,
        row.name_zh,
        row.id,
        row.summary,
        row.summary_zh,
        ...row.moods,
        ...row.properties,
        categoryLabel(row.category),
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle),
  )

  useEffect(() => {
    if (state === "ready") onCountChange?.(filtered.length)
  }, [state, filtered.length, onCountChange])

  const pagination = usePresetPagination(filtered, 12)

  const buildInstruction = (row: CuratedMotionPreset, title: string) =>
    row.category === "speed_ramp"
      ? t("visualGallery.speedRampInstruction", { name: title, id: row.id })
      : t("visualGallery.motionInstruction", { name: title, id: row.id })

  const handleAction = (row: CuratedMotionPreset, title: string) => {
    const instruction = buildInstruction(row, title)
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

  const handleCopy = (row: CuratedMotionPreset, title: string) => {
    const instruction = buildInstruction(row, title)
    void navigator.clipboard?.writeText(instruction).then(() => {
      toast.success(t("common.copied"))
    })
  }

  function renderActions(row: CuratedMotionPreset, title: string) {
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
        ) : (
          <Button
            variant="secondary"
            size="sm"
            icon={<MessageSquarePlus size={13} />}
            onClick={() => handleAction(row, title)}
          >
            {t("soundLab.cite")}
          </Button>
        )}
        {!workbench && onUsePreset ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<Sparkles size={13} />}
            onClick={() => handleAction(row, title)}
          >
            {t("presetsPage.usePreset")}
          </Button>
        ) : null}
      </div>
    )
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label={t("visualGallery.motions")}>
      {!hideToolbar ? (
        <div className="flex shrink-0 items-center gap-2 px-3 py-3">
          <TextField
            size="sm"
            type="search"
            className="min-w-0 flex-1"
            prefix={<Search size={14} />}
            aria-label={t("visualGallery.search")}
            placeholder={t("visualGallery.search")}
            value={query}
            onChange={(e) => setInnerQuery(e.target.value)}
          />
          <Select
            size="sm"
            aria-label={t("soundLab.category")}
            value={category}
            onChange={setInnerCategory}
            options={[
              { value: "", label: t("visualGallery.all") },
              ...categories.map((value) => ({ value, label: categoryLabel(value) })),
            ]}
          />
        </div>
      ) : null}

      <div className={hideToolbar ? "min-h-0 flex-1" : "min-h-0 flex-1 overflow-y-auto px-3 pb-3 thin-scroll"}>
        {state === "ready" && filtered.length > 0 && view === "list" ? (
          <div className="ui-th-table-frame !w-full">
            <table className="ui-th-table ui-th-table--middle">
              <thead className="ui-th-table__head">
                <tr>
                  <th className="ui-th-table__th w-56">{t("presetsPage.colPreview")}</th>
                  <th className="ui-th-table__th">{t("presetsPage.colName")}</th>
                  <th className="ui-th-table__th">{t("presetsPage.colCategory")}</th>
                  <th className="ui-th-table__th">{t("presetsPage.colSummary")}</th>
                  <th className="ui-th-table__th text-right">{t("presetsPage.colActions")}</th>
                </tr>
              </thead>
              <tbody className="ui-th-table__body">
                {pagination.pageItems.map((row) => {
                  const title = (zh && row.name_zh) || row.name
                  const alternate = zh ? row.name : row.name_zh
                  const summary = (zh && row.summary_zh) || row.summary
                  return (
                    <tr key={row.id} className="ui-th-table__row preset-preview-host">
                      <td className="ui-th-table__td w-56">
                        <MotionStage id={row.id} compact />
                      </td>
                      <td className="ui-th-table__td">
                        <div className="font-medium text-foreground">{title}</div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                          {alternate && alternate !== title ? <span>{alternate}</span> : null}
                          <code className="text-[11px] opacity-80">{row.id}</code>
                        </div>
                      </td>
                      <td className="ui-th-table__td whitespace-nowrap">
                        <Badge size="sm">{categoryLabel(row.category)}</Badge>
                      </td>
                      <td className="ui-th-table__td max-w-sm text-xs text-muted-foreground">
                        <div>{summary}</div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {row.properties.map((prop) => (
                            <code
                              key={prop}
                              className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                            >
                              {prop}
                            </code>
                          ))}
                        </div>
                      </td>
                      <td className="ui-th-table__td whitespace-nowrap text-right">
                        {renderActions(row, title)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : state === "ready" && filtered.length > 0 ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
            {pagination.pageItems.map((row) => {
              const title = (zh && row.name_zh) || row.name
              const alternate = zh ? row.name : row.name_zh
              const summary = (zh && row.summary_zh) || row.summary
              return (
                <article
                  key={row.id}
                  aria-label={title}
                  className="preset-preview-host flex flex-col gap-3 rounded-xl border border-subtle bg-card p-3 text-foreground"
                >
                  <MotionStage id={row.id} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <Badge size="sm">{categoryLabel(row.category)}</Badge>
                      <code className="text-[11px] text-muted-foreground">{row.id}</code>
                    </div>
                    <h3 className="mt-1.5 text-sm font-semibold">{title}</h3>
                    {alternate && alternate !== title ? (
                      <p lang={zh ? "en" : "zh"} className="text-xs text-muted-foreground">
                        {alternate}
                      </p>
                    ) : null}
                    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                      {summary}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {row.properties.map((prop) => (
                        <code
                          key={prop}
                          className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        >
                          {prop}
                        </code>
                      ))}
                    </div>
                  </div>
                  <div className="mt-auto flex items-center justify-end gap-1.5 border-t border-subtle pt-2">
                    {renderActions(row, title)}
                  </div>
                </article>
              )
            })}
          </div>
        ) : null}

        {state === "ready" && pagination.total > 0 && (
          <Pagination
            className="mt-4"
            page={pagination.page}
            onPageChange={pagination.setPage}
            total={pagination.total}
            pageSize={pagination.pageSize}
            pageSizes={[12, 24]}
            onPageSizeChange={pagination.setPageSize}
          />
        )}

        {state === "loading" && <PresetLoading view={view} />}
        {state !== "loading" && (state === "failed" || !filtered.length) && (
          <div role="status" className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
            {t(state === "ready" ? "visualGallery.empty" : `visualGallery.${state}`)}
            {state === "failed" && (
              <Button size="sm" variant="ghost" onClick={() => setRetry((v) => v + 1)}>
                {t("soundLab.retry")}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
