import React from "react";
import { tokenizeLine } from "@repurposer/video-spec";
import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";
import { clamp01, cueProgress, easeOutCubic, easeOutQuart, hexToRgba, springOut } from "../engine/math";
import { StudioBackdrop, studioInk, type BackdropStyle } from "../engine/backdrop";
import { highlightTapeStyle, resolveBlockStyle, type ResolvedStyleTokens } from "../engine/styles";
import { fontStack } from "./legacyHelpers";

export const StatementHookBlock: React.FC<{
  clip: VideoClip & { object: VideoMotionBlockObject };
  fonts: VideoSpec["fonts"];
  compositionStyle?: ResolvedStyleTokens;
  fps: number;
  frame: number;
  cueOffsetFrames: number;
}> = ({ clip, fonts, compositionStyle, fps, cueOffsetFrames, frame }) => {
  const obj = clip.object;
  const props = obj.props as {
    headline: string;
    eyebrow?: string | null;
    highlight_phrase?: string | null;
    highlight_at_s?: number | null;
    word_reveals_s?: number[];
    subheadline?: string | null;
    theme?: "light" | "dark" | null;
    layout_variant?: "centered" | "editorial_left";
    accent_color?: string | null;
    entrance_duration_s?: number;
    exit_duration_s?: number;
    backdrop_style?: BackdropStyle | null;
    show_backdrop?: boolean;
  };

  const width = obj.layout.width;
  const height = obj.layout.height;
  const scaleUnit = Math.min(width / 1920, height / 1080);
  const durationFrames = Math.max(1, clip.end_frame - clip.start_frame);
  const durationSec = durationFrames / fps;
  const tSec = frame / fps;

  const tokens = resolveBlockStyle(compositionStyle, props, {
    theme: "light",
    accent: "#0D9488",
    backdrop_style: "ambient_mesh",
  });
  const isDark = tokens.isDark;
  const isCentered = (props.layout_variant ?? "centered") === "centered";
  const accent = tokens.accent;
  const showBackdrop = props.show_backdrop ?? true;
  const entranceDur = Math.max(0.25, props.entrance_duration_s ?? 0.9);
  const exitDur = Math.max(0, Math.min(durationSec * 0.35, props.exit_duration_s ?? 0.35));

  const exitProgress =
    exitDur > 0 && tSec > durationSec - exitDur
      ? easeOutCubic((tSec - (durationSec - exitDur)) / exitDur)
      : 0;
  const globalAlpha = 1 - exitProgress;
  const exitLift = -exitProgress * 18 * scaleUnit;

  const inkPrimary = tokens.hasCompositionStyle ? tokens.ink : (isDark ? "#F8FAFC" : "#0F172A");
  const inkMuted = tokens.hasCompositionStyle ? tokens.secondaryInk : (isDark ? "#BFCAD3" : "#3A474C");
  const ruleColor = tokens.hasCompositionStyle
    ? hexToRgba(tokens.lineColor, tokens.cardTreatment === "editorial_rule" ? 0.85 : 0.45)
    : (isDark ? "rgba(255, 255, 255, 0.14)" : "rgba(15, 23, 42, 0.12)");
  const treatment = tokens.headlineTreatment;
  const headingWeight = tokens.hasCompositionStyle ? tokens.headingWeight : 700;
  const isFullTape = treatment === "highlight_tape" || treatment === "outlined_impact";

  const eyebrowT = springOut(tSec, 13.5, 0.84);
  const ruleT = easeOutQuart((tSec - 0.08) / Math.max(0.35, entranceDur * 0.65));

  const lines = props.headline
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const totalChars = props.headline.length;
  const baseHeadlinePx = totalChars > 72 ? 62 : totalChars > 42 ? 78 : 94;
  const headlineSize = Math.round(baseHeadlinePx * scaleUnit);
  const highlightNeedle = (props.highlight_phrase ?? "").trim().toLowerCase();

  let runningTokenIdx = 0;
  const totalTokens = Math.max(1, lines.reduce((sum, l) => sum + tokenizeLine(l).length, 0));
  const tokenStep = Math.min(0.055, (entranceDur * 0.55) / Math.max(1, totalTokens));
  const subStart = entranceDur * 0.58;
  const subT = easeOutQuart((tSec - subStart) / Math.max(0.28, entranceDur * 0.6));
  const highlightStart = props.highlight_at_s == null ? entranceDur * 0.52 : props.highlight_at_s + cueOffsetFrames / fps;
  const highlightSweep = easeOutQuart(cueProgress(tSec, highlightStart, 0.55));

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
          alignItems: isCentered ? "center" : "flex-start",
          padding: `${Math.round(80 * scaleUnit)}px ${Math.round(140 * scaleUnit)}px`,
          boxSizing: "border-box",
          opacity: globalAlpha,
          transform: `translateY(${exitLift}px)`,
        }}
      >
        <div
          style={{
            maxWidth: `${Math.round(1480 * scaleUnit)}px`,
            width: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: isCentered ? "center" : "flex-start",
            textAlign: isCentered ? "center" : "left",
            gap: Math.round(24 * scaleUnit),
          }}
        >
          {props.eyebrow ? (
            <div style={{ padding: Math.round(6 * scaleUnit) }}>
              <div
                style={
                  treatment === "highlight_tape"
                    ? {
                        display: "inline-flex",
                        alignItems: "center",
                        gap: Math.round(10 * scaleUnit),
                        padding: `${Math.round(7 * scaleUnit)}px ${Math.round(18 * scaleUnit)}px`,
                        borderRadius: Math.round(3 * scaleUnit),
                        background: accent,
                        border: `${Math.max(1.5, Math.round(2 * scaleUnit))}px solid ${tokens.lineColor}`,
                        boxShadow: `${Math.round(4 * scaleUnit)}px ${Math.round(4 * scaleUnit)}px 0px ${tokens.lineColor}`,
                        fontSize: Math.max(13, Math.round(15 * scaleUnit)),
                        fontWeight: 900,
                        letterSpacing: "0.12em",
                        textTransform: "uppercase",
                        color: tokens.accentInk,
                        opacity: clamp01(eyebrowT * 1.15),
                        transform: `translateY(${(1 - eyebrowT) * 20 * scaleUnit}px)`,
                      }
                    : treatment === "outlined_impact"
                      ? {
                          display: "inline-flex",
                          alignItems: "center",
                          gap: Math.round(10 * scaleUnit),
                          padding: `${Math.round(7 * scaleUnit)}px ${Math.round(20 * scaleUnit)}px`,
                          borderRadius: Math.round(2 * scaleUnit),
                          background: accent,
                          boxShadow: `${Math.round(5 * scaleUnit)}px ${Math.round(5 * scaleUnit)}px 0px ${tokens.accentSecondary}`,
                          fontSize: Math.max(13, Math.round(15 * scaleUnit)),
                          fontWeight: 900,
                          letterSpacing: "0.14em",
                          textTransform: "uppercase",
                          color: tokens.accentInk,
                          opacity: clamp01(eyebrowT * 1.15),
                          transform: `translateY(${(1 - eyebrowT) * 20 * scaleUnit}px) skewX(-10deg)`,
                        }
                      : treatment === "swiss_rule"
                        ? {
                            display: "inline-flex",
                            alignItems: "center",
                            gap: Math.round(10 * scaleUnit),
                            padding: `${Math.round(4 * scaleUnit)}px 0`,
                            borderTop: `${Math.max(1.5, Math.round(2 * scaleUnit))}px solid ${accent}`,
                            fontSize: Math.max(13, Math.round(15 * scaleUnit)),
                            fontWeight: 700,
                            letterSpacing: "0.16em",
                            textTransform: "uppercase",
                            color: tokens.accentText,
                            opacity: clamp01(eyebrowT * 1.15),
                            transform: `translateY(${(1 - eyebrowT) * 20 * scaleUnit}px)`,
                          }
                        : {
                            display: "inline-flex",
                            alignItems: "center",
                            gap: Math.round(12 * scaleUnit),
                            padding: `${Math.round(7 * scaleUnit)}px ${Math.round(16 * scaleUnit)}px`,
                            borderRadius: 999,
                            background: hexToRgba(accent, isDark ? 0.14 : 0.10),
                            border: `1px solid ${hexToRgba(accent, isDark ? 0.34 : 0.28)}`,
                            fontSize: Math.max(13, Math.round(15 * scaleUnit)),
                            fontWeight: 600,
                            letterSpacing: "0.14em",
                            textTransform: "uppercase",
                            color: tokens.hasCompositionStyle ? tokens.accentText : studioInk(accent, isDark),
                            opacity: clamp01(eyebrowT * 1.15),
                            transform: `translateY(${(1 - eyebrowT) * 20 * scaleUnit}px)`,
                          }
                }
              >
                {treatment === "clean" && (
                  <span style={{ width: Math.max(6, Math.round(7 * scaleUnit)), height: Math.max(6, Math.round(7 * scaleUnit)), borderRadius: "50%", background: accent }} />
                )}
                {treatment === "swiss_rule" && (
                  <span style={{ width: Math.max(7, Math.round(8 * scaleUnit)), height: Math.max(7, Math.round(8 * scaleUnit)), background: accent }} />
                )}
                <span style={treatment === "outlined_impact" ? { transform: "skewX(10deg)" } : undefined}>
                  {props.eyebrow}
                </span>
              </div>
            </div>
          ) : null}

          {/* Masked word-by-word editorial headline with optional highlight sweep */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: isCentered ? "center" : "flex-start",
              gap: Math.round(12 * scaleUnit),
            }}
          >
            {lines.map((line, lineIdx) => {
              const lowerLine = line.toLowerCase();
              const matchIdx = highlightNeedle ? lowerLine.indexOf(highlightNeedle) : -1;
              const matchEnd = matchIdx >= 0 ? matchIdx + highlightNeedle.length : -1;
              const hasSpaces = /\s/.test(line);
              const tokensInLine = tokenizeLine(line);
              let cursor = 0;

              return (
                <div
                  key={`${lineIdx}:${line}`}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: isCentered ? "center" : "flex-start",
                    columnGap: hasSpaces ? Math.round(headlineSize * 0.24) : 0,
                    rowGap: Math.round(10 * scaleUnit),
                  }}
                >
                  {tokensInLine.map((tok, tokIdx) => {
                    const tokPos = line.indexOf(tok, cursor);
                    if (tokPos >= 0) cursor = tokPos + tok.length;
                    const inHighlight =
                      matchIdx >= 0 &&
                      tokPos >= 0 &&
                      tokPos < matchEnd && tokPos + tok.length > matchIdx;
                    const at = props.word_reveals_s?.[runningTokenIdx];
                    const delay = at == null ? 0.08 + runningTokenIdx * tokenStep : at + cueOffsetFrames / fps;
                    runningTokenIdx += 1;
                    const localT = Math.max(0, tSec - delay);
                    const s = springOut(localT, 12.5, 0.80);
                    const op = easeOutCubic(localT / 0.26);

                    const tokenColor = inHighlight
                      ? isFullTape
                        ? highlightSweep > 0.35
                          ? tokens.accentInk
                          : inkPrimary
                        : tokens.hasCompositionStyle
                          ? `color-mix(in srgb, ${tokens.accentText} ${highlightSweep * 100}%, ${inkPrimary})`
                          : `color-mix(in srgb, ${studioInk(accent, isDark)} ${highlightSweep * 100}%, ${inkPrimary})`
                      : inkPrimary;

                    return (
                      <span
                        key={`${lineIdx}:${tokIdx}:${tok}`}
                        style={{
                          display: "inline-block",
                          overflow: inHighlight && isFullTape ? "visible" : "hidden",
                          padding: `${Math.round(4 * scaleUnit)}px ${inHighlight ? Math.round(10 * scaleUnit) : 0}px`,
                          margin: `-${Math.round(4 * scaleUnit)}px ${inHighlight ? Math.round((isFullTape ? 2 : -4) * scaleUnit) : 0}px`,
                          position: "relative",
                        }}
                      >
                        {inHighlight ? (
                          <span style={highlightTapeStyle(tokens, highlightSweep, scaleUnit)} />
                        ) : null}
                        <span
                          style={{
                            position: "relative",
                            display: "inline-block",
                            fontSize: headlineSize,
                            fontWeight: headingWeight,
                            lineHeight: 1.08,
                            letterSpacing: `${(treatment === "swiss_rule" ? -0.04 : -0.032) + (1 - clamp01(s)) * 0.014}em`,
                            color: tokenColor,
                            textShadow:
                              treatment === "outlined_impact" && !inHighlight
                                ? `${Math.round(4 * scaleUnit)}px ${Math.round(4 * scaleUnit)}px 0px ${tokens.accent}`
                                : undefined,
                            opacity: op,
                            transform: `translateY(${(1 - s) * 108}%)`,
                          }}
                        >
                          {tok}
                        </span>
                      </span>
                    );
                  })}
                </div>
              );
            })}
          </div>

          {/* Precision expanding accent divider */}
          <div
            style={{
              width: `${Math.round((treatment === "swiss_rule" ? 160 : 96) * scaleUnit)}px`,
              height: Math.max(2, Math.round((treatment === "highlight_tape" || treatment === "outlined_impact" ? 5 : 3) * scaleUnit)),
              borderRadius: treatment === "clean" ? 99 : 0,
              background:
                treatment === "highlight_tape"
                  ? tokens.lineColor
                  : treatment === "outlined_impact"
                    ? tokens.accentSecondary
                    : `linear-gradient(90deg, ${accent}, ${hexToRgba(accent, 0.25)})`,
              transformOrigin: isCentered ? "center" : "left",
              transform: `scaleX(${ruleT})`,
              opacity: ruleT,
            }}
          />

          {props.subheadline ? (
            <div style={{ overflow: "hidden", maxWidth: `${Math.round(1040 * scaleUnit)}px` }}>
              <div
                style={{
                  fontSize: Math.round(28 * scaleUnit),
                  fontWeight: 400,
                  lineHeight: 1.48,
                  letterSpacing: "-0.008em",
                  color: inkMuted,
                  opacity: subT,
                  transform: `translateY(${(1 - subT) * 26 * scaleUnit}px)`,
                }}
              >
                {props.subheadline}
              </div>
            </div>
          ) : null}

          {/* Subtle institutional architectural hairline footer */}
          <div
            style={{
              position: "absolute",
              left: Math.round(140 * scaleUnit),
              right: Math.round(140 * scaleUnit),
              bottom: Math.round(54 * scaleUnit),
              height: 1,
              background: ruleColor,
              transformOrigin: "left",
              transform: `scaleX(${easeOutQuart(tSec / 1.1)})`,
              opacity: 0.7,
            }}
          />
        </div>
      </div>
    </div>
  );
};

