import React from "react";
import { Easing, interpolate, spring, useCurrentFrame } from "remotion";
import { evolvePath } from "@remotion/paths";

import { useClipConfig } from "./tokens";

const StaggerOffsetContext = React.createContext<number>(0);

export function useStaggerOffset(): number {
  return React.useContext(StaggerOffsetContext);
}

export interface StaggerProps {
  children: React.ReactNode;
  stepFrames?: number;
  startFrame?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const Stagger: React.FC<StaggerProps> = ({
  children,
  stepFrames = 5,
  startFrame = 0,
  className,
  style,
}) => {
  const parentOffset = useStaggerOffset();
  const items = React.Children.toArray(children);
  const content = items.map((child, index) => (
    <StaggerOffsetContext.Provider key={index} value={parentOffset + startFrame + index * stepFrames}>
      {child}
    </StaggerOffsetContext.Provider>
  ));
  if (className || style) {
    return (
      <div className={className} style={style}>
        {content}
      </div>
    );
  }
  return <>{content}</>;
};

export interface RevealProps {
  children: React.ReactNode;
  from?: "bottom" | "top" | "left" | "right" | "mask" | "fade";
  distance?: number;
  delayFrames?: number;
  durationFrames?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const Reveal: React.FC<RevealProps> = ({
  children,
  from = "bottom",
  distance = 24,
  delayFrames = 0,
  durationFrames = 14,
  className,
  style,
}) => {
  const frame = useCurrentFrame();
  const staggerOffset = useStaggerOffset();
  const start = staggerOffset + delayFrames;
  const progress = interpolate(frame, [start, start + Math.max(1, durationFrames)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });

  if (from === "mask") {
    return (
      <div className={className} style={{ overflow: "hidden", ...style }}>
        <div
          style={{
            opacity: interpolate(progress, [0, 0.25, 1], [0, 1, 1]),
            transform: `translateY(${(1 - progress) * 105}%)`,
          }}
        >
          {children}
        </div>
      </div>
    );
  }

  const dx = from === "left" ? -(1 - progress) * distance : from === "right" ? (1 - progress) * distance : 0;
  const dy = from === "bottom" ? (1 - progress) * distance : from === "top" ? -(1 - progress) * distance : 0;

  return (
    <div
      className={className}
      style={{
        opacity: progress,
        transform: from === "fade" ? undefined : `translate3d(${dx}px, ${dy}px, 0)`,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

export interface SpringBoxProps {
  children: React.ReactNode;
  delayFrames?: number;
  damping?: number;
  stiffness?: number;
  mass?: number;
  fromScale?: number;
  fromY?: number;
  fromOpacity?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const SpringBox: React.FC<SpringBoxProps> = ({
  children,
  delayFrames = 0,
  damping = 16,
  stiffness = 160,
  mass = 0.9,
  fromScale = 0.94,
  fromY = 18,
  fromOpacity = 0,
  className,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useClipConfig();
  const staggerOffset = useStaggerOffset();
  const local = Math.max(0, frame - (staggerOffset + delayFrames));
  const value = frame < staggerOffset + delayFrames
    ? 0
    : spring({
        frame: local,
        fps,
        config: { damping, stiffness, mass },
      });

  const scale = fromScale + (1 - fromScale) * value;
  const translateY = (1 - value) * fromY;
  const opacity = fromOpacity + (1 - fromOpacity) * Math.min(1, value * 1.4);

  return (
    <div
      className={className}
      style={{
        opacity,
        transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

export interface NumberRollProps {
  from?: number;
  to: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  separator?: string;
  startFrame?: number;
  durationFrames?: number;
  className?: string;
  style?: React.CSSProperties;
}

function formatNumber(value: number, decimals: number, separator: string): string {
  const fixed = value.toFixed(decimals);
  if (!separator) return fixed;
  const [integer, fraction] = fixed.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  return fraction !== undefined ? `${grouped}.${fraction}` : grouped;
}

export const NumberRoll: React.FC<NumberRollProps> = ({
  from = 0,
  to,
  decimals = 0,
  prefix = "",
  suffix = "",
  separator = ",",
  startFrame = 0,
  durationFrames = 24,
  className,
  style,
}) => {
  const frame = useCurrentFrame();
  const staggerOffset = useStaggerOffset();
  const start = staggerOffset + startFrame;
  const progress = interpolate(frame, [start, start + Math.max(1, durationFrames)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const current = from + (to - from) * progress;

  return (
    <span className={className} style={{ fontVariantNumeric: "tabular-nums", ...style }}>
      {prefix}
      {formatNumber(current, decimals, separator)}
      {suffix}
    </span>
  );
};

export interface PathDrawProps {
  d: string;
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: "butt" | "round" | "square";
  strokeLinejoin?: "miter" | "round" | "bevel";
  fill?: string;
  startFrame?: number;
  durationFrames?: number;
  opacity?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const PathDraw: React.FC<PathDrawProps> = ({
  d,
  stroke = "var(--mk-accent)",
  strokeWidth = 2,
  strokeLinecap = "round",
  strokeLinejoin = "round",
  fill = "none",
  startFrame = 0,
  durationFrames = 24,
  opacity = 1,
  className,
  style,
}) => {
  const frame = useCurrentFrame();
  const staggerOffset = useStaggerOffset();
  const start = staggerOffset + startFrame;
  const progress = interpolate(frame, [start, start + Math.max(1, durationFrames)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.inOut(Easing.cubic),
  });
  const evolved = evolvePath(progress, d);

  return (
    <path
      d={d}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap={strokeLinecap}
      strokeLinejoin={strokeLinejoin}
      strokeDasharray={evolved.strokeDasharray}
      strokeDashoffset={evolved.strokeDashoffset}
      opacity={progress <= 0 ? 0 : opacity}
      className={className}
      style={style}
    />
  );
};

export interface CameraKeyframe {
  atFrame: number;
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
}

export interface CameraRigProps {
  children: React.ReactNode;
  keyframes: readonly CameraKeyframe[];
  className?: string;
  style?: React.CSSProperties;
}

function sampleCamera(keyframes: readonly CameraKeyframe[], frame: number): Required<Omit<CameraKeyframe, "atFrame">> {
  if (keyframes.length === 0) return { x: 0, y: 0, scale: 1, rotation: 0 };
  const sorted = [...keyframes].sort((a, b) => a.atFrame - b.atFrame);
  const pick = (k: CameraKeyframe) => ({
    x: k.x ?? 0,
    y: k.y ?? 0,
    scale: k.scale ?? 1,
    rotation: k.rotation ?? 0,
  });
  if (frame <= sorted[0].atFrame) return pick(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (frame >= last.atFrame) return pick(last);

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (frame >= a.atFrame && frame <= b.atFrame) {
      const t = interpolate(frame, [a.atFrame, Math.max(a.atFrame + 1, b.atFrame)], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.inOut(Easing.cubic),
      });
      const va = pick(a);
      const vb = pick(b);
      return {
        x: va.x + (vb.x - va.x) * t,
        y: va.y + (vb.y - va.y) * t,
        scale: va.scale + (vb.scale - va.scale) * t,
        rotation: va.rotation + (vb.rotation - va.rotation) * t,
      };
    }
  }
  return pick(last);
}

export const CameraRig: React.FC<CameraRigProps> = ({ children, keyframes, className, style }) => {
  const frame = useCurrentFrame();
  const cam = sampleCamera(keyframes, frame);

  return (
    <div
      className={className}
      style={{
        width: "100%",
        height: "100%",
        transformOrigin: "50% 50%",
        transform: `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.scale}) rotate(${cam.rotation}deg)`,
        ...style,
      }}
    >
      {children}
    </div>
  );
};
