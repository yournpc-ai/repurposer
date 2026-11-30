import { useTranslation } from "react-i18next"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"

export function PresetLoading({ view }: { view: "grid" | "list" }) {
  const { t } = useTranslation()
  const grid = view === "grid"
  return (
    <Loading label={t("visualGallery.loading")} className={grid ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" : "flex flex-col divide-y divide-border"}>
      {[120, 96, 136, 108].map(width => (
        <div key={width} aria-hidden="true" className={grid ? "flex flex-col gap-2.5 rounded-lg bg-card p-2.5 shadow-[var(--shadow-card)]" : "flex items-center gap-4 py-3"}>
          <Skeleton width={grid ? "100%" : "min(28%, 148px)"} height={grid ? 124 : 76} radius={8} />
          <div className="flex flex-col gap-2">
            <Skeleton width={width} height={12} />
            <Skeleton width={88} height={9} />
          </div>
        </div>
      ))}
    </Loading>
  )
}
