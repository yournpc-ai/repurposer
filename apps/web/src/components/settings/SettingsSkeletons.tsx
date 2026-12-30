"use client"

import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { cn } from "@/lib/utils"

type RightControlKind = "button" | "select" | "switch" | "field" | "none"

/**
 * Reusable AffectUI Clean skeleton matching `.settings-card` + `.settings-row`
 * geometry so network-backed Settings sections never jump or flash a bare spinner.
 */
export function SettingsCardRowsSkeleton({
  label,
  rows = 3,
  hasIcon = false,
  hasBadge = false,
  rightControl = "button",
  className,
}: {
  label: string
  rows?: number
  hasIcon?: boolean
  hasBadge?: boolean
  rightControl?: RightControlKind
  className?: string
}) {
  const titleWidths = [128, 152, 114, 140]
  const subWidths = [196, 168, 212, 180]

  return (
    <Loading label={label} className={cn("settings-card", className)}>
      {Array.from({ length: rows }).map((_, index) => {
        const titleW = titleWidths[index % titleWidths.length]
        const subW = subWidths[index % subWidths.length]
        return (
          <div key={index} className="settings-row">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              {hasIcon ? (
                <Skeleton width={20} height={20} radius={6} />
              ) : null}
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-2">
                  <Skeleton line width={titleW} height={11} />
                  {hasBadge ? (
                    <Skeleton width={68} height={18} radius={6} />
                  ) : null}
                </div>
                <Skeleton line width={subW} height={10} />
              </div>
            </div>
            {rightControl === "button" ? (
              <Skeleton width={76} height={30} radius={8} />
            ) : rightControl === "select" ? (
              <Skeleton width={112} height={32} radius={8} />
            ) : rightControl === "switch" ? (
              <Skeleton width={36} height={20} radius={9999} />
            ) : rightControl === "field" ? (
              <Skeleton width={240} height={32} radius={8} className="settings-field" />
            ) : null}
          </div>
        )
      })}
    </Loading>
  )
}

/** Matches `AssistantSection` under Preferences. */
export function AssistantPreferencesSkeleton({ label }: { label: string }) {
  return (
    <Loading label={label} className="settings-group">
      <div className="mb-3">
        <Skeleton line width={124} height={12} />
      </div>
      <div className="settings-card">
        {[
          { title: 136, desc: 248 },
          { title: 152, desc: 224 },
        ].map((row, idx) => (
          <div key={idx} className="settings-row">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton line width={row.title} height={11} />
              <Skeleton line width={row.desc} height={10} />
            </div>
            <Skeleton width={112} height={32} radius={8} />
          </div>
        ))}
      </div>
      <div className="mt-2">
        <Skeleton line width="64%" height={10} />
      </div>
    </Loading>
  )
}

/** Matches `NotificationsSection` (`.settings-card.settings-switch`). */
export function NotificationsSkeleton({ label }: { label: string }) {
  return (
    <Loading label={label} className="settings-card settings-switch">
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0 flex-1 space-y-1.5">
          <Skeleton line width={144} height={12} />
          <Skeleton line width="72%" height={10} />
        </div>
        <Skeleton width={36} height={20} radius={9999} />
      </div>
    </Loading>
  )
}

/** Matches `ProfileSection` when user profile is cold-loading. */
export function ProfileCardSkeleton({ label }: { label: string }) {
  return (
    <Loading label={label} className="settings-card">
      <div className="settings-row">
        <Skeleton line width={64} height={11} />
        <Skeleton width={40} height={40} radius="50%" />
      </div>
      <div className="settings-row">
        <Skeleton line width={56} height={11} />
        <Skeleton width={240} height={32} radius={8} className="settings-field" />
      </div>
      <div className="settings-row">
        <Skeleton line width={52} height={11} />
        <Skeleton width={240} height={32} radius={8} className="settings-field" />
      </div>
    </Loading>
  )
}

