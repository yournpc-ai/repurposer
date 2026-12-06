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
import { PresetLoading } from "./PresetLoading"
import { usePresetPagination } from "./usePresetPagination"
import { useOptionalWorkbench } from "./WorkbenchContext"

interface CuratedColorGrade {
  id: string
  name: string
  name_zh: string
  category: string
  moods: string[]
  energy: string
  summary: string
  use_for: string[]
  avoid: string[]
}

const GRADE_PREVIEW_LOOKS: Record<string, { filter: string; tint: string; vignette: number }> = {
  fuji_classic: {
    filter: "brightness(1.03) contrast(1.11) saturate(0.92) hue-rotate(8deg)",
    tint: "linear-gradient(135deg, rgba(16, 185, 129, 0.16), rgba(14, 165, 233, 0.12))",
    vignette: 0.22,
  },
  kodak_warm: {
    filter: "brightness(1.05) contrast(1.09) saturate(1.12) sepia(0.2)",
    tint: "linear-gradient(135deg, rgba(245, 158, 11, 0.22), rgba(234, 88, 12, 0.12))",
    vignette: 0.24,
  },
  cinema_teal_orange: {
    filter: "brightness(0.97) contrast(1.22) saturate(1.14)",
    tint: "linear-gradient(135deg, rgba(13, 148, 136, 0.28), rgba(249, 115, 22, 0.24))",
    vignette: 0.36,
  },
  soft_pastel: {
    filter: "brightness(1.12) contrast(0.88) saturate(0.86)",
    tint: "linear-gradient(135deg, rgba(251, 207, 232, 0.22), rgba(254, 243, 199, 0.22))",
    vignette: 0.1,
  },
  editorial_mono: {
    filter: "brightness(1.02) contrast(1.32) saturate(0)",
    tint: "linear-gradient(135deg, rgba(255, 255, 255, 0.06), rgba(0, 0, 0, 0.18))",
    vignette: 0.3,
  },
  moody_forest: {
    filter: "brightness(0.9) contrast(1.18) saturate(0.76) hue-rotate(14deg)",
    tint: "linear-gradient(135deg, rgba(6, 78, 59, 0.32), rgba(15, 23, 42, 0.28))",
    vignette: 0.42,
  },
  clean_studio: {
    filter: "brightness(1.05) contrast(1.06) saturate(1.06)",
    tint: "linear-gradient(135deg, rgba(255, 255, 255, 0.08), rgba(226, 232, 240, 0.05))",
    vignette: 0.05,
  },
  golden_hour: {
    filter: "brightness(1.07) contrast(1.14) saturate(1.22) sepia(0.28)",
    tint: "linear-gradient(135deg, rgba(251, 191, 36, 0.28), rgba(244, 63, 94, 0.18))",
    vignette: 0.26,
  },
  vintage_vhs: {
    filter: "brightness(0.98) contrast(0.92) saturate(0.74) sepia(0.22)",
    tint: "linear-gradient(135deg, rgba(217, 119, 6, 0.2), rgba(109, 40, 217, 0.16))",
    vignette: 0.45,
  },
  cyber_neon: {
    filter: "brightness(0.95) contrast(1.3) saturate(1.42) hue-rotate(-14deg)",
    tint: "linear-gradient(135deg, rgba(6, 182, 212, 0.3), rgba(217, 70, 239, 0.28))",
    vignette: 0.34,
  },
}

function ColorGradeSwatch({ id, compact = false }: { id: string; compact?: boolean }) {
  const look = GRADE_PREVIEW_LOOKS[id] ?? { filter: "none", tint: "none", vignette: 0 }
  return (
    <div
      className={
        compact
          ? "group/swatch relative h-14 w-full overflow-hidden rounded-md border border-subtle bg-[#12161d]"
          : "group/swatch relative h-24 w-full overflow-hidden rounded-md border border-subtle bg-[#12161d]"
      }
      aria-hidden="true"
    >
      {/* Synthetic studio horizon scene graded live via CSS filter; hover reveals ungraded split */}
      <div
        className="absolute inset-0 transition-[filter] duration-300"
        style={{
          background:
            "radial-gradient(circle at 72% 28%, #f8d29c 0%, #c07a5a 28%, #3c546e 62%, #131b26 100%)",
          filter: look.filter,
        }}
      />
      <div
        className="absolute inset-x-0 bottom-0 h-[38%]"
        style={{
          background: "linear-gradient(180deg, rgba(12,16,24,0.18) 0%, rgba(10,14,20,0.82) 100%)",
          filter: look.filter,
        }}
      />
      <div className="absolute inset-0 mix-blend-screen" style={{ background: look.tint }} />
      {look.vignette > 0 ? (
        <div
          className="absolute inset-0"
          style={{
            background: "radial-gradient(ellipse at center, transparent 42%, #000 100%)",
            opacity: look.vignette,
          }}
        />
      ) : null}
      <div className="absolute bottom-1.5 left-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium tracking-wider text-white/85 backdrop-blur-xs">
        LUT
      </div>
    </div>
  )
}

export default function ColorGradeLibraryPanel({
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
  const [rows, setRows] = useState<CuratedColorGrade[]>([])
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
      const response = await apiFetch("/api/v1/catalog/color-grades?limit=20", {
        signal: abort.signal,
        toast: false,
      })
      if (!response.ok) throw Error("color-grades")
      const { items }: { items: CuratedColorGrade[] } = await response.json()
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
    t(`visualGallery.colorGradeCategories.${value}`, { defaultValue: value })
  const categories = [...new Set(rows.map((row) => row.category))]

  useEffect(() => {
    onCategoriesChange?.(categories.map((value) => ({ value, label: categoryLabel(value) })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, i18n.language])

  const needle = query.trim().toLowerCase()
  const filtered = rows.filter(
    (row) =>
      (!category || row.category === category) &&
      [row.name, row.name_zh, row.id, row.summary, ...row.moods, categoryLabel(row.category)]
        .join(" ")
        .toLowerCase()
        .includes(needle),
  )

  useEffect(() => {
    if (state === "ready") onCountChange?.(filtered.length)
  }, [state, filtered.length, onCountChange])

  const pagination = usePresetPagination(filtered, 12)

  const buildInstruction = (row: CuratedColorGrade, title: string) =>
    t("visualGallery.colorGradeInstruction", { name: title, id: row.id })

  const handleAction = (row: CuratedColorGrade, title: string) => {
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

  const handleCopy = (row: CuratedColorGrade, title: string) => {
    const instruction = buildInstruction(row, title)
    void navigator.clipboard?.writeText(instruction).then(() => {
      toast.success(t("common.copied"))
    })
  }

  function renderActions(row: CuratedColorGrade, title: string) {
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
    <section className="flex min-h-0 flex-1 flex-col" aria-label={t("visualGallery.colorGrades")}>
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
                  return (
                    <tr key={row.id} className="ui-th-table__row">
                      <td className="ui-th-table__td w-56">
                        <ColorGradeSwatch id={row.id} compact />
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
                        {row.summary}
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
              return (
                <article
                  key={row.id}
                  aria-label={title}
                  className="flex flex-col gap-3 rounded-xl border border-subtle bg-card p-3 text-foreground"
                >
                  <ColorGradeSwatch id={row.id} />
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
                      {row.summary}
                    </p>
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
