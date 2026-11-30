import React from "react";
import {
  evaluateProperty,
  type AnimValue,
  type VideoClip,
  type VideoColorGrade,
  type VideoVisualMask,
} from "@repurposer/video-spec";

function scalar(v: AnimValue | undefined, fallback: number): number {
  return typeof v === "number" ? v : fallback;
}

function vec2(v: AnimValue | undefined, fallback: [number, number]): [number, number] {
  return Array.isArray(v) ? [v[0], v[1]] : fallback;
}

export function sanitizeSvgId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "_");
}

export interface EvaluatedGrade {
  brightness: number;
  contrast: number;
  saturate: number;
  temperature: number;
  tint: number;
  vignette: number;
  grain: number;
  hasColorMatrix: boolean;
}

export function evaluateColorGrade(
  grade: VideoColorGrade,
  intensityOverride?: number,
  saturationOverride?: number,
): EvaluatedGrade {
  const intensity = Math.max(0, Math.min(1, intensityOverride ?? grade.intensity));
  const exposure = grade.exposure * intensity;
  const contrast = grade.contrast * intensity;
  const satRaw = saturationOverride !== undefined ? saturationOverride : grade.saturation;
  const saturation = satRaw * intensity;
  const temperature = grade.temperature * intensity;
  const tint = grade.tint * intensity;
  const vignette = Math.max(0, Math.min(1, grade.vignette * intensity));
  const grain = Math.max(0, Math.min(1, grade.grain * intensity));
  return {
    brightness: Math.max(0.1, 1 + exposure * 0.65),
    contrast: Math.max(0.1, 1 + contrast * 0.75),
    saturate: Math.max(0, 1 + saturation),
    temperature,
    tint,
    vignette,
    grain,
    hasColorMatrix: Math.abs(temperature) > 0.001 || Math.abs(tint) > 0.001,
  };
}

export function colorBalanceMatrix(temperature: number, tint: number): string {
  // Warm (+temperature) boosts R and nudges B down; cool (-temperature) reverses.
  // +tint shifts toward green; -tint shifts toward magenta.
  const rGain = 1 + temperature * 0.22 - tint * 0.08;
  const gGain = 1 + tint * 0.16;
  const bGain = 1 - temperature * 0.22 - tint * 0.08;
  const fmt = (n: number) => n.toFixed(4);
  return [
    `${fmt(rGain)} 0 0 0 0`,
    `0 ${fmt(gGain)} 0 0 0`,
    `0 0 ${fmt(bGain)} 0 0`,
    `0 0 0 1 0`,
  ].join(" ");
}

export interface ClipFxComputation {
  svgDefs: React.ReactNode;
  filterCss: string | undefined;
  maskStyle: React.CSSProperties;
  gradeOverlays: React.ReactNode;
}

