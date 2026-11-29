import React, { useEffect, useState } from "react"
import { Player } from "@remotion/player"
import {
  Badge as KitBadge,
  BrowserFrame,
  CameraRig,
  Cursor,
  DeviceFrame,
  GlassCard,
  MotionKitThemeContext,
  NumberRoll,
  PathDraw,
  Reveal,
  STYLE_PRESETS,
  Spotlight,
  SpringBox,
  Stage,
  Stagger,
  Terminal,
  resolveMotionKitTokens,
  themeCssVars,
} from "@repurposer/video-remotion"
import { Copy, MessageSquarePlus, Play, Sparkles } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge-clean"
import { Button } from "@/components/ui/button-clean"
import { useOptionalWorkbench } from "./WorkbenchContext"

interface KitPrimitiveItem {
  id: string
  name: string
  name_zh: string
  category: "stage" | "motion" | "surfaces"
  summary: string
  summary_zh: string
  preview: React.FC
}

const DARK_TOKENS = resolveMotionKitTokens(STYLE_PRESETS.institutional_dark)
const LIGHT_TOKENS = resolveMotionKitTokens(STYLE_PRESETS.swiss_paper)

const KitFrame: React.FC<{ dark?: boolean; children: React.ReactNode }> = ({
  dark = true,
  children,
}) => {
  const tokens = dark ? DARK_TOKENS : LIGHT_TOKENS
  return (
    <MotionKitThemeContext.Provider value={tokens}>
      <div
        className="mk-deterministic relative h-full w-full overflow-hidden"
        style={{
          ...themeCssVars(tokens),
          background: tokens.canvasBg,
          color: tokens.ink,
          fontFamily: '"Noto Sans SC", system-ui, sans-serif',
        }}
      >
        {children}
      </div>
    </MotionKitThemeContext.Provider>
  )
}

const StagePreview: React.FC = () => (
  <KitFrame dark={false}>
    <Stage backdropStyle="architectural_grid" breathScale={0.025}>
      <div className="flex h-full items-center justify-center">
        <GlassCard variant="hairline" className="px-14 py-10 text-center">
          <div className="text-5xl font-bold tracking-tight">1920 × 1080 Stage</div>
          <div className="mt-3 text-2xl opacity-70">Unified responsive scale &amp; gentle drift</div>
        </GlassCard>
      </div>
    </Stage>
  </KitFrame>
)

const RevealStaggerPreview: React.FC = () => (
  <KitFrame dark>
    <Stage backdropStyle="ambient_mesh">
      <div className="flex h-full flex-col items-center justify-center gap-6 px-20">
        <Stagger stepFrames={8} startFrame={4} className="flex flex-col items-center gap-5">
          <Reveal from="bottom" durationFrames={16}>
            <KitBadge tone="accent">FRAME-DETERMINISTIC</KitBadge>
          </Reveal>
          <Reveal from="mask" durationFrames={18}>
            <div className="text-6xl font-bold tracking-tight">Reveal + Stagger</div>
          </Reveal>
          <Reveal from="bottom" durationFrames={18}>
            <div className="text-3xl opacity-75">Zero CSS transition drift across every frame</div>
          </Reveal>
        </Stagger>
      </div>
    </Stage>
  </KitFrame>
)

const SpringNumberPreview: React.FC = () => (
  <KitFrame dark>
    <Stage backdropStyle="ambient_mesh">
      <div className="flex h-full items-center justify-center">
        <SpringBox delayFrames={4} damping={14} stiffness={140}>
          <GlassCard variant="glass" className="px-20 py-14 text-center">
            <div className="text-2xl uppercase tracking-widest opacity-60">Throughput</div>
            <NumberRoll
              from={0}
              to={99.8}
              decimals={1}
              suffix="%"
              startFrame={8}
              durationFrames={45}
              className="mt-2 block text-8xl font-black"
            />
          </GlassCard>
        </SpringBox>
      </div>
    </Stage>
  </KitFrame>
)

const PathDrawPreview: React.FC = () => (
  <KitFrame dark>
    <Stage backdropStyle="ambient_mesh">
      <div className="flex h-full items-center justify-center">
        <svg viewBox="0 0 900 320" className="w-[75%]">
          <PathDraw
            d="M 40 260 C 180 240, 260 120, 420 150 C 560 175, 660 60, 860 40"
            stroke="#14B8A6"
            strokeWidth={10}
            startFrame={6}
            durationFrames={54}
          />
        </svg>
      </div>
    </Stage>
  </KitFrame>
)

