import React from "react";
import { easeOutQuart } from "../engine/math";
import { palette, PinnedMedia, Stage, type Frame, type StudioStyle } from "./Stage";

export interface EditorialGridFrameProps extends StudioStyle {
  headline: string;
  subline?: string | null;
  annotations?: string[];
  mode?: "swiss_grid" | "frosted_viewport" | "split_editorial";
  grid_beats_s?: number[];
  blur_backdrop?: boolean;
  frosted_bar?: boolean;
}

const GRID_STATES: Array<{ x: [number, number]; y: [number, number]; cell: [number, number] }> = [
  { x: [0.22, 0.78], y: [0.18, 0.8], cell: [1, 1] },
  { x: [0.16, 0.68], y: [0.22, 0.84], cell: [1, 1] },
  { x: [0.3, 0.84], y: [0.15, 0.74], cell: [1, 1] },
  { x: [0.2, 0.8], y: [0.24, 0.78], cell: [1, 1] },
];

function lerp(a: number, b: number, p: number): number {
  return a + (b - a) * p;
}

export const EditorialGridFrameBlock: React.FC<{
  props: EditorialGridFrameProps;
  frame: Frame;
}> = ({ props, frame }) => {
  const mode = props.mode ?? "swiss_grid";
  const pal = palette(
    {
      theme: props.theme ?? (mode === "swiss_grid" ? "light" : "dark"),
      accent_color: props.accent_color ?? "#D63022",
      backdrop_style: props.backdrop_style ?? "clean",
      show_backdrop: props.show_backdrop ?? true,
    },
    frame.compositionStyle,
  );
  const s = frame.scaleUnit;
  const beats =
    props.grid_beats_s && props.grid_beats_s.length > 0
      ? [0, ...props.grid_beats_s]
      : [0, Math.max(0.8, frame.durSec * 0.34), Math.max(1.6, frame.durSec * 0.68)];

  let segIndex = 0;
  for (let i = 0; i < beats.length; i++) {
    if (frame.tSec >= beats[i]) segIndex = i;
  }
  const segStart = beats[segIndex] ?? 0;
  const morphP = easeOutQuart(Math.max(0, Math.min(1, (frame.tSec - segStart) / 0.38)));
  const prevState = GRID_STATES[Math.max(0, segIndex - 1) % GRID_STATES.length];
  const currState = GRID_STATES[segIndex % GRID_STATES.length];

  const x1 = lerp(prevState.x[0], currState.x[0], morphP);
  const x2 = lerp(prevState.x[1], currState.x[1], morphP);
  const y1 = lerp(prevState.y[0], currState.y[0], morphP);
  const y2 = lerp(prevState.y[1], currState.y[1], morphP);

  const primaryResource = frame.mediaResources?.[0];
  const primaryUrl = frame.resources[0];
  const blurBackdrop = props.blur_backdrop ?? true;
  const frostedBar = props.frosted_bar ?? true;
  const isLight = pal.tokens.theme === "light";
  const lineColor = isLight ? "rgba(24,24,24,0.22)" : "rgba(255,255,255,0.22)";
  const accent = pal.accent;

  const vpLeft = mode === "split_editorial" ? 0.08 : x1;
  const vpRight = mode === "split_editorial" ? 0.62 : x2;
  const vpTop = mode === "split_editorial" ? 0.14 : y1;
  const vpBottom = mode === "split_editorial" ? 0.86 : y2;

  const annotations = props.annotations ?? [];
  const headlineEnter = easeOutQuart(Math.max(0, Math.min(1, frame.tSec / 0.45)));

  return (
    <Stage
      style={{
        theme: props.theme ?? (mode === "swiss_grid" ? "light" : "dark"),
        accent_color: accent,
        backdrop_style: props.backdrop_style ?? "clean",
        show_backdrop: props.show_backdrop ?? true,
      }}
      frame={frame}
    >
      <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}>
        {blurBackdrop && (primaryResource || primaryUrl) && (
          <div
            style={{
              position: "absolute",
              inset: -24,
              filter: isLight ? "blur(26px) saturate(0.75) brightness(1.06)" : "blur(28px) brightness(0.42)",
              opacity: isLight ? 0.28 : 0.85,
              transform: "scale(1.06)",
            }}
          >
            <PinnedMedia resource={primaryResource} fallbackUrl={primaryUrl} fit="cover" forceMuted />
          </div>
        )}

        {/* Sharp central viewport synced to the exact same video/image resource */}
        <div
          style={{
            position: "absolute",
            left: `${vpLeft * 100}%`,
            top: `${vpTop * 100}%`,
            width: `${(vpRight - vpLeft) * 100}%`,
            height: `${(vpBottom - vpTop) * 100}%`,
            overflow: "hidden",
            border: `${Math.max(1, 1.5 * s)}px solid ${lineColor}`,
            boxShadow: isLight ? "0 18px 48px rgba(0,0,0,0.12)" : "0 24px 64px rgba(0,0,0,0.5)",
          }}
        >
          <PinnedMedia resource={primaryResource} fallbackUrl={primaryUrl} fit="cover" />
        </div>

        {/* 3x3 Swiss hairline grid + intersection accent dots (aspect-true for both 16:9 and 9:16) */}
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${frame.width} ${frame.height}`}
          style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        >
          {[x1, x2].map((x, idx) => (
            <line
              key={`vx_${idx}`}
              x1={x * frame.width}
              y1={0}
              x2={x * frame.width}
              y2={frame.height}
              stroke={lineColor}
              strokeWidth={Math.max(1, 1.5 * s)}
            />
          ))}
          {[y1, y2].map((y, idx) => (
            <line
              key={`hy_${idx}`}
              x1={0}
              y1={y * frame.height}
              x2={frame.width}
              y2={y * frame.height}
              stroke={lineColor}
              strokeWidth={Math.max(1, 1.5 * s)}
            />
          ))}
          {[x1, x2].flatMap((x, xi) =>
            [y1, y2].map((y, yi) => (
              <circle
                key={`dot_${xi}_${yi}`}
                cx={x * frame.width}
                cy={y * frame.height}
                r={5.5 * s}
                fill={accent}
              />
            )),
          )}
        </svg>

        {/* Top-left editorial annotations */}
        {annotations.length > 0 && (
          <div
            style={{
              position: "absolute",
              left: `${Math.max(24 * s, 36 * s)}px`,
              top: `${Math.max(22 * s, 32 * s)}px`,
              display: "flex",
              gap: `${18 * s}px`,
              fontSize: `${Math.max(13, Math.round(18 * s))}px`,
              fontWeight: 600,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: isLight ? "rgba(24,24,24,0.72)" : "rgba(255,255,255,0.72)",
            }}
          >
            {annotations.map((item, idx) => (
              <span key={idx} style={{ display: "inline-flex", alignItems: "center", gap: `${8 * s}px` }}>
                {idx === 0 && (
                  <span
                    style={{
                      width: `${8 * s}px`,
                      height: `${8 * s}px`,
                      borderRadius: "999px",
                      background: accent,
                    }}
                  />
                )}
                {item}
              </span>
            ))}
          </div>
        )}

        {/* Frosted editorial bar + condensed typography */}
        <div
          style={{
            position: "absolute",
            left: mode === "split_editorial" ? `${(vpRight + 0.03) * 100}%` : `${vpLeft * 100}%`,
            right: mode === "split_editorial" ? `${48 * s}px` : `${(1 - vpRight) * 100}%`,
            bottom: mode === "split_editorial" ? `${vpTop * 100}%` : `${Math.max(28 * s, (1 - vpBottom) * 1080 * 0.25 * s)}px`,
            padding: `${18 * s}px ${26 * s}px`,
            background: frostedBar
              ? isLight
                ? "rgba(248, 246, 241, 0.78)"
                : "rgba(14, 16, 20, 0.72)"
              : "transparent",
            backdropFilter: frostedBar ? "blur(16px)" : undefined,
            borderTop: frostedBar ? `2px solid ${accent}` : undefined,
            opacity: headlineEnter,
            transform: `translateY(${(1 - headlineEnter) * 16 * s}px)`,
          }}
        >
          <div
            style={{
              fontSize: `${Math.max(32, Math.round((mode === "split_editorial" ? 64 : 78) * s))}px`,
              fontWeight: 900,
              lineHeight: 0.96,
              letterSpacing: "-0.03em",
              color: mode === "frosted_viewport" ? accent : pal.ink,
              textTransform: "uppercase",
            }}
          >
            {props.headline}
          </div>
          {props.subline && (
            <div
              style={{
                marginTop: `${8 * s}px`,
                fontSize: `${Math.max(16, Math.round(22 * s))}px`,
                fontWeight: 500,
                lineHeight: 1.35,
                color: pal.secondary,
              }}
            >
              {props.subline}
            </div>
          )}
        </div>
      </div>
    </Stage>
  );
};