export function computeClipFx(
  clip: VideoClip,
  frame: number,
  idScope = "",
): ClipFxComputation {
  const obj = clip.object;
  if (obj.kind === "audio") {
    return { svgDefs: null, filterCss: undefined, maskStyle: {}, gradeOverlays: null };
  }
  const scopePrefix = idScope ? `${sanitizeSvgId(idScope)}_` : "";
  const safeId = `${scopePrefix}${sanitizeSvgId(clip.clip_id)}`;
  const { width, height } = obj.layout;
  const animations = clip.animations;

  const blur = Math.max(0, scalar(evaluateProperty(animations, obj.object_id, "filter.blur", frame), 0));
  const motionBlur = Math.max(
    0,
    scalar(evaluateProperty(animations, obj.object_id, "filter.motion_blur", frame), 0),
  );
  const bloom = Math.max(
    0,
    scalar(evaluateProperty(animations, obj.object_id, "filter.bloom", frame), 0),
  );

  const rawGrade: VideoColorGrade | undefined =
    obj.kind === "video" || obj.kind === "image" ? obj.color_grade : undefined;
  const animGradeIntensity = evaluateProperty(animations, obj.object_id, "color_grade.intensity", frame);
  const animGradeSaturation = evaluateProperty(animations, obj.object_id, "color_grade.saturation", frame);
  const grade = rawGrade
    ? evaluateColorGrade(
        rawGrade,
        typeof animGradeIntensity === "number" ? animGradeIntensity : undefined,
        typeof animGradeSaturation === "number" ? animGradeSaturation : undefined,
      )
    : animGradeIntensity !== undefined || animGradeSaturation !== undefined
      ? evaluateColorGrade(
          {
            intensity: 1,
            exposure: 0,
            contrast: 0,
            saturation: 0,
            temperature: 0,
            tint: 0,
            vignette: 0,
            grain: 0,
          },
          typeof animGradeIntensity === "number" ? animGradeIntensity : 1,
          typeof animGradeSaturation === "number" ? animGradeSaturation : 0,
        )
      : null;

  const filterParts: string[] = [];
  if (blur > 0.01) filterParts.push(`blur(${blur.toFixed(2)}px)`);
  if (grade) {
    if (Math.abs(grade.brightness - 1) > 0.002) filterParts.push(`brightness(${grade.brightness.toFixed(4)})`);
    if (Math.abs(grade.contrast - 1) > 0.002) filterParts.push(`contrast(${grade.contrast.toFixed(4)})`);
    if (Math.abs(grade.saturate - 1) > 0.002) filterParts.push(`saturate(${grade.saturate.toFixed(4)})`);
  }

  const defsNodes: React.ReactNode[] = [];
  const needSvgFilter = motionBlur > 0.01 || bloom > 0.01 || Boolean(grade?.hasColorMatrix);
  if (needSvgFilter) {
    const fxId = `fx_${safeId}`;
    let lastResult = "SourceGraphic";
    const primitives: React.ReactNode[] = [];
    if (grade?.hasColorMatrix) {
      primitives.push(
        <feColorMatrix
          key="grade_wb"
          in={lastResult}
          type="matrix"
          values={colorBalanceMatrix(grade.temperature, grade.tint)}
          result="graded"
        />,
      );
      lastResult = "graded";
    }
    if (motionBlur > 0.01) {
      primitives.push(
        <feGaussianBlur
          key="mblur"
          in={lastResult}
          stdDeviation={`${motionBlur.toFixed(2)} 0`}
          edgeMode="duplicate"
          result="mblurred"
        />,
      );
      lastResult = "mblurred";
    }
    if (bloom > 0.01) {
      const slope = (0.35 * bloom).toFixed(4);
      const radius = (6 + bloom * 10).toFixed(2);
      primitives.push(
        <feColorMatrix
          key="bloom_hi"
          in={lastResult}
          type="matrix"
          values={`${slope} 0 0 0 0  0 ${slope} 0 0 0  0 0 ${slope} 0 0  0 0 0 1 0`}
          result="bloom_hi"
        />,
        <feGaussianBlur
          key="bloom_blur"
          in="bloom_hi"
          stdDeviation={radius}
          result="bloom_glow"
        />,
        <feBlend
          key="bloom_mix"
          in={lastResult}
          in2="bloom_glow"
          mode="screen"
          result="bloomed"
        />,
      );
      lastResult = "bloomed";
    }
    defsNodes.push(
      <filter
        key={fxId}
        id={fxId}
        x="-20%"
        y="-20%"
        width="140%"
        height="140%"
        colorInterpolationFilters="sRGB"
      >
        {primitives}
      </filter>,
    );
    filterParts.push(`url(#${fxId})`);
  }

  let maskStyle: React.CSSProperties = {};
  const mask: VideoVisualMask | undefined = obj.mask;
  if (mask) {
    const maskId = `mask_${safeId}`;
    const featherId = `mask_feather_${safeId}`;
    const center = vec2(evaluateProperty(animations, obj.object_id, "mask.center", frame), mask.center);
    const size = vec2(evaluateProperty(animations, obj.object_id, "mask.size", frame), mask.size);
    const progress = Math.max(
      0,
      Math.min(1, scalar(evaluateProperty(animations, obj.object_id, "mask.progress", frame), mask.progress ?? 1)),
    );
    const feather = Math.max(
      0,
      scalar(evaluateProperty(animations, obj.object_id, "mask.feather", frame), mask.feather_px ?? 0),
    );
    const angle = mask.angle_deg ?? 0;
    const invert = Boolean(mask.invert);
    const cx = center[0] * width;
    const cy = center[1] * height;
    const sw = size[0] * width;
    const sh = size[1] * height;
    const fill = invert ? "#000000" : "#FFFFFF";
    const bgFill = invert ? "#FFFFFF" : "#000000";

    if (feather > 0.01) {
      defsNodes.push(
        <filter key={featherId} id={featherId} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation={(feather / 2).toFixed(2)} />
        </filter>,
      );
    }

    const shapeProps = {
      fill,
      filter: feather > 0.01 ? `url(#${featherId})` : undefined,
      transform: angle !== 0 ? `rotate(${angle} ${cx} ${cy})` : undefined,
    };

    let shapeNode: React.ReactNode = null;
    if (mask.shape === "circle") {
      const r = Math.min(sw, sh) * 0.5 * progress;
      shapeNode = <circle cx={cx} cy={cy} r={Math.max(0, r)} {...shapeProps} />;
    } else if (mask.shape === "ellipse") {
      shapeNode = (
        <ellipse
          cx={cx}
          cy={cy}
          rx={Math.max(0, sw * 0.5 * progress)}
          ry={Math.max(0, sh * 0.5 * progress)}
          {...shapeProps}
        />
      );
    } else if (mask.shape === "pill") {
      const rw = Math.max(0, sw * progress);
      const rh = Math.max(0, sh * progress);
      const r = Math.min(rw, rh) / 2;
      shapeNode = <rect x={cx - rw / 2} y={cy - rh / 2} width={rw} height={rh} rx={r} ry={r} {...shapeProps} />;
    } else if (mask.shape === "linear_wipe") {
      const diag = Math.hypot(width, height) * 1.25;
      const revealW = diag * progress;
      shapeNode = (
        <rect
          x={cx - diag / 2}
          y={cy - diag / 2}
          width={Math.max(0, revealW)}
          height={diag}
          {...shapeProps}
        />
      );
    } else if (mask.shape === "polygon" && mask.points && mask.points.length >= 3) {
      const scaled = mask.points
        .map(([px, py]) => {
          const x = cx + (px * width - cx) * progress;
          const y = cy + (py * height - cy) * progress;
          return `${x.toFixed(2)},${y.toFixed(2)}`;
        })
        .join(" ");
      shapeNode = <polygon points={scaled} {...shapeProps} />;
    } else {
      const rw = Math.max(0, sw * progress);
      const rh = Math.max(0, sh * progress);
      const rx = Math.min(mask.corner_radius ?? 0, rw / 2, rh / 2);
      shapeNode = <rect x={cx - rw / 2} y={cy - rh / 2} width={rw} height={rh} rx={rx} ry={rx} {...shapeProps} />;
    }

    defsNodes.push(
      <mask
        key={maskId}
        id={maskId}
        maskUnits="userSpaceOnUse"
        style={{ maskType: "luminance" }}
        x={0}
        y={0}
        width={width}
        height={height}
      >
        <rect x={0} y={0} width={width} height={height} fill={bgFill} />
        {shapeNode}
      </mask>,
    );
    maskStyle = {
      maskImage: `url(#${maskId})`,
      WebkitMaskImage: `url(#${maskId})`,
      maskMode: "luminance",
    };
  }

  const svgDefs =
    defsNodes.length > 0 ? (
      <svg
        width={0}
        height={0}
        aria-hidden="true"
        style={{ position: "absolute", width: 0, height: 0, overflow: "hidden", pointerEvents: "none" }}
      >
        <defs>{defsNodes}</defs>
      </svg>
    ) : null;

  const gradeOverlays =
    grade && (grade.vignette > 0.005 || grade.grain > 0.005) ? (
      <GradeOverlayLayers
        idPrefix={safeId}
        vignette={grade.vignette}
        grain={grade.grain}
        frame={frame}
      />
    ) : null;

  return {
    svgDefs,
    filterCss: filterParts.length > 0 ? filterParts.join(" ") : undefined,
    maskStyle,
    gradeOverlays,
  };
}

