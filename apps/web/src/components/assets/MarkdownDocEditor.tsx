import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Streamdown } from "streamdown"

import { Button } from "@/components/ui/button-clean"
import { Dialog } from "@/components/ui/dialog-clean"
import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { TextArea } from "@/components/ui/text-area-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { Save } from "@/components/ui/icons"
import { streamdownPlugins } from "@/lib/streamdownMermaid"
import {
  createLibraryDoc,
  updateLibraryDoc,
  type LibraryDocKind,
  type LibraryDocRecord,
} from "@/lib/libraryDocs"
import { parseTagsInput } from "@/lib/opsTypes"
import { cn } from "@/lib/utils"
import { toast } from "sonner"

export type MarkdownEditorMode = "edit" | "split" | "preview"

interface MarkdownDocEditorProps {
  value: string
  onChange: (next: string) => void
  placeholder?: string
  defaultMode?: MarkdownEditorMode
  minRows?: number
  maxHeightClassName?: string
  compact?: boolean
  onSaveShortcut?: () => void
  className?: string
}

const SNIPPETS: Array<{ key: string; label: string; insert: string }> = [
  { key: "h2", label: "H2", insert: "\n## " },
  { key: "bold", label: "B", insert: "**重点**" },
  { key: "list", label: "•", insert: "\n- " },
  { key: "quote", label: "❝", insert: "\n> " },
  { key: "hr", label: "—", insert: "\n\n---\n\n" },
]

export function MarkdownDocEditor({
  value,
  onChange,
  placeholder,
  defaultMode = "split",
  minRows = 8,
  maxHeightClassName = "max-h-[420px]",
  compact = false,
  onSaveShortcut,
  className,
}: MarkdownDocEditorProps) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<MarkdownEditorMode>(defaultMode)
  const containerRef = useRef<HTMLDivElement>(null)

  const handleInsert = useCallback(
    (snippet: string) => {
      const textarea = containerRef.current?.querySelector("textarea")
      if (!textarea) {
        onChange(`${value}${snippet}`)
        return
      }
      const start = textarea.selectionStart ?? value.length
      const end = textarea.selectionEnd ?? value.length
      const next = `${value.slice(0, start)}${snippet}${value.slice(end)}`
      onChange(next)
      requestAnimationFrame(() => {
        textarea.focus()
        const pos = start + snippet.length
        textarea.setSelectionRange(pos, pos)
      })
    },
    [onChange, value],
  )

  return (
    <div
      ref={containerRef}
      className={cn("flex flex-col gap-2", className)}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && onSaveShortcut) {
          e.preventDefault()
          onSaveShortcut()
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<MarkdownEditorMode>
          size="sm"
          variant="buttons"
          value={mode}
          onChange={setMode}
          aria-label={t("assetsPage.docs.modeLabel")}
          options={[
            { value: "edit", label: t("assetsPage.docs.modeEdit") },
            { value: "split", label: t("assetsPage.docs.modeSplit") },
            { value: "preview", label: t("assetsPage.docs.modePreview") },
          ]}
        />

        {mode !== "preview" && !compact ? (
          <div className="flex items-center gap-0.5">
            {SNIPPETS.map((item) => (
              <Button
                key={item.key}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleInsert(item.insert)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>

      <div
        className={cn(
          "grid gap-3",
          mode === "split" ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1",
        )}
      >
        {mode !== "preview" ? (
          <TextArea
            aria-label={t("assetsPage.docs.contentLabel")}
            placeholder={placeholder ?? t("assetsPage.docs.contentPlaceholder")}
            minRows={minRows}
            maxRows={compact ? 14 : 22}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="font-mono text-xs"
          />
        ) : null}

        {mode !== "edit" ? (
          <div
            className={cn(
              "ui-markdown overflow-y-auto rounded-lg border border-subtle bg-muted px-4 py-3 text-sm leading-relaxed",
              maxHeightClassName,
              compact ? "min-h-[180px]" : "min-h-[240px]",
            )}
          >
            {value.trim() ? (
              <Streamdown mode="static" plugins={streamdownPlugins}>
                {value}
              </Streamdown>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("assetsPage.docs.previewEmpty")}
              </p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}

interface LibraryDocModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialDoc?: LibraryDocRecord | null
  defaultKind?: LibraryDocKind
  onSaved: (doc: LibraryDocRecord) => void | Promise<void>
}

export function LibraryDocModal({
  open,
  onOpenChange,
  initialDoc,
  defaultKind = "note",
  onSaved,
}: LibraryDocModalProps) {
  const { t } = useTranslation()
  const [title, setTitle] = useState(initialDoc?.title ?? "")
  const [content, setContent] = useState(initialDoc?.content ?? "")
  const [tagsText, setTagsText] = useState((initialDoc?.tags ?? []).join(", "))
  const [docKind, setDocKind] = useState<LibraryDocKind>(initialDoc?.doc_kind ?? defaultKind)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle(initialDoc?.title ?? "")
    setContent(initialDoc?.content ?? "")
    setTagsText((initialDoc?.tags ?? []).join(", "))
    setDocKind(initialDoc?.doc_kind ?? defaultKind)
  }, [defaultKind, initialDoc, open])

  const handleSave = useCallback(async () => {
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      toast.error(t("assetsPage.docs.titleRequired"))
      return
    }
    setSaving(true)
    try {
      const tags = parseTagsInput(tagsText)
      const saved = initialDoc
        ? await updateLibraryDoc(initialDoc.id, {
            title: cleanTitle,
            content,
            tags,
            doc_kind: docKind,
            mode: "replace",
          })
        : await createLibraryDoc({
            title: cleanTitle,
            content,
            tags,
            doc_kind: docKind,
          })
      toast.success(t("assetsPage.docs.saved"))
      await onSaved(saved)
      onOpenChange(false)
    } catch {
      // apiFetch reports failure
    } finally {
      setSaving(false)
    }
  }, [content, docKind, initialDoc, onOpenChange, onSaved, t, tagsText, title])

  const kindOptions: Array<{ value: LibraryDocKind; label: string }> = [
    { value: "playbook", label: t("assetsPage.docs.kindPlaybook") },
    { value: "topics", label: t("assetsPage.docs.kindTopics") },
    { value: "intel", label: t("assetsPage.docs.kindIntel") },
    { value: "note", label: t("assetsPage.docs.kindNote") },
  ]

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      width={880}
      title={initialDoc ? t("assetsPage.docs.editTitle") : t("assetsPage.docs.newTitle")}
      description={t("assetsPage.docs.dialogDesc")}
      closeLabel={t("common.close")}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={saving}
            icon={<Save className="size-3.5" />}
            onClick={() => void handleSave()}
          >
            {t("common.save")}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_180px]">
          <TextField
            label={t("assetsPage.docs.titleLabel")}
            placeholder={t("assetsPage.docs.titlePlaceholder")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Select
            label={t("assetsPage.docs.kindLabel")}
            options={kindOptions}
            value={docKind}
            onChange={(v) => setDocKind(v as LibraryDocKind)}
          />
        </div>

        <TextField
          label={t("assetsPage.docs.tagsLabel")}
          placeholder={t("assetsPage.docs.tagsPlaceholder")}
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
        />

        <MarkdownDocEditor
          value={content}
          onChange={setContent}
          defaultMode={initialDoc ? "split" : "split"}
          minRows={12}
          onSaveShortcut={() => void handleSave()}
        />
      </div>
    </Dialog>
  )
}
