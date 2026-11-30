import { lazy, Suspense, useEffect, useState } from "react"
import { createFileRoute } from "@tanstack/react-router"
import {
  AudioLines,
  Languages,
  Layers,
  LayoutGrid,
  List,
  Mic,
  Music2,
  Palette,
  Search,
  Type,
} from "@/components/ui/icons"
import { useTranslation } from "react-i18next"

import { SegmentedControl } from "@/components/ui/segmented-control-clean"
import { Select } from "@/components/ui/select-clean"
import { PresetLoading } from "@/components/workbench/PresetLoading"
import { TextField } from "@/components/ui/text-field-clean"
import { useAuth } from "@/lib/auth-context"

const MotionPresetsPanel = lazy(
  () => import("@/components/workbench/MotionPresetsPanel"),
)
const VisualPresetGalleryPanel = lazy(
  () => import("@/components/workbench/VisualPresetGalleryPanel"),
)
const FontLibraryPanel = lazy(
  () => import("@/components/workbench/FontLibraryPanel"),
)
const MusicLibraryPanel = lazy(
  () => import("@/components/workbench/MusicLibraryPanel"),
)
const VoiceLibraryPanel = lazy(
  () => import("@/components/workbench/VoiceLibraryPanel"),
)
const SoundLabPanel = lazy(
  () => import("@/components/workbench/SoundLabPanel"),
)

type PresetSection = "motion" | "text_preset" | "color_grade" | "fonts" | "music" | "voices" | "sounds"
type PresetView = "list" | "grid"

export const Route = createFileRoute("/_app/presets")({
  component: PresetsPage,
})

function PresetsPage() {
  const { t } = useTranslation()
  const { user } = useAuth()
  const [section, setSection] = useState<PresetSection>("motion")
  const [view, setView] = useState<PresetView>("list")
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState("")
  const [categories, setCategories] = useState<{ value: string; label: string }[]>([])

  useEffect(() => {
    try {
      const saved = localStorage.getItem("presets-view")
      if (saved === "grid" || saved === "list") setView(saved)
    } catch {
      // Storage may be unavailable
    }
  }, [])

  return (
    <div className="projects-page">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl leading-8 font-medium tracking-tight text-foreground">
            {t("presetsPage.title")}
          </h1>
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
            {t("presetsPage.subtitle")}
          </p>
        </div>
      </header>

      <section aria-label={t("workbench.tabs.presets")} className="flex flex-col gap-5">
        <div className="flex flex-col gap-3 border-b border-subtle pb-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0">
            <SegmentedControl<PresetSection>
              kind="tabs"
              aria-label={t("workbench.tabs.presets")}
              value={section}
              onChange={(next) => {
                setSection(next)
                setCategory("")
                setQuery("")
              }}
              variant="underline"
              options={[
                {
                  value: "motion",
                  label: t("visualGallery.motion"),
                  icon: <Layers size={15} />,
                },
                {
                  value: "text_preset",
                  label: t("visualGallery.text"),
                  icon: <Type size={15} />,
                },
                {
                  value: "color_grade",
                  label: t("visualGallery.colorGrades"),
                  icon: <Palette size={15} />,
                },
                {
                  value: "fonts",
                  label: t("visualGallery.fonts"),
                  icon: <Languages size={15} />,
                },
                {
                  value: "music",
                  label: t("visualGallery.music"),
                  icon: <Music2 size={15} />,
                },
                {
                  value: "voices",
                  label: t("visualGallery.voices"),
                  icon: <Mic size={15} />,
                },
                {
                  value: "sounds",
                  label: t("visualGallery.sounds"),
                  icon: <AudioLines size={15} />,
                },
              ]}
            />
          </div>

          {section !== "sounds" && section !== "motion" ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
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
              <TextField
                size="sm"
                type="search"
                prefix={<Search size={15} />}
                className="project-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label={t("visualGallery.search")}
                placeholder={
                  section === "music"
                    ? t("musicLibrary.search")
                    : section === "voices"
                      ? t("voiceLibrary.search")
                      : t("visualGallery.search")
                }
              />
              <SegmentedControl<PresetView>
                aria-label={t("projects.view")}
                value={view}
                variant="tray"
                onChange={(next) => {
                  setView(next)
                  try {
                    localStorage.setItem("presets-view", next)
                  } catch {
                    // Keep session choice
                  }
                }}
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
            </div>
          ) : null}
        </div>

        <div>
          <Suspense
            fallback={<PresetLoading view={view} />}
          >
            {section === "sounds" ? (
              <SoundLabPanel standalone />
            ) : section === "motion" ? (
              <MotionPresetsPanel
                view={view}
                onViewChange={(next) => {
                  setView(next)
                  try {
                    localStorage.setItem("presets-view", next)
                  } catch {
                    // Keep session choice
                  }
                }}
                cacheScope={user?.id ?? "guest"}
              />
            ) : section === "fonts" ? (
              <FontLibraryPanel
                view={view}
                hideToolbar
                query={query}
                category={category}
                onCategoriesChange={setCategories}
              />
            ) : section === "music" ? (
              <MusicLibraryPanel
                view={view}
                hideToolbar
                query={query}
                category={category}
                onCategoriesChange={setCategories}
              />
            ) : section === "voices" ? (
              <VoiceLibraryPanel
                view={view}
                hideToolbar
                query={query}
                category={category}
                onCategoriesChange={setCategories}
              />
            ) : (
              <VisualPresetGalleryPanel
                key={`${section}:${user?.id ?? "guest"}`}
                kind={section}
                view={view}
                hideToolbar
                query={query}
                category={category}
                onCategoriesChange={setCategories}
              />
            )}
          </Suspense>
        </div>
      </section>
    </div>
  )
}
