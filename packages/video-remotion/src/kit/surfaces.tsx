import React from "react";
import { useCurrentFrame } from "remotion";

import { clamp01, hexToRgba } from "../engine/math";
import { useThemeTokens } from "./tokens";

export interface GlassCardProps {
  children: React.ReactNode;
  variant?: "glass" | "hairline" | "editorial" | "brutal";
  className?: string;
  style?: React.CSSProperties;
}

export const GlassCard: React.FC<GlassCardProps> = ({
  children,
  variant,
  className,
  style,
}) => {
  const tokens = useThemeTokens();
  const mode = variant ?? (
    tokens.cardTreatment === "minimal_hairline"
      ? "hairline"
      : tokens.cardTreatment === "editorial_rule"
        ? "editorial"
        : tokens.cardTreatment === "brutal_offset"
          ? "brutal"
          : "glass"
  );

  const surface: React.CSSProperties =
    mode === "hairline"
      ? {
          background: tokens.isDark ? hexToRgba(tokens.surface, 0.84) : hexToRgba(tokens.surface, 0.94),
          border: `1px solid ${hexToRgba(tokens.line, 0.85)}`,
          borderRadius: 12,
        }
      : mode === "editorial"
        ? {
            background: tokens.surface,
            border: `1px solid ${tokens.line}`,
            borderRadius: 4,
            borderTop: `2px solid ${tokens.ink}`,
          }
        : mode === "brutal"
          ? {
              background: tokens.surface,
              border: `1px solid ${tokens.line}`,
              borderRadius: 2,
              borderLeft: `3px solid ${tokens.accent}`,
            }
          : {
              background: tokens.isDark ? hexToRgba(tokens.surface, 0.78) : hexToRgba(tokens.surface, 0.86),
              border: `1px solid ${hexToRgba(tokens.isDark ? "#FFFFFF" : tokens.line, tokens.isDark ? 0.14 : 0.75)}`,
              borderRadius: 16,
              backdropFilter: "blur(14px)",
              boxShadow: tokens.isDark
                ? "0 20px 48px rgba(0,0,0,0.38)"
                : "0 16px 40px rgba(15,23,42,0.08)",
            };

  return (
    <div
      className={className}
      style={{
        color: tokens.ink,
        boxSizing: "border-box",
        ...surface,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

export interface BadgeProps {
  children: React.ReactNode;
  tone?: "accent" | "neutral" | "subtle";
  className?: string;
  style?: React.CSSProperties;
}

export const Badge: React.FC<BadgeProps> = ({
  children,
  tone = "subtle",
  className,
  style,
}) => {
  const tokens = useThemeTokens();
  const palette: React.CSSProperties =
    tone === "accent"
      ? {
          background: tokens.accent,
          color: tokens.accentInk,
          border: `1px solid ${tokens.accent}`,
        }
      : tone === "neutral"
        ? {
            background: tokens.ink,
            color: tokens.canvasBg,
            border: `1px solid ${tokens.ink}`,
          }
        : {
            background: hexToRgba(tokens.accent, tokens.isDark ? 0.16 : 0.1),
            color: tokens.accentText,
            border: `1px solid ${hexToRgba(tokens.accent, tokens.isDark ? 0.35 : 0.24)}`,
          };

  return (
    <span
      className={className}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "5px 12px",
        borderRadius: 999,
        fontSize: 13,
        fontWeight: 600,
        letterSpacing: "0.02em",
        lineHeight: 1.2,
        ...palette,
        ...style,
      }}
    >
      {children}
    </span>
  );
};

export interface BrowserFrameProps {
  children: React.ReactNode;
  url?: string;
  loadingProgress?: number;
  chrome?: "light" | "dark" | "auto";
  className?: string;
  style?: React.CSSProperties;
}

export const BrowserFrame: React.FC<BrowserFrameProps> = ({
  children,
  url = "",
  loadingProgress = 1,
  chrome = "auto",
  className,
  style,
}) => {
  const tokens = useThemeTokens();
  const dark = chrome === "auto" ? tokens.isDark : chrome === "dark";
  const barBg = dark ? "#141A22" : "#F3F4F6";
  const pillBg = dark ? "#0B1016" : "#FFFFFF";
  const borderCol = dark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.12)";
  const textCol = dark ? "#CBD5E1" : "#334155";
  const progress = clamp01(loadingProgress);

  return (
    <div
      className={className}
      style={{
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        borderRadius: 16,
        border: `1px solid ${borderCol}`,
        background: dark ? "#0A0F16" : "#FFFFFF",
        boxShadow: dark
          ? "0 12px 32px rgba(0,0,0,0.18)"
          : "0 12px 32px rgba(15,23,42,0.08)",
        ...style,
      }}
    >
      <div
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          height: 44,
          padding: "0 16px",
          background: barBg,
          borderBottom: `1px solid ${borderCol}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", gap: 7, alignItems: "center" }}>
          <span style={{ width: 10, height: 10, borderRadius: 99, background: dark ? "#475569" : "#CBD5E1" }} />
          <span style={{ width: 10, height: 10, borderRadius: 99, background: dark ? "#475569" : "#CBD5E1" }} />
          <span style={{ width: 10, height: 10, borderRadius: 99, background: dark ? "#475569" : "#CBD5E1" }} />
        </div>
        {url ? (
          <div
            style={{
              margin: "0 auto",
              padding: "4px 18px",
              borderRadius: 8,
              background: pillBg,
              border: `1px solid ${borderCol}`,
              color: textCol,
              fontSize: 13,
              fontWeight: 500,
              maxWidth: "60%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {url}
          </div>
        ) : null}
        <div
          style={{
            position: "absolute",
            left: 0,
            bottom: 0,
            height: 2,
            width: `${progress * 100}%`,
            background: tokens.accent,
          }}
        />
      </div>
      <div style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden" }}>{children}</div>
    </div>
  );
};

export interface DeviceFrameProps {
  children: React.ReactNode;
  variant?: "laptop" | "phone" | "browser" | "tablet";
  width?: number;
  height?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const DeviceFrame: React.FC<DeviceFrameProps> = ({
  children,
  variant = "laptop",
  width,
  height,
  className,
  style,
}) => {
  const defaultW = variant === "phone" ? 360 : variant === "tablet" ? 640 : 960;
  const defaultH = variant === "phone" ? 720 : variant === "tablet" ? 860 : 600;
  const tokens = useThemeTokens();
  const size = {width: width ?? defaultW, height: height ?? defaultH, ...style};
  if (variant === "browser") return <BrowserFrame className={className} style={size}>{children}</BrowserFrame>;
  return (
    <div className={className} style={{
      position: "relative", overflow: "hidden", boxSizing: "border-box",
      border: `1px solid ${tokens.line}`, background: tokens.surface,
      borderRadius: variant === "phone" ? 28 : variant === "tablet" ? 18 : 12,
      boxShadow: "0 12px 30px rgba(15,23,42,.10)", ...size,
    }}>{children}</div>
  );
};

export interface TerminalLine {
  text: string;
  kind?: "command" | "output" | "accent" | "muted";
}

export interface TerminalProps {
  title?: string;
  lines: readonly (string | TerminalLine)[];
  startFrame?: number;
  lineStaggerFrames?: number;
  charsPerFrame?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const Terminal: React.FC<TerminalProps> = ({
  title = "terminal",
  lines,
  startFrame = 0,
  lineStaggerFrames = 10,
  charsPerFrame = 2,
  className,
  style,
}) => {
  const frame = useCurrentFrame();
  const tokens = useThemeTokens();

  return (
    <div
      className={className}
      style={{
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        borderRadius: 14,
        background: tokens.surface,
        border: `1px solid ${tokens.line}`,
        boxShadow: "0 14px 36px rgba(15,23,42,0.12)",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        ...style,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "10px 16px",
          background: tokens.canvasBg,
          borderBottom: "1px solid rgba(255,255,255,0.08)",
        }}
      >
        <span style={{ width: 9, height: 9, borderRadius: 99, background: "#475569" }} />
        <span style={{ width: 9, height: 9, borderRadius: 99, background: "#475569" }} />
        <span style={{ width: 9, height: 9, borderRadius: 99, background: "#475569" }} />
        <span style={{ marginLeft: 8, fontSize: 12, color: "#94A3B8" }}>{title}</span>
      </div>
      <div style={{ padding: "16px 20px", display: "flex", flexDirection: "column", gap: 8, fontSize: "var(--terminal-font-size, 15px)", lineHeight: 1.5 }}>
        {lines.map((raw, index) => {
          const item: TerminalLine = typeof raw === "string" ? { text: raw, kind: index === 0 ? "command" : "output" } : raw;
          const lineStart = startFrame + index * lineStaggerFrames;
          if (frame < lineStart) return null;
          const visible = item.kind === "command"
            ? item.text.slice(0, Math.max(1, Math.floor((frame - lineStart) * charsPerFrame)))
            : item.text;
          const color =
            item.kind === "accent"
              ? tokens.accentText
              : item.kind === "muted"
                ? tokens.inkMuted
                : tokens.ink;
          return (
            <div key={index} style={{ color, whiteSpace: "pre-wrap" }}>
              {item.kind === "command" ? <span style={{ color: tokens.accent, marginRight: 8 }}>$</span> : null}
              {visible}
            </div>
          );
        })}
      </div>
    </div>
  );
};
