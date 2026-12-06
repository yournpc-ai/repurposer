import { useEffect, useState, type CSSProperties } from "react"
import { TEXT_STYLE_PRESETS } from "@rookie/video-spec"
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

interface CuratedTextStyle {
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

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "")
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function isDarkInk(hex: string): boolean {
  const clean = hex.replace("#", "")
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return 0.299 * r + 0.587 * g + 0.114 * b < 110
}

function TextStylePreview({
  id,
  zh,
  compact = false,
}: {
  id: string
  zh: boolean
  compact?: boolean
}) {
  const token = TEXT_STYLE_PRESETS[id as keyof typeof TEXT_STYLE_PRESETS]
  const lightCanvas = token ? !token.background && isDarkInk(token.color) : false

  const textStyle: CSSProperties = token
    ? {
        color: token.color,
        fontWeight: token.weight,
        textTransform: token.text_transform,
        backgroundColor: token.background ? hexToRgba(token.background, token.background_opacity) : undefined,
        padding: token.background
          ? `${Math.max(3, Math.round(token.background_padding[1] * 0.45))}px ${Math.max(8, Math.round(token.background_padding[0] * 0.45))}px`
          : undefined,
        borderRadius: token.background ? `${Math.round(token.background_radius * 0.65)}px` : undefined,
        border: token.border ? `${token.border.width}px solid ${token.border.color}` : undefined,
        textShadow: token.shadow
          ? `${token.shadow.offset[0]}px ${token.shadow.offset[1]}px ${token.shadow.blur}px ${token.shadow.color}`
          : undefined,
      }
    : {}

  const samplePrimary = zh ? "高光剪辑瞬间" : "Headline Cut"
  const sampleSecondary = zh ? "Bilingual Rhythm" : "Subtitle rhythm"

  return (
    <div
      className={
        compact
          ? "flex h-14 w-full items-center justify-center overflow-hidden rounded-md border border-subtle px-3"
          : "flex h-24 w-full flex-col items-center justify-center overflow-hidden rounded-md border border-subtle px-4 text-center"
      }
      style={{
        background: lightCanvas
          ? "linear-gradient(135deg, #f7f4ec 0%, #ebe6da 100%)"
          : "linear-gradient(135deg, #121722 0%, #1e293b 100%)",
      }}
      aria-hidden="true"
    >
      <div
        className={compact ? "truncate text-sm leading-tight" : "text-base leading-tight"}
        style={textStyle}
      >
        <div>{samplePrimary}</div>
        {!compact && token && token.secondary_line_scale < 0.96 ? (
          <div
            style={{
              fontSize: `${Math.round(token.secondary_line_scale * 100)}%`,
              opacity: token.secondary_line_opacity,
            }}
          >
            {sampleSecondary}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default function TextStyleLibraryPanel({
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
  const [rows, setRows] = useState<CuratedTextStyle[]>([])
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
      const response = await apiFetch("/api/v1/catalog/text-presets?limit=20", {
        signal: abort.signal,
        toast: false,
      })
      if (!response.ok) throw Error("text-presets")
      const { items }: { items: CuratedTextStyle[] } = await response.json()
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
    t(`visualGallery.textStyleCategories.${value}`, { defaultValue: value })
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

  const buildInstruction = (row: CuratedTextStyle, title: string) =>
    t("visualGallery.textStyleInstruction", { name: title, id: row.id })

  const handleAction = (row: CuratedTextStyle, title: string) => {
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

  const handleCopy = (row: CuratedTextStyle, title: string) => {
    const instruction = buildInstruction(row, title)
    void navigator.clipboard?.writeText(instruction).then(() => {
      toast.success(t("common.copied"))
    })
  }

  function renderActions(row: CuratedTextStyle, title: string) {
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
    <section className="flex min-h-0 flex-1 flex-col" aria-label={t("visualGallery.textStyles")}>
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
                        <TextStylePreview id={row.id} zh={zh} compact />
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
                  <TextStylePreview id={row.id} zh={zh} />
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