const CameraRigPreview: React.FC = () => (
  <KitFrame dark={false}>
    <Stage backdropStyle="editorial_paper">
      <CameraRig
        keyframes={[
          { atFrame: 0, scale: 1, x: 0, y: 0 },
          { atFrame: 40, scale: 1.24, x: -90, y: -40 },
          { atFrame: 80, scale: 1.04, x: 40, y: 20 },
        ]}
      >
        <div className="flex h-full items-center justify-center gap-8">
          <GlassCard variant="editorial" className="w-[460px] p-10">
            <div className="text-3xl font-bold">CameraRig 2D</div>
            <div className="mt-2 text-xl opacity-70">Smooth pan &amp; focal zoom</div>
          </GlassCard>
          <GlassCard variant="hairline" className="w-[460px] p-10">
            <div className="text-3xl font-bold">Keyframe Driven</div>
            <div className="mt-2 text-xl opacity-70">Exact pixel parity in MP4</div>
          </GlassCard>
        </div>
      </CameraRig>
    </Stage>
  </KitFrame>
)

const BrowserDevicePreview: React.FC = () => (
  <KitFrame dark>
    <Stage backdropStyle="ambient_mesh">
      <div className="flex h-full items-center justify-center gap-10 px-16 py-14">
        <BrowserFrame url="https://studio.rookie.ai" loadingProgress={0.85} className="h-[580px] w-[960px]">
          <div className="flex h-full items-center justify-center text-4xl font-semibold">
            BrowserFrame + DeviceFrame
          </div>
        </BrowserFrame>
        <DeviceFrame variant="phone" style={{ width: 280, height: 540 }}>
          <div className="flex h-full items-center justify-center bg-[#0A0F16] text-2xl font-semibold text-white">
            Mobile
          </div>
        </DeviceFrame>
      </div>
    </Stage>
  </KitFrame>
)

const GlassTerminalPreview: React.FC = () => (
  <KitFrame dark>
    <Stage backdropStyle="ambient_mesh">
      <div className="flex h-full items-center justify-center px-24">
        <Terminal
          title="rookie-render"
          lines={[
            "$ pnpm build --filter @repurposer/motion-kit",
            "✓ 12 frame-deterministic primitives compiled",
            "✓ single-tree render verified in 6.4s",
          ]}
          className="w-[1100px]"
        />
      </div>
    </Stage>
  </KitFrame>
)

const CursorSpotlightPreview: React.FC = () => (
  <KitFrame dark>
    <Stage backdropStyle="ambient_mesh">
      <div className="flex h-full items-center justify-center">
        <GlassCard variant="glass" className="px-16 py-10">
          <div className="text-4xl font-bold">Export 1080p MP4</div>
        </GlassCard>
      </div>
      <Spotlight x={960} y={540} radius={240} dimOpacity={0.55} />
      <Cursor
        points={[
          { atFrame: 0, x: 520, y: 740 },
          { atFrame: 35, x: 960, y: 540 },
          { atFrame: 42, x: 960, y: 540, click: true },
          { atFrame: 75, x: 960, y: 540 },
        ]}
      />
    </Stage>
  </KitFrame>
)

