import { useCallback, useState } from "react"
import { LayoutGrid, List, Search } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"

import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { TextField } from "@/components/ui/text-field-clean"
import MotionKitPreviewPanel from "./MotionKitPreviewPanel"
import VisualPresetGalleryPanel from "./VisualPresetGalleryPanel"

type MotionSubTab = "block" | "kit"
type PresetView = "list" | "grid"
type CategoryOption = { value: string; label: string }

/**
 * Unified Motion tab panel matching SoundLabPanel's internal toggle pattern:
 * [Blocks] [Motion Kit] [All categories v]   ...   [Search] [List | Grid]
 */
export default function MotionPresetsPanel({
  view = "list",
  onViewChange,
  cacheScope = "guest",
  onUsePreset,
}: {
  view?: PresetView
  onViewChange?: (view: PresetView) => void
  cacheScope?: string
  onUsePreset?: (instruction: string) => void
}) {
  const { t } = useTranslation()
  const [sub, setSub] = useState<MotionSubTab>("block")
  const [category, setCategory] = useState("")
  const [query, setQuery] = useState("")
  const [categories, setCategories] = useState<CategoryOption[]>([])

  const handleCategories = useCallback((next: CategoryOption[]) => {
    setCategories(next)
  }, [])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<MotionSubTab>
            size="sm"
            aria-label={t("visualGallery.motion")}
            value={sub}
            onChange={(next) => {
              setSub(next)
              setCategory("")
              setCategories([])
            }}
            options={[
              { value: "block", label: t("visualGallery.blocks") },
              { value: "kit", label: t("visualGallery.kit") },
            ]}
          />
          {categories.length > 0 ? (
            <Select
              size="sm"
              aria-label={t("soundLab.category")}
              value={category}
              onChange={setCategory}
              options={[
                { value: "", label: t("visualGallery.all") },
                ...categories,
              ]}
            />
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <TextField
            size="sm"
            type="search"
            prefix={<Search size={15} />}
            className="project-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t("visualGallery.search")}
            placeholder={t("visualGallery.search")}
          />
          {onViewChange ? (
            <SegmentedControl<PresetView>
              aria-label={t("projects.view")}
              value={view}
              variant="tray"
              onChange={onViewChange}
              options={[
                {
                  value: "list",
                  ariaLabel: t("projects.list"),
                  icon: <List size={15} />,
                },
                {
                  value: "grid",
                  ariaLabel: t("projects.grid"),
                  icon: <LayoutGrid size={15} />,
                },
              ]}
            />
          ) : null}
        </div>
      </div>

      {sub === "block" ? (
        <VisualPresetGalleryPanel
          key={`block:${cacheScope}`}
          kind="block"
          view={view}
          hideToolbar
          query={query}
          category={category}
          onCategoriesChange={handleCategories}
          onUsePreset={onUsePreset}
        />
      ) : (
        <MotionKitPreviewPanel
          view={view}
          query={query}
          category={category}
          onCategoriesChange={handleCategories}
          onUsePreset={onUsePreset}
        />
      )}
    </div>
  )
}
