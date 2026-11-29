import React from "react";
import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";
import { clamp01, easeOutCubic, easeOutQuart, hexToRgba, springOut } from "../engine/math";
import { StudioBackdrop, studioInk, type BackdropStyle } from "../engine/backdrop";
import { cardSurfaceStyle, resolveBlockStyle, type ResolvedStyleTokens } from "../engine/styles";
import { activeFocusStyle } from "./Stage";
import { fontStack, formatCountUp } from "./legacyHelpers";

interface MetricGridItem {
  reveal_at_s?: number | null;
  value: string;
  label: string;
  detail?: string | null;
  badge?: string | null;
}

/**
 * 2. MetricGridBlock — 2-4 elevated institutional metric/capability cards with
 * staggered damped spring settle, deterministic numeric count-up, top specular
 * sheen sweep across each card.
 */
export const MetricGridBlock: React.FC<{
  clip: VideoClip & { object: VideoMotionBlockObject };
  fonts: VideoSpec["fonts"];
  compositionStyle?: ResolvedStyleTokens;
  fps: number;
  frame: number;
  cueOffsetFrames: number;
  tailFrames: number;
}> = ({ clip, fonts, compositionStyle, fps, cueOffsetFrames, tailFrames, frame }) => {
  const obj = clip.object;
  const props = obj.props as {
    eyebrow?: string | null;
    title?: string | null;
    items: MetricGridItem[];
    columns?: 2 | 3;
    theme?: "light" | "dark" | null;
    accent_color?: string | null;
    stagger_s?: number;
    count_up?: boolean;
    backdrop_style?: BackdropStyle | null;
    show_backdrop?: boolean;
  };

  const width = obj.layout.width;
  const height = obj.layout.height;
  const scaleUnit = Math.min(width / 1920, height / 1080);
  const tSec = frame / fps;

  const tokens = resolveBlockStyle(compositionStyle, props, {
    theme: "light",
    accent: "#0D9488",
    backdrop_style: "ambient_mesh",
  });
  const isDark = tokens.isDark;
  const accent = tokens.accent;
  const showBackdrop = props.show_backdrop ?? true;
  const stagger = props.stagger_s ?? 0.14;
  const countUp = props.count_up ?? true;
  const items = props.items ?? [];
  const times = items.map((item, i) => item.reveal_at_s == null ? 0.22 + i * stagger : item.reveal_at_s + cueOffsetFrames / fps);
  const cols = items.length === 2 || items.length === 4 ? 2 : (props.columns ?? 3);

  const inkPrimary = tokens.hasCompositionStyle ? tokens.ink : (isDark ? "#F8FAFC" : "#0F172A");
  const inkSecondary = tokens.hasCompositionStyle ? tokens.secondaryInk : (isDark ? "#BFCAD3" : "#3A474C");
  const cardBg = isDark ? "rgba(15, 22, 33, 0.88)" : "rgba(255, 255, 255, 0.94)";
  const cardBorder = isDark ? "rgba(255, 255, 255, 0.10)" : "rgba(15, 23, 42, 0.09)";
  const headingWeight = tokens.hasCompositionStyle ? tokens.headingWeight : 700;

  const headerT = springOut(tSec, 13.0, 0.84);
  const headerOp = easeOutCubic(tSec / 0.35);
  const hasDetail = items.some((item) => item.detail);

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: showBackdrop
          ? tokens.hasCompositionStyle
            ? tokens.canvasBg
            : (isDark ? "#070B11" : "#F5F7FA")
          : "transparent",
        fontFamily: fontStack(fonts),
      }}
    >
      {showBackdrop ? (
        <StudioBackdrop
          theme={tokens.theme}
          accent={accent}
          accentSecondary={tokens.accentSecondary}
          canvasBg={tokens.hasCompositionStyle ? tokens.canvasBg : undefined}
          lineColor={tokens.hasCompositionStyle ? tokens.lineColor : undefined}
          scaleUnit={scaleUnit}
          style={tokens.backdropStyle}
          tSec={tSec}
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
          justifyContent: "center",
          padding: `${Math.round(72 * scaleUnit)}px ${Math.round(112 * scaleUnit)}px`,
          boxSizing: "border-box",
          gap: Math.round(44 * scaleUnit),
        }}
      >
        {(props.eyebrow || props.title) ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: Math.round(12 * scaleUnit),
              opacity: headerOp,
              transform: `translateY(${(1 - headerT) * 24 * scaleUnit}px)`,
            }}
          >
            {props.eyebrow ? (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  alignSelf: "flex-start",
                  gap: Math.round(10 * scaleUnit),
                  ...(tokens.headlineTreatment === "highlight_tape"
                    ? {
                        padding: `${Math.round(5 * scaleUnit)}px ${Math.round(14 * scaleUnit)}px`,
                        background: accent,
                        color: tokens.accentInk,
                        border: `${Math.max(1.5, Math.round(2 * scaleUnit))}px solid ${tokens.lineColor}`,
                        boxShadow: `${Math.round(3 * scaleUnit)}px ${Math.round(3 * scaleUnit)}px 0px ${tokens.lineColor}`,
                        borderRadius: Math.round(3 * scaleUnit),
                        fontWeight: 900,
                      }
                    : tokens.headlineTreatment === "outlined_impact"
                      ? {
                          padding: `${Math.round(5 * scaleUnit)}px ${Math.round(16 * scaleUnit)}px`,
                          background: accent,
                          color: tokens.accentInk,
                          transform: "skewX(-10deg)",
                          boxShadow: `${Math.round(4 * scaleUnit)}px ${Math.round(4 * scaleUnit)}px 0px ${tokens.accentSecondary}`,
                          borderRadius: Math.round(2 * scaleUnit),
                          fontWeight: 900,
                        }
                      : {
                          color: tokens.hasCompositionStyle ? tokens.accentText : studioInk(accent, isDark),
                          fontWeight: 700,
                        }),
                  fontSize: Math.max(13, Math.round(15 * scaleUnit)),
                  letterSpacing: "0.14em",
                  textTransform: "uppercase",
                }}
              >
                {tokens.headlineTreatment !== "highlight_tape" && tokens.headlineTreatment !== "outlined_impact" && (
                  <span style={{ width: Math.round(24 * scaleUnit * clamp01(headerT)), height: Math.max(2, Math.round(2.5 * scaleUnit)), background: accent, borderRadius: 2 }} />
                )}
                <span style={tokens.headlineTreatment === "outlined_impact" ? { transform: "skewX(10deg)" } : undefined}>
                  {props.eyebrow}
                </span>
              </div>
            ) : null}
            {props.title ? (
              <div
                style={{
                  fontSize: Math.round(52 * scaleUnit),
                  fontWeight: headingWeight,
                  lineHeight: 1.12,
                  letterSpacing: "-0.028em",
                  color: inkPrimary,
                  maxWidth: `${Math.round(1260 * scaleUnit)}px`,
                  textShadow:
                    tokens.headlineTreatment === "outlined_impact"
                      ? `${Math.round(3 * scaleUnit)}px ${Math.round(3 * scaleUnit)}px 0px ${accent}`
                      : undefined,
                }}
              >
                {props.title}
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gap: Math.round(28 * scaleUnit),
            width: "100%",
          }}
        >
          {items.map((item, idx) => {
            const cardDelay = times[idx];
            const focus = activeFocusStyle(tSec, times, idx, (clip.end_frame - clip.start_frame - tailFrames) / fps);
            const localT = Math.max(0, tSec - cardDelay);
            const settle = springOut(localT, 12.2, 0.80);
            const alpha = easeOutCubic(localT / 0.34);
            const countProgress = countUp ? clamp01((localT - 0.06) / 0.92) : 1;
            const shownValue = countUp ? formatCountUp(item.value, countProgress) : item.value;
            const sheenX = -40 + easeOutQuart((localT - 0.18) / 0.9) * 180;
            const valueSize = item.value.length > 8 ? 50 : 66;
            const cardBase: React.CSSProperties = tokens.hasCompositionStyle
              ? cardSurfaceStyle(tokens, { scaleUnit })
              : {
                  borderRadius: Math.round(20 * scaleUnit),
                  background: cardBg,
                  border: `1px solid ${cardBorder}`,
                  boxShadow: isDark
                    ? `0 ${Math.round(24 * scaleUnit)}px ${Math.round(64 * scaleUnit)}px rgba(0, 0, 0, 0.48)`
                    : `0 ${Math.round(20 * scaleUnit)}px ${Math.round(52 * scaleUnit)}px rgba(15, 23, 42, 0.08), 0 2px 6px rgba(15, 23, 42, 0.04)`,
                };

            return (
              <div
                key={`${idx}:${item.label}`}
                style={{
                  position: "relative",
                  overflow: "hidden",
                  ...cardBase,
                  padding: `${Math.round((hasDetail ? 34 : 24) * scaleUnit)}px ${Math.round(34 * scaleUnit)}px`,
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  opacity: alpha * focus.opacity,
                  scale: focus.scale,
                  transform: `translateY(${(1 - settle) * 34 * scaleUnit}px) scale(${0.955 + 0.045 * settle})`,
                }}
              >
                {/* Style-matched top accent treatment */}
                {tokens.cardTreatment === "editorial_rule" ? (
                  <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: Math.max(4, Math.round(6 * scaleUnit)), background: accent, borderBottom: `1.5px solid ${tokens.lineColor}` }} />
                ) : tokens.cardTreatment === "brutal_offset" ? (
                  <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: Math.max(3, Math.round(4 * scaleUnit)), background: tokens.accentSecondary }} />
                ) : tokens.cardTreatment === "minimal_hairline" ? (
                  <div style={{ position: "absolute", top: 0, left: 0, width: Math.round(44 * scaleUnit), height: Math.max(2, Math.round(3 * scaleUnit)), background: accent }} />
                ) : (
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      left: `${sheenX}%`,
                      width: "45%",
                      height: Math.max(2, Math.round(2.5 * scaleUnit)),
                      background: `linear-gradient(90deg, transparent, ${accent}, transparent)`,
                      opacity: localT > 0.15 && localT < 1.3 ? 0.85 : 0.25,
                      pointerEvents: "none",
                    }}
                  />
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: Math.round(12 * scaleUnit) }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <span
                      style={{
                        fontSize: Math.max(13, Math.round(16 * scaleUnit)),
                        fontWeight: 600,
                        letterSpacing: "0.04em",
                        color: inkSecondary,
                      }}
                    >
                      {item.label}
                    </span>
                    {item.badge ? (
                      <span
                        style={{
                          padding: `${Math.round(4 * scaleUnit)}px ${Math.round(11 * scaleUnit)}px`,
                          borderRadius:
                            tokens.cardTreatment === "editorial_rule" || tokens.cardTreatment === "brutal_offset"
                              ? Math.round(3 * scaleUnit)
                              : 999,
                          background:
                            tokens.cardTreatment === "editorial_rule" || tokens.cardTreatment === "brutal_offset"
                              ? accent
                              : hexToRgba(accent, isDark ? 0.16 : 0.11),
                          border:
                            tokens.cardTreatment === "editorial_rule"
                              ? `1.5px solid ${tokens.lineColor}`
                              : `1px solid ${hexToRgba(accent, 0.30)}`,
                          color:
                            tokens.cardTreatment === "editorial_rule" || tokens.cardTreatment === "brutal_offset"
                              ? tokens.accentInk
                              : tokens.hasCompositionStyle
                                ? tokens.accentText
                                : studioInk(accent, isDark),
                          fontSize: Math.max(11, Math.round(12.5 * scaleUnit)),
                          fontWeight: headingWeight === 900 ? 900 : 600,
                          letterSpacing: "0.04em",
                        }}
                      >
                        {item.badge}
                      </span>
                    ) : null}
                  </div>

                  <div
                    style={{
                      fontSize: Math.round(valueSize * scaleUnit),
                      fontWeight: headingWeight,
                      lineHeight: 1.04,
                      letterSpacing: "-0.035em",
                      fontVariantNumeric: "tabular-nums",
                      color: inkPrimary,
                    }}
                  >
                    {shownValue}
                  </div>

                  {item.detail ? (
                    <div
                      style={{
                        fontSize: Math.round(19 * scaleUnit),
                        fontWeight: 400,
                        lineHeight: 1.45,
                        color: inkSecondary,
                      }}
                    >
                      {item.detail}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
