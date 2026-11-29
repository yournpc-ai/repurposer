import React from "react";
import { useVideoConfig } from "remotion";

import {
  resolveBlockStyle,
  type BackdropStyle,
  type CardTreatment,
  type ResolvedStyleTokens,
} from "../engine/styles";
import { CustomComponentScopeContext } from "./scope";

export interface MotionKitTokens {
  theme: "dark" | "light";
  isDark: boolean;
  canvasBg: string;
  surface: string;
  ink: string;
  inkMuted: string;
  line: string;
  accent: string;
  accentSecondary: string;
  accentInk: string;
  accentText: string;
  cardTreatment: CardTreatment;
  headingWeight: 700 | 900;
  backdropStyle: BackdropStyle;
}

export function resolveMotionKitTokens(
  compositionStyle?: ResolvedStyleTokens,
  override?: { theme?: "dark" | "light" | null; accent?: string | null; backdropStyle?: BackdropStyle | null },
): MotionKitTokens {
  const resolved = resolveBlockStyle(
    compositionStyle,
    {
      theme: override?.theme ?? null,
      accent_color: override?.accent ?? null,
      backdrop_style: override?.backdropStyle ?? null,
    },
    {
      theme: "dark",
      accent: "#14B8A6",
      backdrop_style: "ambient_mesh",
    },
  );
  return {
    theme: resolved.theme,
    isDark: resolved.isDark,
    canvasBg: resolved.canvasBg,
    surface: resolved.surfaceBg,
    ink: resolved.ink,
    inkMuted: resolved.secondaryInk,
    line: resolved.lineColor,
    accent: resolved.accent,
    accentSecondary: resolved.accentSecondary,
    accentInk: resolved.accentInk,
    accentText: resolved.accentText,
    cardTreatment: resolved.cardTreatment,
    headingWeight: resolved.headingWeight,
    backdropStyle: resolved.backdropStyle,
  };
}

export const DEFAULT_MOTION_KIT_TOKENS: MotionKitTokens = resolveMotionKitTokens();

export const MotionKitThemeContext = React.createContext<MotionKitTokens>(DEFAULT_MOTION_KIT_TOKENS);

export function useThemeTokens(): MotionKitTokens {
  return React.useContext(MotionKitThemeContext);
}

/**
 * Clip-scoped video configuration. Reads CustomComponentScopeContext first so
 * custom TSX clips receive their exact clip duration/dimensions rather than the
 * enclosing movie's full timeline duration.
 */
export function useClipConfig(): { width: number; height: number; fps: number; durationInFrames: number } {
  const scope = React.useContext(CustomComponentScopeContext);
  const config = useVideoConfig();
  if (scope) {
    return {
      width: scope.width,
      height: scope.height,
      fps: scope.fps,
      durationInFrames: scope.durationInFrames,
    };
  }
  return {
    width: config.width,
    height: config.height,
    fps: config.fps,
    durationInFrames: config.durationInFrames,
  };
}

export function themeCssVars(tokens: MotionKitTokens): React.CSSProperties {
  return {
    "--mk-bg": tokens.canvasBg,
    "--mk-surface": tokens.surface,
    "--mk-ink": tokens.ink,
    "--mk-ink-muted": tokens.inkMuted,
    "--mk-line": tokens.line,
    "--mk-accent": tokens.accent,
    "--mk-accent-secondary": tokens.accentSecondary,
    "--mk-accent-ink": tokens.accentInk,
    "--mk-accent-text": tokens.accentText,
  } as React.CSSProperties;
}
