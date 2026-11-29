import { useEffect, useState } from "react"
import { Copy, MessageSquarePlus, Search, Sparkles } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { Select } from "@/components/ui/select-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { API_URL, apiFetch } from "@/lib/api"
import { useOptionalWorkbench } from "./WorkbenchContext"

interface CuratedFont {
  id: string
  name: string
  name_zh: string
  family: string
  category: string
  summary: string
  sample: string
  variable: boolean
  file_url: string
}

const loadedFontIds = new Set<string>()

function ensureFontFaceLoaded(font: CuratedFont) {
  if (typeof window === "undefined" || typeof FontFace === "undefined") return
  if (loadedFontIds.has(font.id)) return
  loadedFontIds.add(font.id)
  const resolvedUrl = font.file_url.startsWith("http")
    ? font.file_url
    : `${API_URL}${font.file_url}`
  const face = new FontFace(font.family, `url(${JSON.stringify(resolvedUrl)})`, {
    style: "normal",
    weight: font.variable ? "100 900" : "400",
  })
  void face
    .load()
    .then((loaded) => {
      ;(document.fonts as FontFaceSet & { add(f: FontFace): void }).add(loaded)
    })
    .catch(() => {
      loadedFontIds.delete(font.id)
    })
}

export default function FontLibraryPanel({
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
  const [rows, setRows] = useState<CuratedFont[]>([])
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
      const response = await apiFetch("/api/v1/catalog/fonts", {
        signal: abort.signal,
        toast: false,
      })
      if (!response.ok) throw Error("fonts")
      const { items }: { items: CuratedFont[] } = await response.json()
      if (!abort.signal.aborted) {
        setRows(items)
        setState("ready")
        for (const font of items) ensureFontFaceLoaded(font)
      }
    }
    load().catch(() => {
      if (!abort.signal.aborted) setState("failed")
    })
    return () => abort.abort()
  }, [retry])

  const categoryLabel = (value: string) =>
    t(`visualGallery.categories.${value}`, { defaultValue: value })
  const categories = [...new Set(rows.map((row) => row.category))]

  useEffect(() => {
    onCategoriesChange?.(categories.map((value) => ({ value, label: categoryLabel(value) })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, i18n.language])

  const needle = query.trim().toLowerCase()
  const filtered = rows.filter(
    (row) =>
      (!category || row.category === category) &&
      [row.name, row.name_zh, row.id, row.summary, row.sample, categoryLabel(row.category)]
        .join(" ")
        .toLowerCase()
        .includes(needle),
  )

  useEffect(() => {
    if (state === "ready") onCountChange?.(filtered.length)
  }, [state, filtered.length, onCountChange])

  const handleAction = (row: CuratedFont, title: string) => {
    const instruction = t("visualGallery.fontInstruction", { name: title, id: row.id })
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

  const handleCopy = (row: CuratedFont, title: string) => {
    const instruction = t("visualGallery.fontInstruction", { name: title, id: row.id })
    void navigator.clipboard?.writeText(instruction).then(() => {
      toast.success(t("common.copied"))
    })
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label={t("visualGallery.fonts")}>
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
                  <th className="ui-th-table__th w-64">{t("presetsPage.colPreview")}</th>
                  <th className="ui-th-table__th">{t("presetsPage.colName")}</th>
                  <th className="ui-th-table__th">{t("presetsPage.colCategory")}</th>
                  <th className="ui-th-table__th">{t("presetsPage.colSummary")}</th>
                  <th className="ui-th-table__th text-right">{t("presetsPage.colActions")}</th>
                </tr>
              </thead>
              <tbody className="ui-th-table__body">
                {filtered.map((row) => {
                  const title = (zh && row.name_zh) || row.name
                  const alternate = zh ? row.name : row.name_zh
                  const stack = `"${row.family}", "Noto Sans SC", sans-serif`
                  return (
                    <tr key={row.id} className="ui-th-table__row">
                      <td className="ui-th-table__td w-64">
                        <div
                          className="flex h-14 items-center overflow-hidden rounded-md border border-subtle bg-muted px-3 text-lg font-bold tracking-tight text-foreground"
                          style={{ fontFamily: stack }}
                        >
                          <span className="truncate">{row.sample}</span>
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
                        {t(`visualGallery.fontSummaries.${row.id}`, { defaultValue: row.summary })}
                      </td>
                      <td className="ui-th-table__td whitespace-nowrap text-right">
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
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : state === "ready" && filtered.length > 0 ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
            {filtered.map((row) => {
              const title = (zh && row.name_zh) || row.name
              const alternate = zh ? row.name : row.name_zh
              const stack = `"${row.family}", "Noto Sans SC", sans-serif`
              return (
                <article
                  key={row.id}
                  aria-label={title}
                  className="flex flex-col gap-3 rounded-xl border border-subtle bg-card p-3 text-foreground"
                >
                  <div
                    className="flex h-24 items-center justify-center rounded-md border border-subtle bg-muted px-4 text-center text-2xl font-bold tracking-tight text-foreground"
                    style={{ fontFamily: stack }}
                  >
                    <span className="line-clamp-2">{row.sample}</span>
                  </div>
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
                      {t(`visualGallery.fontSummaries.${row.id}`, { defaultValue: row.summary })}
                    </p>
                  </div>
                  <div className="mt-auto flex items-center justify-end gap-1.5 border-t border-subtle pt-2">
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
                </article>
              )
            })}
          </div>
        ) : null}

        {(state !== "ready" || !filtered.length) && (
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
