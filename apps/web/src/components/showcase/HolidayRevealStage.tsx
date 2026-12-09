import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { Button } from "@/components/ui/button-clean"
import { Copy } from "@/components/ui/icons"
import type { Demo } from "@/lib/showcase"

interface HolidayRevealStageProps {
  demo: Demo
  title: string
  tag?: string | null
  hydrated: boolean
  onUseTemplate: () => void
  onCopyLink: () => void
}

function getSearchParam(key: string): string {
  if (typeof window === "undefined") return ""
  const val = new URLSearchParams(window.location.search).get(key)
  return (val ?? "").trim().slice(0, 40)
}

export function isHolidayDemo(demo: Demo): boolean {
  return (
    demo.slug.startsWith("christmas-") ||
    demo.category === "holiday" ||
    demo.section === "holiday-cards" ||
    demo.section === "year-in-review" ||
    demo.section === "festive"
  )
}

export function HolidayRevealStage({
  demo,
  title,
  tag,
  hydrated,
  onUseTemplate,
  onCopyLink,
}: HolidayRevealStageProps) {
  const { t } = useTranslation()
  const isJournal = demo.slug.includes("lupi") || demo.slug.includes("journal")
  const isDoorstep = demo.slug.includes("doorstep")

  const [opened, setOpened] = useState(false)
  const [opening, setOpening] = useState(false)
  const [personalizeOpen, setPersonalizeOpen] = useState(false)
  const [recipient, setRecipient] = useState("")
  const [sender, setSender] = useState("")
  const [draftTo, setDraftTo] = useState("")
  const [draftFrom, setDraftFrom] = useState("")

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const snowRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const to = getSearchParam("to")
    const from = getSearchParam("from")
    setRecipient(to)
    setSender(from)
    setDraftTo(to)
    setDraftFrom(from)
  }, [])

  // Gentle deterministic-feel drifting snow canvas (respects prefers-reduced-motion)
  useEffect(() => {
    const canvas = snowRef.current
    if (!canvas || typeof window === "undefined") return
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    let rafId = 0
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const resize = () => {
      canvas.width = Math.max(1, Math.floor(canvas.clientWidth * dpr))
      canvas.height = Math.max(1, Math.floor(canvas.clientHeight * dpr))
    }
    resize()
    window.addEventListener("resize", resize)

    const flakes = Array.from({ length: 48 }, (_, i) => {
      const h = (n: number) => {
        const s = Math.sin(i * 127.1 + n * 311.7) * 43758.5453
        return s - Math.floor(s)
      }
      const depth = h(1)
      return {
        x: h(2),
        y: h(3),
        r: 1.2 + depth * 2.8,
        vy: 0.00028 + depth * 0.00055,
        vx: (h(4) - 0.5) * 0.00025,
        phase: h(5) * Math.PI * 2,
        warm: h(6) > 0.65,
        alpha: 0.22 + depth * 0.5,
      }
    })

    let tick = 0
    const draw = () => {
      tick += 0.016
      const w = canvas.width
      const h = canvas.height
      ctx.clearRect(0, 0, w, h)
      for (const f of flakes) {
        f.y = (f.y + f.vy) % 1
        f.x = (f.x + f.vx + Math.sin(tick * 0.9 + f.phase) * 0.00018 + 1) % 1
        const px = f.x * w
        const py = f.y * h
        const rad = f.r * dpr
        const grad = ctx.createRadialGradient(px, py, 0, px, py, rad * 2.1)
        if (isJournal) {
          grad.addColorStop(0, f.warm ? `rgba(179,38,30,${f.alpha * 0.45})` : `rgba(31,67,54,${f.alpha * 0.35})`)
          grad.addColorStop(1, "rgba(31,67,54,0)")
        } else {
          grad.addColorStop(0, f.warm ? `rgba(243,211,140,${f.alpha})` : `rgba(255,250,240,${f.alpha})`)
          grad.addColorStop(1, "rgba(255,250,240,0)")
        }
        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.arc(px, py, rad * 2.1, 0, Math.PI * 2)
        ctx.fill()
      }
      rafId = window.requestAnimationFrame(draw)
    }
    rafId = window.requestAnimationFrame(draw)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.removeEventListener("resize", resize)
    }
  }, [isJournal])

  const handleOpen = () => {
    if (opening || opened) return
    setOpening(true)
    // User gesture unlocks unmuted cinema playback cleanly.
    const video = videoRef.current
    if (video) {
      video.currentTime = 0
      video.muted = false
      void video.play().catch(() => {})
    }
    window.setTimeout(() => {
      setOpened(true)
      setOpening(false)
    }, 340)
  }

  const handleReplayEnvelope = () => {
    const video = videoRef.current
    if (video) {
      video.pause()
      video.currentTime = 0
    }
    setOpened(false)
  }

  const personalizedUrl = useMemo(() => {
    if (typeof window === "undefined") return ""
    const url = new URL(window.location.href)
    if (draftTo.trim()) url.searchParams.set("to", draftTo.trim())
    else url.searchParams.delete("to")
    if (draftFrom.trim()) url.searchParams.set("from", draftFrom.trim())
    else url.searchParams.delete("from")
    return url.toString()
  }, [draftTo, draftFrom])

  const handleCopyPersonalized = () => {
    if (!navigator.clipboard || !personalizedUrl) return
    void navigator.clipboard.writeText(personalizedUrl).then(
      () => {
        setRecipient(draftTo.trim())
        setSender(draftFrom.trim())
        toast.success(t("recipes.shelf.holiday.personalizedCopied"))
      },
      () => {},
    )
  }

  const surfaceClass = isJournal
    ? "bg-[#F3EFE6] text-[#1D1B19] border-[#CFC8B8]"
    : "bg-[#140E0C] text-[#F6EFE4] border-[#DFB468]/25"

  const accentBadge = isJournal
    ? "border-[#1F4336]/30 text-[#1F4336]"
    : "border-[#DFB468]/35 text-[#DFB468]"

  const ctaLabel = isDoorstep
    ? t("recipes.shelf.holiday.knockToOpen")
    : t("recipes.shelf.holiday.tapToUnseal")

  return (
    <section
      className={`relative overflow-hidden rounded-2xl border p-4 shadow-xl transition-colors sm:p-6 ${surfaceClass}`}
    >
      <canvas
        ref={snowRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />

      <div className="relative z-10 flex flex-col gap-5">
        <div className="relative mx-auto w-full overflow-hidden rounded-xl bg-black/80 shadow-2xl">
          <video
            ref={videoRef}
            src={demo.src}
            poster={demo.poster}
            controls={opened}
            playsInline
            preload="metadata"
            aria-label={title}
            className={`max-h-[68svh] w-full object-contain transition-all duration-500 ${
              opened ? "scale-100 opacity-100" : "scale-[1.03] opacity-30 blur-[3px]"
            }`}
          />

          {!opened && (
            <div
              className={`absolute inset-0 flex flex-col items-center justify-center p-6 text-center transition-all duration-300 ${
                opening ? "scale-105 opacity-0" : "scale-100 opacity-100"
              }`}
              style={{
                background: isJournal
                  ? "radial-gradient(circle at 50% 42%, rgba(243,239,230,0.92), rgba(232,224,208,0.97))"
                  : "radial-gradient(circle at 50% 42%, rgba(36,22,17,0.82), rgba(14,9,8,0.94))",
              }}
            >
              <div
                className={`relative flex w-full max-w-md flex-col items-center rounded-xl border px-6 py-8 backdrop-blur-md ${
                  isJournal
                    ? "border-[#CFC8B8] bg-[#F8F5EE]/95 text-[#1D1B19] shadow-lg"
                    : "border-[#DFB468]/35 bg-[#1B120F]/85 text-[#F6EFE4] shadow-2xl"
                }`}
              >
                <span
                  className={`inline-flex items-center rounded-full border px-3 py-0.5 font-mono text-[11px] uppercase tracking-[0.22em] ${accentBadge}`}
                >
                  DEC 25 · 2026
                </span>

                {(recipient || sender) && (
                  <p
                    className={`mt-4 text-sm tracking-wide ${
                      isJournal ? "text-[#1F4336]" : "text-[#DFB468]"
                    }`}
                  >
                    {recipient && <span>{t("recipes.shelf.holiday.toLabel", { name: recipient })}</span>}
                    {recipient && sender && <span className="mx-2 opacity-60">·</span>}
                    {sender && <span>{t("recipes.shelf.holiday.fromLabel", { name: sender })}</span>}
                  </p>
                )}

                <h2 className="mt-3 font-serif text-2xl font-semibold tracking-tight sm:text-3xl">
                  {title}
                </h2>
                {tag && (
                  <p className="mt-2 max-w-sm text-xs leading-relaxed opacity-75 sm:text-sm">
                    {tag}
                  </p>
                )}

                <button
                  type="button"
                  disabled={!hydrated}
                  onClick={handleOpen}
                  className="group mt-7 inline-flex items-center gap-3 rounded-full border border-[#DFB468]/60 bg-[#7A1C24] px-6 py-3 text-sm font-medium text-[#FDF6E9] shadow-lg transition-all hover:scale-[1.03] hover:bg-[#8E222B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DFB468]"
                >
                  <span className="inline-block size-2 rounded-full bg-[#F3D38C] transition-transform group-hover:scale-125" />
                  <span>{ctaLabel}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <header className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
              {opened && (
                <button
                  type="button"
                  onClick={handleReplayEnvelope}
                  className={`rounded-full border px-2.5 py-0.5 text-xs transition-opacity hover:opacity-100 opacity-75 ${accentBadge}`}
                >
                  {t("recipes.shelf.holiday.replayEnvelope")}
                </button>
              )}
            </div>
            {tag && <p className="mt-1 text-sm opacity-75">{tag}</p>}
          </header>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={!hydrated}
              onClick={() => setPersonalizeOpen((v) => !v)}
            >
              {t("recipes.shelf.holiday.personalizeLink")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              icon={<Copy />}
              disabled={!hydrated}
              onClick={onCopyLink}
            >
              {t("recipes.shelf.copyLink")}
            </Button>
            <Button type="button" disabled={!hydrated} onClick={onUseTemplate}>
              {t(demo.templateId || demo.templateReference ? "recipes.shelf.useTemplate" : "recipes.shelf.makeSimilar")}
            </Button>
          </div>
        </div>

        {personalizeOpen && (
          <div
            className={`rounded-xl border p-4 ${
              isJournal
                ? "border-[#CFC8B8] bg-[#EFE9DC]/80"
                : "border-[#DFB468]/25 bg-[#1F1512]/80"
            }`}
          >
            <p className="text-xs font-medium opacity-80">
              {t("recipes.shelf.holiday.personalizeHint")}
            </p>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
              <input
                type="text"
                value={draftTo}
                onChange={(e) => setDraftTo(e.target.value)}
                placeholder={t("recipes.shelf.holiday.toPlaceholder")}
                maxLength={40}
                className={`rounded-md border px-3 py-2 text-sm outline-none ${
                  isJournal
                    ? "border-[#CFC8B8] bg-white text-[#1D1B19]"
                    : "border-[#DFB468]/30 bg-[#140E0C] text-[#F6EFE4]"
                }`}
              />
              <input
                type="text"
                value={draftFrom}
                onChange={(e) => setDraftFrom(e.target.value)}
                placeholder={t("recipes.shelf.holiday.fromPlaceholder")}
                maxLength={40}
                className={`rounded-md border px-3 py-2 text-sm outline-none ${
                  isJournal
                    ? "border-[#CFC8B8] bg-white text-[#1D1B19]"
                    : "border-[#DFB468]/30 bg-[#140E0C] text-[#F6EFE4]"
                }`}
              />
              <Button type="button" icon={<Copy />} onClick={handleCopyPersonalized}>
                {t("recipes.shelf.holiday.copyPersonalized")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
