import React from "react";
import { Easing, interpolate, useCurrentFrame } from "remotion";

import { hexToRgba } from "../engine/math";
import { useThemeTokens } from "./tokens";

export interface CursorPoint {
  atFrame: number;
  x: number;
  y: number;
  click?: boolean;
}

export interface CursorProps {
  points: readonly CursorPoint[];
  size?: number;
  normalized?: boolean;
  color?: string;
  accent?: string;
}

export const Cursor: React.FC<CursorProps> = ({
  points,
  size = 28,
  normalized = false,
  color = "#0F172A",
  accent,
}) => {
  const frame = useCurrentFrame();
  const tokens = useThemeTokens();
  if (points.length === 0) return null;

  const sorted = [...points].sort((a, b) => a.atFrame - b.atFrame);
  let x = sorted[0].x;
  let y = sorted[0].y;
  if (frame >= sorted[sorted.length - 1].atFrame) {
    x = sorted[sorted.length - 1].x;
    y = sorted[sorted.length - 1].y;
  } else {
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      if (frame >= a.atFrame && frame <= b.atFrame) {
        const t = interpolate(frame, [a.atFrame, Math.max(a.atFrame + 1, b.atFrame)], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: Easing.inOut(Easing.cubic),
        });
        x = a.x + (b.x - a.x) * t;
        y = a.y + (b.y - a.y) * t;
        break;
      }
    }
  }

  const ringColor = accent ?? tokens.accent;
  const activeClick = sorted.find((p) => p.click && frame >= p.atFrame && frame <= p.atFrame + 16);
  const clickProgress = activeClick
    ? interpolate(frame, [activeClick.atFrame, activeClick.atFrame + 16], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.out(Easing.cubic),
      })
    : null;
  const pressScale = activeClick && frame - activeClick.atFrame < 5 ? 0.88 : 1;

  return (
    <div
      style={{
        position: "absolute",
        left: normalized ? `${x * 100}%` : x,
        top: normalized ? `${y * 100}%` : y,
        pointerEvents: "none",
        zIndex: 40,
      }}
    >
      {clickProgress !== null ? (
        <div
          style={{
            position: "absolute",
            left: -(18 + clickProgress * 28),
            top: -(18 + clickProgress * 28),
            width: (18 + clickProgress * 28) * 2,
            height: (18 + clickProgress * 28) * 2,
            borderRadius: "9999px",
            border: `2px solid ${hexToRgba(ringColor, 1 - clickProgress)}`,
            background: hexToRgba(ringColor, 0.16 * (1 - clickProgress)),
          }}
        />
      ) : null}
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        style={{
          transform: `scale(${pressScale})`,
          transformOrigin: "2px 2px",
          filter: "drop-shadow(0 4px 10px rgba(0,0,0,0.32))",
        }}
      >
        <path
          d="M4 3L19.5 11.2L12.6 13.1L9.7 19.8L4 3Z"
          fill={color}
          stroke="#FFFFFF"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};

export interface SpotlightProps {
  x: number;
  y: number;
  radius?: number;
  feather?: number;
  dimOpacity?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const Spotlight: React.FC<SpotlightProps> = ({
  x,
  y,
  radius = 220,
  feather = 90,
  dimOpacity = 0.56,
  className,
  style,
}) => (
  <div
    className={className}
    style={{
      position: "absolute",
      inset: 0,
      pointerEvents: "none",
      background: `radial-gradient(circle at ${x}px ${y}px, rgba(0,0,0,0) ${radius}px, rgba(0,0,0,${dimOpacity}) ${radius + feather}px)`,
      ...style,
    }}
  />
);
