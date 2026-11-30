import React, { type CSSProperties, type ReactNode } from "react";
import { OffthreadVideo } from "remotion";
import type { BackdropStyle } from "../engine/backdrop";
import { cueProgress, easeOutQuart, springOut } from "../engine/math";
import {
  resolveBlockStyle,
  type CardTreatment,
  type HeadlineTreatment,
  type ResolvedBlockStyle,
  type ResolvedStyleTokens,
} from "../engine/styles";
import { Stage as KitStage } from "../kit/stage";
import { MotionKitThemeContext, resolveMotionKitTokens } from "../kit/tokens";

export interface StudioStyle {
  theme?: "dark" | "light" | null;
  accent_color?: string | null;
  backdrop_style?: BackdropStyle | null;
  show_backdrop?: boolean;
}

export interface FrameMediaResource {
  url: string;
  content_type: string;
  source_start_frame?: number;
  source_end_frame?: number;
  muted?: boolean;
  gain_db?: number;
  playback_rate?: number;
}

export interface Frame {
  fps: number;
  cueOffsetFrames: number;
  width: number;
  height: number;
  tSec: number;
  durSec: number;
  scaleUnit: number;
  fontFamily: string;
  resources: string[];
  mediaResources?: FrameMediaResource[];
  compositionStyle?: ResolvedStyleTokens;
}

// The composition supplies its render-aware image adapter; frame props remain serializable.
export const ImageAdapter =
  React.createContext<React.ElementType<{ src: string; style?: CSSProperties }>>("img");

export function PinnedImage({ src, fit = "cover" }: { src: string; fit?: "contain" | "cover" }): React.JSX.Element {
  const Image = React.useContext(ImageAdapter);
  return (
    <Image src={src} style={{ width: "100%", height: "100%", display: "block", objectFit: fit, objectPosition: fit === "cover" ? "top" : "center" }} />
  );
}

export function PinnedMedia({
  resource,
  fallbackUrl,
  fit = "cover",
  forceMuted = false,
  style,
}: {
  resource?: FrameMediaResource;
  fallbackUrl?: string;
  fit?: "contain" | "cover";
  forceMuted?: boolean;
  style?: CSSProperties;
}): React.JSX.Element | null {
  const Image = React.useContext(ImageAdapter);
  const url = resource?.url ?? fallbackUrl;
  if (!url) return null;
  const mediaStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    display: "block",
    objectFit: fit,
    ...style,
  };
  if (resource?.content_type.startsWith("video/")) {
    const muted = forceMuted || (resource.muted ?? true);
    const gainDb = resource.gain_db ?? 0;
    const volume = muted ? 0 : Math.pow(10, gainDb / 20);
    return (
      <OffthreadVideo
        src={url}
        startFrom={resource.source_start_frame ?? 0}
        endAt={resource.source_end_frame}
        playbackRate={resource.playback_rate ?? 1}
        muted={muted}
        volume={volume}
        style={mediaStyle}
      />
    );
  }
  return <Image src={url} style={mediaStyle} />;
}

export interface Palette {
  ink: string;
  secondary: string;
  surface: string;
  canvasBg: string;
  line: string;
  accent: string;
  accentSecondary: string;
  accentInk: string;
  accentText: string;
  tint: string;
  cardTreatment: CardTreatment;
  headlineTreatment: HeadlineTreatment;
  headingWeight: 700 | 900;
  tokens: ResolvedBlockStyle;
}

export function palette(style: StudioStyle, compositionStyle?: ResolvedStyleTokens): Palette {
  const tokens = resolveBlockStyle(compositionStyle, style, {
    theme: "dark",
    accent: "#14B8A6",
    backdrop_style: "ambient_mesh",
  });
  return {
    ink: tokens.ink,
    secondary: tokens.secondaryInk,
    surface: tokens.surfaceBg,
    canvasBg: tokens.canvasBg,
    line: tokens.lineColor,
    accent: tokens.accent,
    accentSecondary: tokens.accentSecondary,
    accentInk: tokens.accentInk,
    accentText: tokens.accentText,
    tint: tokens.tint,
    cardTreatment: tokens.cardTreatment,
    headlineTreatment: tokens.headlineTreatment,
    headingWeight: tokens.headingWeight,
    tokens,
  };
}

// Layout uses a 1920 × 1080 design space inside the shared Motion Kit backdrop & theme tokens.
export function Stage({
  style,
  frame,
  children,
}: {
  style: StudioStyle;
  frame: Frame;
  children: ReactNode;
}): React.JSX.Element {
  const tokens = resolveMotionKitTokens(frame.compositionStyle, {
    theme: style.theme, accent: style.accent_color, backdropStyle: style.backdrop_style,
  });
  return (
    <MotionKitThemeContext.Provider value={tokens}>
      <KitStage className="mk-deterministic tabular-nums" showBackdrop={style.show_backdrop !== false}
        style={{fontFamily: frame.fontFamily}}>
        {children}
      </KitStage>
    </MotionKitThemeContext.Provider>
  );
}

// Budget both line width and height for replacement text, including unbroken CJK.
export function typeSize(text: string, ideal: number, width: number, lines = 1): number {
  const ems = Array.from(text).reduce((sum, ch) => sum + (/^[\x20-\x7e]$/.test(ch) ? 0.73 : 1.05), 0);
  return Math.min(ideal, Math.floor((width * (lines === 1 ? 1 : lines * 0.82)) / Math.max(1, ems)));
}

export function activeFocusStyle(tSec: number, itemTimes: number[], index: number, durSec: number) {
  const start = itemTimes[index];
  const next = Math.min(...itemTimes.filter((at, i) => at > start || (at === start && i > index)));
  const enter = easeOutQuart(cueProgress(tSec, start, 0.22));
  const past = next <= tSec ? easeOutQuart(cueProgress(tSec, next, 0.22)) : 0;
  const settleAt = Math.max(durSec - 0.5, ...itemTimes);
  const settle = easeOutQuart(cueProgress(tSec, settleAt, Math.min(0.35, durSec - settleAt)));
  return { opacity: 1 - 0.22 * past * (1 - settle),
    scale: 1 + (0.025 * enter * (1 - past) - 0.01 * past) * (1 - settle) };
}

export function appear(tSec: number, start: number, focus = { opacity: 1, scale: 1 }): CSSProperties {
  const elapsed = tSec - start;
  return {
    opacity: focus.opacity * easeOutQuart(cueProgress(tSec, start, 0.32)),
    scale: focus.scale,
    transform: `translateY(${(1 - springOut(elapsed)) * 28}px)`,
  };
}

export function itemTime(cue: number | null | undefined, index: number, count: number, dur: number): number {
  return cue ?? 0.25 + (index * Math.max(0, dur * 0.72 - 0.25)) / Math.max(count - 1, 1);
}

export function Heading({
  title,
  eyebrow,
  colors,
}: {
  title?: string | null;
  eyebrow?: string | null;
  colors: Palette;
}): React.JSX.Element {
  return (
    <header className="absolute inset-x-[132px] top-[100px]">
      <div className="mb-5 h-px w-full bg-(--mk-line)"><div className="h-[2px] w-20 bg-(--mk-accent)" /></div>
      {eyebrow && <div className="text-[22px] font-semibold tracking-[.12em] text-(--mk-accent-text) uppercase">{eyebrow}</div>}
      {title && <div className="mt-4 leading-[1.08] tracking-[-.045em]"
        style={{fontSize: typeSize(title, 72, 1640, 2), fontWeight: colors.headingWeight}}>{title}</div>}
    </header>
  );
}
