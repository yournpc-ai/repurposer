import React from "react";
import { useCurrentFrame } from "remotion";

import { StudioBackdrop, type BackdropStyle } from "../engine/backdrop";
import { clamp01 } from "../engine/math";
import { themeCssVars, useClipConfig, useThemeTokens } from "./tokens";

export interface GridBackdropProps {
  style?: BackdropStyle;
  theme?: "dark" | "light";
  accent?: string;
  canvasBg?: string;
  lineColor?: string;
}

export const GridBackdrop: React.FC<GridBackdropProps> = ({
  style,
  theme,
  accent,
  canvasBg,
  lineColor,
}) => {
  const tokens = useThemeTokens();
  const { width, height, fps } = useClipConfig();
  const frame = useCurrentFrame();
  const scaleUnit = Math.min(width / 1920, height / 1080);

  return (
    <StudioBackdrop
      theme={theme ?? tokens.theme}
      accent={accent ?? tokens.accent}
      accentSecondary={tokens.accentSecondary}
      canvasBg={canvasBg ?? tokens.canvasBg}
      lineColor={lineColor ?? tokens.line}
      style={style ?? tokens.backdropStyle}
      tSec={frame / fps}
      scaleUnit={scaleUnit}
    />
  );
};

export interface StageProps {
  children: React.ReactNode;
  showBackdrop?: boolean;
  backdropStyle?: BackdropStyle;
  breathScale?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const Stage: React.FC<StageProps> = ({
  children,
  showBackdrop = true,
  backdropStyle,
  breathScale = 0.015,
  className,
  style,
}) => {
  const tokens = useThemeTokens();
  const { width, height, durationInFrames } = useClipConfig();
  const frame = useCurrentFrame();
  const scaleUnit = Math.min(width / 1920, height / 1080);
  const breath = 1 + breathScale * clamp01(frame / Math.max(1, durationInFrames - 1));

  return (
    <div
      className={className}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        color: tokens.ink,
        ...themeCssVars(tokens),
        ...style,
      }}
    >
      {showBackdrop ? <GridBackdrop style={backdropStyle} /> : null}
      <div
        style={{
          position: "absolute",
          width: 1920,
          height: 1080,
          top: "50%",
          left: "50%",
          transform: `translate(-50%, -50%) scale(${scaleUnit * breath})`,
          overflowWrap: "anywhere",
          lineHeight: 1.3,
        }}
      >
        {children}
      </div>
    </div>
  );
};