export const GradeOverlayLayers: React.FC<{
  idPrefix: string;
  vignette: number;
  grain: number;
  frame: number;
}> = ({ idPrefix, vignette, grain, frame }) => {
  const grainFilterId = `grain_${idPrefix}`;
  // Deterministic per-frame seed so Web Player and Remotion server export produce identical grain.
  const seed = ((frame * 17 + 13) % 97) + 1;
  return (
    <>
      {vignette > 0.005 && (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 44%, rgba(0,0,0,${(
              vignette * 0.82
            ).toFixed(3)}) 100%)`,
          }}
        />
      )}
      {grain > 0.005 && (
        <svg
          aria-hidden="true"
          width="100%"
          height="100%"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            pointerEvents: "none",
            opacity: Math.min(0.42, grain * 0.42),
            mixBlendMode: "overlay",
          }}
        >
          <defs>
            <filter id={grainFilterId}>
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.82"
                numOctaves={2}
                seed={seed}
                stitchTiles="stitch"
              />
              <feColorMatrix type="saturate" values="0" />
            </filter>
          </defs>
          <rect width="100%" height="100%" filter={`url(#${grainFilterId})`} />
        </svg>
      )}
    </>
  );
};

export function frameStyle(frame?: {
  corner_radius?: number;
  border_color?: string;
  border_width?: number;
  shadow?: "none" | "soft" | "elevated";
}): React.CSSProperties {
  if (!frame) return {};
  const shadowCss =
    frame.shadow === "elevated"
      ? "0 24px 60px rgba(0, 0, 0, 0.48), 0 6px 18px rgba(0, 0, 0, 0.28)"
      : frame.shadow === "soft"
        ? "0 12px 32px rgba(0, 0, 0, 0.28)"
        : undefined;
  return {
    borderRadius: frame.corner_radius ? `${frame.corner_radius}px` : undefined,
    border:
      frame.border_color && frame.border_width && frame.border_width > 0
        ? `${frame.border_width}px solid ${frame.border_color}`
        : undefined,
    boxShadow: shadowCss,
    boxSizing: "border-box",
    overflow: "hidden",
  };
}

export function croppedMediaStyle(
  fit: "cover" | "contain",
  crop?: { x: number; y: number; width: number; height: number },
): React.CSSProperties {
  if (!crop || (crop.x === 0 && crop.y === 0 && crop.width === 1 && crop.height === 1)) {
    return { width: "100%", height: "100%", objectFit: fit };
  }
  return {
    position: "absolute",
    left: `${(-crop.x / crop.width) * 100}%`,
    top: `${(-crop.y / crop.height) * 100}%`,
    width: `${(1 / crop.width) * 100}%`,
    height: `${(1 / crop.height) * 100}%`,
    maxWidth: "none",
    maxHeight: "none",
    objectFit: fit,
  };
}