const KIT_ITEMS: KitPrimitiveItem[] = [
  {
    id: "Stage+GridBackdrop",
    name: "Stage & GridBackdrop",
    name_zh: "舞台容器与网格基底",
    category: "stage",
    summary: "1920×1080 normalized canvas scaling with subtle breathing drift and Swiss grid / paper / glow backdrops.",
    summary_zh: "统一 1920×1080 规范画布缩放、微呼吸运镜与瑞士网格/纸感/柔光基底。",
    preview: StagePreview,
  },
  {
    id: "Reveal+Stagger",
    name: "Reveal & Stagger",
    name_zh: "帧驱动入场与交错节奏",
    category: "motion",
    summary: "Directional slide/mask entrance and deterministic staggered rhythm with zero CSS transition drift.",
    summary_zh: "方向滑入/遮罩揭示与严格帧驱动交错节拍，彻底杜绝 CSS 过渡飘帧。",
    preview: RevealStaggerPreview,
  },
  {
    id: "SpringBox+NumberRoll",
    name: "SpringBox & NumberRoll",
    name_zh: "弹簧容器与数字滚动",
    category: "motion",
    summary: "Physical spring entrance paired with crisp tabular numeric count-up interpolation.",
    summary_zh: "物理弹簧入场配合等宽数字滚动计数，适合指标、财务与数据展示。",
    preview: SpringNumberPreview,
  },
  {
    id: "PathDraw",
    name: "PathDraw",
    name_zh: "SVG 路径绘制演化",
    category: "motion",
    summary: "Frame-accurate SVG stroke reveal powered by @remotion/paths evolvePath.",
    summary_zh: "基于 @remotion/paths 的逐帧 SVG 路径描边演化，适合流程图连线与折线图。",
    preview: PathDrawPreview,
  },
  {
    id: "CameraRig",
    name: "CameraRig",
    name_zh: "2D 推拉移镜头系统",
    category: "motion",
    summary: "Keyframe-driven 2D camera pan and focal zoom with smooth cubic easing.",
    summary_zh: "关键帧驱动的 2D 焦距推拉与镜头平移，浏览器与导出逐帧一致。",
    preview: CameraRigPreview,
  },
  {
    id: "BrowserFrame+DeviceFrame",
    name: "BrowserFrame & DeviceFrame",
    name_zh: "浏览器与设备壳体",
    category: "surfaces",
    summary: "Clean affectUI browser window (URL bar + loading bar) and laptop/phone device mockups.",
    summary_zh: "干净现代的浏览器窗口（地址栏+加载条）与桌面/手机设备画框壳体。",
    preview: BrowserDevicePreview,
  },
  {
    id: "GlassCard+Badge+Terminal",
    name: "GlassCard, Badge & Terminal",
    name_zh: "卡片、徽章与终端窗口",
    category: "surfaces",
    summary: "Glass, hairline, editorial, and brutal card surfaces alongside typed frame-driven Terminal.",
    summary_zh: "磨砂、发丝线、杂志与海报卡片壳体，以及逐帧打字终端窗口。",
    preview: GlassTerminalPreview,
  },
  {
    id: "Cursor+Spotlight",
    name: "Cursor & Spotlight",
    name_zh: "交互光标与聚光灯",
    category: "surfaces",
    summary: "Keyframe cursor trail with click ripple and radial spotlight focus mask.",
    summary_zh: "关键帧指针轨迹、点击波纹反馈与径向聚光灯聚焦遮罩。",
    preview: CursorSpotlightPreview,
  },
]