/** Matches the Settings AppShell modal while lazy `SettingsScreen` chunk loads. */
export function SettingsDialogSkeleton({ label }: { label: string }) {
  return (
    <Loading
      label={label}
      className="settings-loading flex h-full w-full items-stretch text-left"
    >
      <aside className="hidden w-[220px] shrink-0 flex-col gap-5 border-r border-subtle p-4 md:flex">
        <Skeleton width={88} height={16} radius={6} />
        <Skeleton width="100%" height={32} radius={8} />
        <div className="space-y-2.5">
          <Skeleton width={56} height={10} radius={4} />
          {[112, 128, 104].map((w, idx) => (
            <div key={idx} className="flex items-center gap-2.5 py-1">
              <Skeleton width={16} height={16} radius={4} />
              <Skeleton line width={w} height={11} />
            </div>
          ))}
        </div>
        <div className="space-y-2.5">
          <Skeleton width={48} height={10} radius={4} />
          {[132, 92, 84, 96].map((w, idx) => (
            <div key={idx} className="flex items-center gap-2.5 py-1">
              <Skeleton width={16} height={16} radius={4} />
              <Skeleton line width={w} height={11} />
            </div>
          ))}
        </div>
      </aside>
      <div className="min-w-0 flex-1 overflow-hidden p-6 md:px-10 md:py-8">
        <div className="mx-auto max-w-[760px]">
          <div className="settings-intro space-y-2">
            <Skeleton width={148} height={26} radius={6} />
            <Skeleton line width={260} height={11} />
          </div>
          <div className="settings-card">
            {[
              { title: 96, desc: 204, control: 152 },
              { title: 88, desc: 184, control: 180 },
            ].map((row, idx) => (
              <div key={idx} className="settings-row">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton line width={row.title} height={11} />
                  <Skeleton line width={row.desc} height={10} />
                </div>
                <Skeleton width={row.control} height={32} radius={8} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </Loading>
  )
}

/** Matches the markdown/code block preview of `/api/v1/agent/skill.md`. */
export function SkillPreviewSkeleton({ label }: { label: string }) {
  return (
    <Loading label={label} className="space-y-2 py-1">
      {["42%", "92%", "84%", "76%", "88%", "54%"].map((width, idx) => (
        <Skeleton key={idx} line width={width} height={10} />
      ))}
    </Loading>
  )
}

/**
 * Valid-HTML `<tbody>` skeleton rows for Credits tables (Top-ups / Spending).
 * Uses AffectUI Clean's `.ui-sklc-loading` delayed fade-in class directly on
 * `<tbody>` so fast loads never flash and table structure stays semantically valid.
 */
export function CreditsTableSkeletonRows({
  variant,
  label,
  rows = 3,
}: {
  variant: "topup" | "spend"
  label: string
  rows?: number
}) {
  if (variant === "topup") {
    return (
      <tbody className="ui-sklc-loading" aria-busy="true" aria-label={label}>
        {Array.from({ length: rows }).map((_, idx) => (
          <tr key={idx} className="border-b border-subtle last:border-0">
            <td className="px-3 py-3 align-middle">
              <Skeleton line width={idx === 0 ? 52 : 44} height={12} />
            </td>
            <td className="px-3 py-3 align-middle">
              <Skeleton line width={72} height={11} />
            </td>
            <td className="px-3 py-3 align-middle">
              <Skeleton line width={108} height={11} />
            </td>
            <td className="px-3 py-3 align-middle">
              <Skeleton line width={44} height={11} />
            </td>
            <td className="px-3 py-3 align-middle">
              <Skeleton line width={50} height={11} />
            </td>
            <td className="px-3 py-3 align-middle">
              <div className="flex justify-end">
                <Skeleton line width={54} height={12} />
              </div>
            </td>
            <td className="px-3 py-3 align-middle">
              <div className="flex justify-end">
                <Skeleton width={56} height={20} radius={6} />
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    )
  }

  return (
    <tbody className="ui-sklc-loading" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }).map((_, idx) => (
        <tr key={idx} className="border-b border-subtle last:border-0">
          <td className="px-3 py-3 align-middle">
            <Skeleton line width={68} height={11} />
          </td>
          <td className="px-3 py-3 align-middle">
            <Skeleton line width={idx % 2 === 0 ? 116 : 92} height={12} />
          </td>
          <td className="px-3 py-3 align-middle">
            <Skeleton width={idx === 0 ? 58 : 24} height={idx === 0 ? 20 : 11} radius={6} />
          </td>
          <td className="px-3 py-3 align-middle">
            <Skeleton line width={idx % 2 === 0 ? 132 : 108} height={11} />
          </td>
          <td className="px-3 py-3 align-middle">
            <Skeleton line width={106} height={11} />
          </td>
          <td className="px-3 py-3 align-middle">
            <div className="flex justify-end">
              <Skeleton line width={42} height={12} />
            </div>
          </td>
        </tr>
      ))}
    </tbody>
  )
}

/** Matches CLI + BYOK provider cards while Desktop Local Models initializes. */
export function LocalModelsSkeleton({ label }: { label: string }) {
  return (
    <Loading label={label} className="flex flex-col gap-3">
      {[0, 1].map((idx) => (
        <div key={idx} className="settings-card overflow-hidden">
          <div className="settings-row">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <Skeleton width={18} height={18} radius={5} />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-2">
                  <Skeleton line width={idx === 0 ? 132 : 108} height={12} />
                  <Skeleton width={60} height={14} radius={9999} />
                </div>
                <Skeleton line width={idx === 0 ? 210 : 176} height={10} />
              </div>
            </div>
            <Skeleton width={92} height={30} radius={8} />
          </div>
          <div className="border-t border-subtle px-4 py-3">
            <Skeleton width={96} height={10} radius={4} className="mb-2.5" />
            <div className="flex flex-wrap gap-2">
              <Skeleton width={108} height={26} radius={9999} />
              <Skeleton width={124} height={26} radius={9999} />
              <Skeleton width={96} height={26} radius={9999} />
            </div>
          </div>
        </div>
      ))}
    </Loading>
  )
}
