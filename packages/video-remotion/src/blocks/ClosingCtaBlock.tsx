import React from "react";
import { Img } from "remotion";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";

import { studioInk, type BackdropStyle } from "../engine/backdrop";
import { clamp01, easeOutCubic, easeOutQuart, hexToRgba, springOut } from "../engine/math";
import { resolveBlockStyle, type ResolvedStyleTokens } from "../engine/styles";
import { GridBackdrop } from "../kit/stage";
import { MotionKitThemeContext, themeCssVars, type MotionKitTokens } from "../kit/tokens";
import { fontStack, resolveResourceUrl } from "./legacyHelpers";

export interface ClosingCtaProps {
  brand_name: string;
  tagline: string;
  cta_label?: string | null;
  url_text?: string | null;
  theme?: "light" | "dark" | null;
  accent_color?: string | null;
  entrance_duration_s?: number;
  logo_surface?: "light_pill" | "raw";
  backdrop_style?: BackdropStyle | null;
  show_backdrop?: boolean;
}

/**
 * Closing CTA card rebuilt on L1 (Tailwind v4 + Hugeicons) & L2 Motion Kit
 * tokens/backdrop, with guaranteed dark/light contrast across all 4 styles.
 */
export const ClosingCtaBlock: React.FC<{
  clip: VideoClip & { object: VideoMotionBlockObject };
  fonts: VideoSpec["fonts"];
  compositionStyle?: ResolvedStyleTokens;
  fps: number;
  frame: number;
}> = ({ clip, fonts, compositionStyle, fps, frame }) => {
  const obj = clip.object;
  const props = obj.props as unknown as ClosingCtaProps;

  const width = obj.layout.width;
  const height = obj.layout.height;
  const scaleUnit = Math.min(width / 1920, height / 1080);
  const durationFrames = Math.max(1, clip.end_frame - clip.start_frame);
  const tSec = frame / fps;
  const progressAll = clamp01(frame / Math.max(1, durationFrames - 1));

  const tokens = resolveBlockStyle(compositionStyle, props, {
    theme: "dark",
    accent: "#14B8A6",
    backdrop_style: "ambient_mesh",
  });
  const isDark = tokens.isDark;
  const accent = tokens.accent;
  const showBackdrop = props.show_backdrop ?? true;
  const entranceDur = Math.max(0.25, props.entrance_duration_s ?? 0.9);
  const logoSurface = props.logo_surface ?? "light_pill";
  const logoUrl = resolveResourceUrl(clip, obj, 0);

  const kitTokens: MotionKitTokens = {
    theme: tokens.theme,
    isDark,
    canvasBg: tokens.hasCompositionStyle ? tokens.canvasBg : isDark ? "#070B11" : "#F5F7FA",
    surface: tokens.surfaceBg,
    ink: tokens.hasCompositionStyle ? tokens.ink : isDark ? "#F8FAFC" : "#0F172A",
    inkMuted: tokens.hasCompositionStyle ? tokens.secondaryInk : isDark ? "#BFCAD3" : "#3A474C",
    line: tokens.lineColor,
    accent,
    accentSecondary: tokens.accentSecondary,
    accentInk: tokens.accentInk,
    accentText: tokens.accentText,
    backdropStyle: tokens.backdropStyle,
    cardTreatment: tokens.cardTreatment,
    headingWeight: tokens.hasCompositionStyle ? tokens.headingWeight : 700,
  };

  const tickColor = tokens.hasCompositionStyle
    ? hexToRgba(tokens.lineColor, 0.55)
    : isDark
      ? "rgba(255, 255, 255, 0.16)"
      : "rgba(15, 23, 42, 0.16)";

  const brandT = springOut(tSec, 12.0, 0.82);
  const brandOp = easeOutCubic(tSec / Math.max(0.22, entranceDur * 0.45));
  const dividerT = easeOutQuart((tSec - entranceDur * 0.22) / 0.55);
  const tagT = easeOutQuart((tSec - entranceDur * 0.3) / 0.55);
  const ctaT = springOut(Math.max(0, tSec - entranceDur * 0.48), 11.5, 0.82);
  const ctaOp = easeOutCubic((tSec - entranceDur * 0.48) / 0.36);
  const shimmerPos = -30 + easeOutQuart((tSec - entranceDur * 0.85) / 1.1) * 160;
  const arrowNudge = Math.sin(progressAll * Math.PI * 2) * 4;

  const isEditorial = tokens.hasCompositionStyle && tokens.cardTreatment === "editorial_rule";
  const isBrutal = tokens.hasCompositionStyle && tokens.cardTreatment === "brutal_offset";
  const isSwiss = tokens.hasCompositionStyle && tokens.cardTreatment === "minimal_hairline";
  const swissPillInk = isDark ? kitTokens.canvasBg : "#FFFFFF";

  const pillBg = isEditorial || isBrutal
    ? accent
    : isSwiss
      ? kitTokens.ink
      : isDark
        ? "rgba(15, 25, 34, 0.92)"
        : "#0F172A";
  const pillBorder = isEditorial
    ? `2px solid ${kitTokens.line}`
    : isBrutal
      ? `2px solid ${kitTokens.ink}`
      : isSwiss
        ? `1.5px solid ${kitTokens.ink}`
        : `1px solid ${hexToRgba(accent, 0.55)}`;
  const pillShadow = isEditorial
    ? `5px 5px 0px ${kitTokens.line}`
    : isBrutal
      ? `6px 6px 0px ${kitTokens.accentSecondary}`
      : isSwiss
        ? "none"
        : `0 20px 52px ${hexToRgba(accent, isDark ? 0.24 : 0.18)}`;
  const pillLabelColor =
    isEditorial || isBrutal ? kitTokens.accentInk : isSwiss ? swissPillInk : studioInk(accent, true);
  const pillUrlColor =
    isEditorial || isBrutal ? kitTokens.accentInk : isSwiss ? swissPillInk : "#F8FAFC";
  const pillDividerColor = isEditorial
    ? hexToRgba(kitTokens.accentInk, 0.35)
    : isSwiss
      ? hexToRgba(swissPillInk, 0.28)
      : "rgba(255,255,255,0.28)";
  const pillArrowColor = isEditorial || isBrutal ? kitTokens.accentInk : isSwiss ? swissPillInk : accent;

  return (
    <MotionKitThemeContext.Provider value={kitTokens}>
      <div
        className="mk-deterministic relative h-full w-full overflow-hidden"
        style={{
          ...themeCssVars(kitTokens),
          background: showBackdrop ? kitTokens.canvasBg : "transparent",
          fontFamily: fontStack(fonts),
        }}
      >
        {showBackdrop ? (
          <GridBackdrop
            theme={kitTokens.theme}
            accent={accent}
            canvasBg={tokens.hasCompositionStyle ? kitTokens.canvasBg : undefined}
            lineColor={tokens.hasCompositionStyle ? kitTokens.line : undefined}
            style={kitTokens.backdropStyle}
          />
        ) : null}

        {/* Normalized 1920x1080 design canvas */}
        <div
          className="absolute top-1/2 left-1/2 flex h-[1080px] w-[1920px] flex-col items-center justify-center px-[140px] py-[80px] text-center"
          style={{
            transform: `translate(-50%, -50%) scale(${scaleUnit})`,
            gap: 28,
            boxSizing: "border-box",
          }}
        >
          {/* Studio corner registration marks */}
          {showBackdrop ? (
            <>
              <span className="pointer-events-none absolute top-[52px] left-[52px] h-5 w-5" style={{ borderTop: `1.5px solid ${tickColor}`, borderLeft: `1.5px solid ${tickColor}` }} />
              <span className="pointer-events-none absolute top-[52px] right-[52px] h-5 w-5" style={{ borderTop: `1.5px solid ${tickColor}`, borderRight: `1.5px solid ${tickColor}` }} />
              <span className="pointer-events-none absolute bottom-[52px] left-[52px] h-5 w-5" style={{ borderBottom: `1.5px solid ${tickColor}`, borderLeft: `1.5px solid ${tickColor}` }} />
              <span className="pointer-events-none absolute right-[52px] bottom-[52px] h-5 w-5" style={{ borderBottom: `1.5px solid ${tickColor}`, borderRight: `1.5px solid ${tickColor}` }} />
            </>
          ) : null}

          {/* Logo or minimal emblem */}
          {logoUrl ? (
            <div
              className="inline-flex items-center justify-center"
              style={{
                opacity: brandOp,
                transform: `translateY(${(1 - brandT) * 20}px) scale(${0.94 + 0.06 * brandT})`,
                ...(logoSurface === "light_pill"
                  ? {
                      background: "#FFFFFF",
                      padding: "14px 28px",
                      borderRadius: 18,
                      border: "1px solid rgba(15, 23, 42, 0.08)",
                      boxShadow: "0 16px 44px rgba(0, 0, 0, 0.28)",
                    }
                  : {}),
              }}
            >
              <Img
                src={logoUrl}
                style={{ maxHeight: 72, maxWidth: 260, objectFit: "contain" }}
              />
            </div>
          ) : (
            <div
              className="inline-flex items-center gap-2.5"
              style={{
                opacity: brandOp,
                transform: `translateY(${(1 - brandT) * 16}px)`,
              }}
            >
              <span
                className="inline-block h-2.5 w-2.5 rotate-45 rounded-[3px]"
                style={{ background: accent }}
              />
              <span
                className="h-[2px] rounded-xs"
                style={{
                  width: Math.round(38 * dividerT),
                  background: hexToRgba(accent, 0.6),
                }}
              />
            </div>
          )}

          {/* Brand title */}
          <div className="overflow-hidden pb-1.5">
            <div
              style={{
                fontSize: 84,
                fontWeight: kitTokens.headingWeight,
                lineHeight: 1.04,
                letterSpacing: `${-0.035 + (1 - clamp01(brandT)) * 0.015}em`,
                color: kitTokens.ink,
                textShadow: isBrutal ? `4px 4px 0px ${accent}` : undefined,
                opacity: brandOp,
                transform: `translateY(${(1 - brandT) * 90}%)`,
              }}
            >
              {props.brand_name}
            </div>
          </div>

          {/* Expanding precision hairline */}
          <div
            style={{
              width: 132,
              height: isEditorial || isBrutal ? 5 : 3,
              borderRadius: isEditorial || isBrutal || isSwiss ? 0 : 99,
              background: isEditorial
                ? kitTokens.line
                : isBrutal
                  ? kitTokens.accentSecondary
                  : `linear-gradient(90deg, transparent, ${accent}, transparent)`,
              transform: `scaleX(${dividerT})`,
              opacity: dividerT,
            }}
          />

          {/* Tagline */}
          <div className="max-w-[980px] overflow-hidden">
            <div
              style={{
                fontSize: 30,
                fontWeight: 400,
                lineHeight: 1.44,
                letterSpacing: "-0.01em",
                color: kitTokens.inkMuted,
                opacity: tagT,
                transform: `translateY(${(1 - tagT) * 24}px)`,
              }}
            >
              {props.tagline}
            </div>
          </div>

          {/* CTA / URL capsule */}
          {props.cta_label || props.url_text ? (
            <div
              className="relative mt-3 inline-flex items-center gap-4 overflow-hidden px-8 py-4"
              style={{
                borderRadius: isEditorial ? 4 : isBrutal ? 2 : isSwiss ? 6 : 999,
                background: pillBg,
                border: pillBorder,
                boxShadow: pillShadow,
                opacity: ctaOp,
                transform: `translateY(${(1 - ctaT) * 24}px) scale(${0.95 + 0.05 * ctaT})`,
              }}
            >
              {!isEditorial && !isBrutal && !isSwiss ? (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-[28%]"
                  style={{
                    left: `${shimmerPos}%`,
                    background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.12), transparent)",
                  }}
                />
              ) : null}

              {props.cta_label ? (
                <span
                  style={{
                    fontSize: 18,
                    fontWeight: kitTokens.headingWeight === 900 ? 900 : 600,
                    letterSpacing: "0.02em",
                    color: pillLabelColor,
                  }}
                >
                  {props.cta_label}
                </span>
              ) : null}

              {props.cta_label && props.url_text ? (
                <span
                  style={{
                    width: isEditorial ? 2 : 1,
                    height: 18,
                    background: pillDividerColor,
                  }}
                />
              ) : null}

              {props.url_text ? (
                <span
                  style={{
                    fontSize: 21,
                    fontWeight: kitTokens.headingWeight === 900 ? 900 : 600,
                    letterSpacing: "0.01em",
                    color: pillUrlColor,
                  }}
                >
                  {props.url_text}
                </span>
              ) : null}

              <span
                className="inline-flex items-center"
                style={{ transform: `translateX(${arrowNudge}px)` }}
              >
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  size={20}
                  strokeWidth={2.2}
                  color={pillArrowColor}
                />
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </MotionKitThemeContext.Provider>
  );
};