export default function MotionKitPreviewPanel({
  view = "grid",
  query = "",
  category = "",
  onCategoriesChange,
  onCountChange,
  onUsePreset,
}: {
  view?: "grid" | "list"
  query?: string
  category?: string
  onCategoriesChange?: (categories: { value: string; label: string }[]) => void
  onCountChange?: (count: number) => void
  onUsePreset?: (instruction: string) => void
}) {
  const { t, i18n } = useTranslation()
  const workbench = useOptionalWorkbench()
  const [active, setActive] = useState<string | null>(null)
  const zh = i18n.language.startsWith("zh")

  const categoryLabel = (value: string) =>
    t(`visualGallery.categories.${value}`, { defaultValue: value })

  useEffect(() => {
    onCategoriesChange?.([
      { value: "stage", label: categoryLabel("stage") },
      { value: "motion", label: categoryLabel("motion") },
      { value: "surfaces", label: categoryLabel("surfaces") },
    ])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i18n.language])

  const needle = query.trim().toLowerCase()
  const filtered = KIT_ITEMS.filter(
    (item) =>
      (!category || item.category === category) &&
      [item.id, item.name, item.name_zh, item.summary, item.summary_zh, categoryLabel(item.category)]
        .join(" ")
        .toLowerCase()
        .includes(needle),
  )

  useEffect(() => {
    onCountChange?.(filtered.length)
  }, [filtered.length, onCountChange])

  const handleAction = (item: KitPrimitiveItem, title: string) => {
    const instruction = t("visualGallery.kitInstruction", { name: title, id: item.id })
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

  const handleCopy = (item: KitPrimitiveItem, title: string) => {
    const instruction = t("visualGallery.kitInstruction", { name: title, id: item.id })
    void navigator.clipboard?.writeText(instruction).then(() => {
      toast.success(t("common.copied"))
    })
  }

  const renderPreview = (item: KitPrimitiveItem) => {
    const isActive = active === item.id
    return (
      <div className="relative grid aspect-video w-full place-items-center overflow-hidden rounded-md bg-muted">
        {isActive ? (
          <Player
            component={item.preview}
            durationInFrames={90}
            fps={30}
            compositionWidth={1920}
            compositionHeight={1080}
            style={{ width: "100%" }}
            autoPlay
            loop
            initiallyMuted
            acknowledgeRemotionLicense
            numberOfSharedAudioTags={0}
          />
        ) : (
          <button
            type="button"
            onClick={() => setActive(item.id)}
            aria-label={t("chat.candidates.playPreset", { title: zh ? item.name_zh : item.name })}
            className="absolute inset-0 grid place-items-center px-3 text-center text-muted-foreground"
          >
            <span className="max-w-full truncate text-[11px] font-medium">{item.id}</span>
            <Play className="absolute right-2 bottom-2 size-3" />
          </button>
        )}
      </div>
    )
  }

  if (view === "list") {
    return (
      <section aria-label={t("visualGallery.kit")}>
        <div className="ui-th-table-frame !w-full">
          <table className="ui-th-table ui-th-table--middle">
            <thead className="ui-th-table__head">
              <tr>
                <th className="ui-th-table__th w-44">{t("presetsPage.colPreview")}</th>
                <th className="ui-th-table__th">{t("presetsPage.colName")}</th>
                <th className="ui-th-table__th">{t("presetsPage.colCategory")}</th>
                <th className="ui-th-table__th">{t("presetsPage.colSummary")}</th>
                <th className="ui-th-table__th text-right">{t("presetsPage.colActions")}</th>
              </tr>
            </thead>
            <tbody className="ui-th-table__body">
              {filtered.map((item) => {
                const title = zh ? item.name_zh : item.name
                const alternate = zh ? item.name : item.name_zh
                return (
                  <tr
                    key={item.id}
                    className="ui-th-table__row"
                    onMouseEnter={() => setActive(item.id)}
                    onMouseLeave={() => setActive(null)}
                  >
                    <td className="ui-th-table__td w-44">{renderPreview(item)}</td>
                    <td className="ui-th-table__td">
                      <div className="font-medium text-foreground">{title}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">{alternate}</div>
                    </td>
                    <td className="ui-th-table__td">
                      <Badge size="sm">{categoryLabel(item.category)}</Badge>
                    </td>
                    <td className="ui-th-table__td max-w-sm text-xs text-muted-foreground">
                      {zh ? item.summary_zh : item.summary}
                    </td>
                    <td className="ui-th-table__td whitespace-nowrap text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {!workbench ? (
                          <Button variant="ghost" size="sm" icon={<Copy size={13} />} onClick={() => handleCopy(item, title)}>
                            {t("common.copy")}
                          </Button>
                        ) : null}
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={workbench ? <MessageSquarePlus size={13} /> : <Sparkles size={13} />}
                          onClick={() => handleAction(item, title)}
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
      </section>
    )
  }

  return (
    <section aria-label={t("visualGallery.kit")}>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
        {filtered.map((item) => {
          const title = zh ? item.name_zh : item.name
          const alternate = zh ? item.name : item.name_zh
          return (
            <article
              key={item.id}
              aria-label={title}
              onMouseEnter={() => setActive(item.id)}
              onMouseLeave={() => setActive(null)}
              className="flex flex-col gap-3 rounded-xl border border-subtle bg-card p-3 text-foreground"
            >
              {renderPreview(item)}
              <div className="min-w-0 flex-1">
                <Badge size="sm">{categoryLabel(item.category)}</Badge>
                <h3 className="mt-1.5 text-sm font-semibold">{title}</h3>
                <p className="text-xs text-muted-foreground">{alternate}</p>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  {zh ? item.summary_zh : item.summary}
                </p>
              </div>
              <div className="mt-auto flex items-center justify-end gap-1.5 border-t border-subtle pt-2">
                {!workbench ? (
                  <Button variant="ghost" size="sm" icon={<Copy size={13} />} onClick={() => handleCopy(item, title)}>
                    {t("common.copy")}
                  </Button>
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  icon={workbench ? <MessageSquarePlus size={13} /> : <Sparkles size={13} />}
                  onClick={() => handleAction(item, title)}
                >
                  {workbench ? t("soundLab.cite") : t("presetsPage.usePreset")}
                </Button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
