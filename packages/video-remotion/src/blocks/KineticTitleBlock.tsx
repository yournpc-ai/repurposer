import React from "react";
import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";
import { clamp01, easeOutCubic, easeOutQuart, hexToRgba, springOut } from "../engine/math";
import { studioInk } from "../engine/backdrop";
import { cardSurfaceStyle, resolveBlockStyle, type ResolvedStyleTokens } from "../engine/styles";
import { fontStack } from "./legacyHelpers";

export const KineticTitleBlock: React.FC<{
  clip: VideoClip & { object: VideoMotionBlockObject };
  fonts: VideoSpec["fonts"];
  compositionStyle?: ResolvedStyleTokens;
  fps: number;
  frame: number;
}> = ({ clip, fonts, compositionStyle, fps, frame }) => {
  const obj = clip.object;
  const props = obj.props as {
    headline: string;
    eyebrow?: string | null;
    subheadline?: string | null;
    align?: "left" | "center" | "right";
    position?: "top" | "center" | "bottom" | "bottom_left" | "top_left";
    entrance_duration_s?: number;
    exit_duration_s?: number;
    accent_color?: string | null;
    text_color?: string | null;
    surface_style?: "transparent" | "scrim" | "glass_card" | "light_card" | "pill_caption" | null;
  };

  const width = obj.layout.width;
  const height = obj.layout.height;
  const scaleUnit = Math.min(width / 1920, height / 1080);
  const durationFrames = Math.max(1, clip.end_frame - clip.start_frame);
  const durationSec = durationFrames / fps;
  const tSec = frame / fps;

  const tokens = resolveBlockStyle(
    compositionStyle,
    { accent_color: props.accent_color },
    { theme: "dark", accent: "#14B8A6", backdrop_style: "ambient_mesh" },
  );

  const align = props.align ?? "left";
  const position = props.position ?? "bottom_left";
  const entranceDur = Math.max(0.2, props.entrance_duration_s ?? 0.75);
  const exitDur = Math.max(0, Math.min(durationSec * 0.4, props.exit_duration_s ?? 0.4));
  const accent = props.accent_color ?? (tokens.hasCompositionStyle ? tokens.accent : "#14B8A6");
  const accentText = tokens.hasCompositionStyle ? tokens.accentText : accent;
  const surfaceStyle = props.surface_style ?? (tokens.hasCompositionStyle ? null : "glass_card");
  const textColor =
    props.text_color ??
    (surfaceStyle === "light_card"
      ? "#0F172A"
      : surfaceStyle === null
        ? tokens.ink
        : "#F8FAFC");
  const headingWeight = tokens.hasCompositionStyle ? tokens.headingWeight : 700;

  const exitProgress =
    exitDur > 0 && tSec > durationSec - exitDur
      ? easeOutCubic((tSec - (durationSec - exitDur)) / exitDur)
      : 0;
  const globalAlpha = 1 - exitProgress;
  const exitLift = -exitProgress * 12 * scaleUnit;

  const justifyContent =
    position === "top" || position === "top_left"
      ? "flex-start"
      : position === "center"
        ? "center"
        : "flex-end";
  const alignItems =
    position === "bottom_left" || position === "top_left" || align === "left"
      ? "flex-start"
      : align === "right"
        ? "flex-end"
        : "center";

  // Compact contextual pill caption — avoids obscuring webpage hero text
  if (surfaceStyle === "pill_caption") {
    const pillT = springOut(tSec / Math.max(0.45, entranceDur * 0.85) * 0.7, 13.0, 0.82);
    const pillOpacity = easeOutCubic(tSec / Math.max(0.18, entranceDur * 0.5)) * globalAlpha;
    const isEditorial = tokens.hasCompositionStyle && tokens.cardTreatment === "editorial_rule";
    const isBrutal = tokens.hasCompositionStyle && tokens.cardTreatment === "brutal_offset";
    const isSwiss = tokens.hasCompositionStyle && tokens.cardTreatment === "minimal_hairline";
    const pillBg = isEditorial
      ? "#141413"
      : isBrutal
        ? tokens.surfaceBg
        : isSwiss
          ? tokens.surfaceBg
          : "rgba(9, 17, 24, 0.97)";
    const pillText = isEditorial
      ? "#FFFDF7"
      : isSwiss
        ? tokens.ink
        : isBrutal
          ? tokens.ink
          : studioInk(textColor, true);
    const pillEyebrow = isEditorial
      ? accent
      : isSwiss
        ? tokens.accentText
        : isBrutal
          ? tokens.accentSecondary
          : studioInk(accent, true);
    return (
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          background: "transparent",
          fontFamily: fontStack(fonts),
          display: "flex",
          flexDirection: "column",
          justifyContent,
          alignItems,
          padding: `${Math.round((position === "top_left" ? 6 : 52) * scaleUnit)}px ${Math.round(96 * scaleUnit)}px`,
          boxSizing: "border-box",
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: Math.round(14 * scaleUnit),
            padding: `${Math.round((position === "top_left" ? 6 : 13) * scaleUnit)}px ${Math.round(24 * scaleUnit)}px`,
            borderRadius: isEditorial ? Math.round(4 * scaleUnit) : isBrutal ? Math.round(2 * scaleUnit) : isSwiss ? Math.round(6 * scaleUnit) : 999,
            background: pillBg,
            backdropFilter: !isEditorial && !isBrutal && !isSwiss ? "blur(20px)" : undefined,
            border: isEditorial
              ? `2px solid ${accent}`
              : isBrutal
                ? `2px solid ${accent}`
                : isSwiss
                  ? `1.5px solid ${tokens.lineColor}`
                  : `1px solid ${hexToRgba(accent, 0.42)}`,
            boxShadow: isEditorial
              ? `${Math.round(4 * scaleUnit)}px ${Math.round(4 * scaleUnit)}px 0px ${accent}`
              : isBrutal
                ? `${Math.round(5 * scaleUnit)}px ${Math.round(5 * scaleUnit)}px 0px ${tokens.accentSecondary}`
                : isSwiss
                  ? "none"
                  : `0 ${Math.round(18 * scaleUnit)}px ${Math.round(44 * scaleUnit)}px rgba(0, 0, 0, 0.36)`,
            opacity: pillOpacity,
            transform: `translateY(${(1 - pillT) * (position === "top_left" ? -6 : 20) * scaleUnit + exitLift}px) scale(${0.96 + 0.04 * pillT})`,
            maxWidth: `${Math.round(1100 * scaleUnit)}px`,
          }}
        >
          <span
            style={{
              width: Math.max(7, Math.round(9 * scaleUnit)),
              height: Math.max(7, Math.round(9 * scaleUnit)),
              borderRadius: isEditorial || isBrutal || isSwiss ? 1 : "50%",
              background: accent,
              boxShadow: !isEditorial && !isSwiss ? `0 0 ${Math.round(12 * scaleUnit)}px ${hexToRgba(accent, 0.75)}` : undefined,
              flexShrink: 0,
            }}
          />
          {props.eyebrow ? (
            <span
              style={{
                fontSize: Math.max(12, Math.round(14 * scaleUnit)),
                fontWeight: headingWeight,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: pillEyebrow,
                flexShrink: 0,
              }}
            >
              {props.eyebrow}
            </span>
          ) : null}
          {props.eyebrow ? (
            <span style={{ width: 1, height: Math.round(16 * scaleUnit), background: isSwiss ? tokens.lineColor : "rgba(255,255,255,0.20)", flexShrink: 0 }} />
          ) : null}
          <span
            style={{
              fontSize: Math.max(16, Math.round(21 * scaleUnit)),
              fontWeight: isEditorial || isBrutal ? 700 : 600,
              letterSpacing: "-0.01em",
              color: pillText,
              lineHeight: 1.2,
            }}
          >
            {props.headline.replace(/\n+/g, " ")}
          </span>
        </div>
      </div>
    );
  }

  const eyebrowT = easeOutQuart(tSec / Math.max(0.18, entranceDur * 0.55));
  const subT = easeOutQuart((tSec - entranceDur * 0.32) / Math.max(0.2, entranceDur * 0.68));
  const scrimAlpha = easeOutCubic(tSec / Math.max(0.2, entranceDur * 0.5)) * globalAlpha;

  const lines = props.headline
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const longestLine = Math.max(1, ...lines.map((l) => l.length));
  const baseHeadlinePx = longestLine > 44 ? 46 : longestLine > 28 ? 56 : 66;
  const headlineSize = Math.round(baseHeadlinePx * scaleUnit);
  const eyebrowSize = Math.max(12, Math.round(15 * scaleUnit));
  const subSize = Math.max(16, Math.round(24 * scaleUnit));

  const scrimGradient =
    position === "top" || position === "top_left"
      ? "linear-gradient(to bottom, rgba(7, 13, 17, 0.94) 0%, rgba(7, 13, 17, 0.68) 42%, rgba(7, 13, 17, 0) 76%)"
      : position === "center"
        ? "radial-gradient(ellipse 78% 66% at 50% 50%, rgba(7, 13, 17, 0.88) 0%, rgba(7, 13, 17, 0.50) 58%, rgba(7, 13, 17, 0) 100%)"
        : "linear-gradient(to top, rgba(7, 13, 17, 0.95) 0%, rgba(7, 13, 17, 0.72) 38%, rgba(7, 13, 17, 0) 72%)";

  const cardStyle: React.CSSProperties =
    surfaceStyle === null
      ? {
          ...cardSurfaceStyle(tokens, { scaleUnit, elevated: true }),
          padding: `${Math.round(30 * scaleUnit)}px ${Math.round(38 * scaleUnit)}px`,
        }
      : surfaceStyle === "glass_card"
        ? {
            background: "rgba(10, 20, 24, 0.92)",
            backdropFilter: "blur(24px)",
            border: "1px solid rgba(255, 255, 255, 0.14)",
            borderRadius: Math.round(16 * scaleUnit),
            padding: `${Math.round(30 * scaleUnit)}px ${Math.round(38 * scaleUnit)}px`,
            boxShadow: `0 ${Math.round(28 * scaleUnit)}px ${Math.round(68 * scaleUnit)}px rgba(0, 0, 0, 0.48)`,
          }
        : surfaceStyle === "light_card"
          ? {
              background: "rgba(255, 255, 255, 0.94)",
              backdropFilter: "blur(24px)",
              border: "1px solid rgba(15, 23, 42, 0.10)",
              borderRadius: Math.round(16 * scaleUnit),
              padding: `${Math.round(30 * scaleUnit)}px ${Math.round(38 * scaleUnit)}px`,
              boxShadow: `0 ${Math.round(24 * scaleUnit)}px ${Math.round(60 * scaleUnit)}px rgba(15, 23, 42, 0.14)`,
            }
          : {};

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: "transparent",
        fontFamily: fontStack(fonts),
      }}
    >
      {surfaceStyle === "scrim" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: scrimGradient,
            opacity: scrimAlpha,
            pointerEvents: "none",
          }}
        />
      ) : null}

      <div
        style={{
          position: "relative",
          zIndex: 2,
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent,
          alignItems,
          padding: `${Math.round(68 * scaleUnit)}px ${Math.round(96 * scaleUnit)}px`,
          boxSizing: "border-box",
          opacity: globalAlpha,
          transform: `translateY(${exitLift}px)`,
        }}
      >
        <div
          style={{
            maxWidth: `${Math.round(1180 * scaleUnit)}px`,
            textAlign: align,
            display: "flex",
            flexDirection: "column",
            alignItems,
            gap: Math.round(14 * scaleUnit),
            ...cardStyle,
          }}
        >
          {props.eyebrow ? (
            <div style={{ overflow: "hidden", paddingBottom: 2 }}>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: Math.round(10 * scaleUnit),
                  fontSize: eyebrowSize,
                  fontWeight: 600,
                  letterSpacing: "0.16em",
                  textTransform: "uppercase",
                  color: accentText,
                  opacity: eyebrowT,
                  transform: `translateY(${(1 - eyebrowT) * 18 * scaleUnit}px)`,
                }}
              >
                <span
                  style={{
                    width: Math.round(22 * scaleUnit * eyebrowT),
                    height: Math.max(2, Math.round(2 * scaleUnit)),
                    background: accent,
                    borderRadius: 2,
                    display: "inline-block",
                  }}
                />
                <span>{props.eyebrow}</span>
              </div>
            </div>
          ) : null}

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems,
              gap: Math.round(4 * scaleUnit),
            }}
          >
            {lines.map((line, index) => {
              const stagger = index * (entranceDur * 0.14);
              const lineWindow = Math.max(0.22, entranceDur * 0.72);
              const lineT = easeOutQuart((tSec - stagger) / lineWindow);
              return (
                <div
                  key={`${index}:${line}`}
                  style={{
                    overflow: "hidden",
                    paddingBottom: Math.round(6 * scaleUnit),
                    marginBottom: -Math.round(6 * scaleUnit),
                  }}
                >
                  <div
                    style={{
                      fontSize: headlineSize,
                      fontWeight: headingWeight,
                      lineHeight: 1.08,
                      letterSpacing: `${-0.028 + (1 - lineT) * 0.015}em`,
                      color: textColor,
                      opacity: clamp01(lineT * 1.15),
                      transform: `translateY(${(1 - lineT) * 105}%)`,
                      textShadow:
                        surfaceStyle === "transparent"
                          ? "0 2px 24px rgba(0, 0, 0, 0.55)"
                          : surfaceStyle === "light_card" || (surfaceStyle === null && !tokens.isDark)
                            ? "none"
                            : "0 1px 16px rgba(0, 0, 0, 0.28)",
                    }}
                  >
                    {line}
                  </div>
                </div>
              );
            })}
          </div>

          {props.subheadline ? (
            <div style={{ overflow: "hidden", paddingTop: Math.round(2 * scaleUnit) }}>
              <div
                style={{
                  fontSize: subSize,
                  fontWeight: 400,
                  lineHeight: 1.42,
                  letterSpacing: "-0.005em",
                  color: textColor,
                  opacity: subT * 0.84,
                  transform: `translateY(${(1 - subT) * 20 * scaleUnit}px)`,
                  maxWidth: `${Math.round(880 * scaleUnit)}px`,
                }}
              >
                {props.subheadline}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

/**
 * 1. StatementHookBlock — standalone editorial typography opener / act divider
 * with masked word-by-word spring reveal and animated highlight phrase sweep.
 */
