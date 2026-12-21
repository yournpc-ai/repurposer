import type { VideoColorGrade, VideoPostProcess, VideoVisualFx } from "@rookie/video-spec";
import { canvasOf, svg } from "./media";
import { createGrainOverlay, createSurfaceOverlay } from "./textures";

let nextId = 0;
let cachedFisheyeMapUrl: string | undefined;

/** Deterministic 128x128 radial lens displacement PNG (R=dx, G=dy around 128). */
function fisheyeMapUrl(): string {
  if (cachedFisheyeMapUrl) return cachedFisheyeMapUrl;
  const size = 128;
  const canvas = canvasOf(size, size);
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const r2 = nx * nx + ny * ny;
      const r = Math.sqrt(r2);
      // Smooth radial barrel warp peaking near mid-outer rim and tapering at corners
      const factor = r > 1e-5 ? Math.min(1, r2) * (1 - 0.18 * Math.max(0, r - 1)) : 0;
      const dx = -nx * factor * 0.5;
      const dy = -ny * factor * 0.5;
      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(128 + dx * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + dy * 255)));
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  cachedFisheyeMapUrl = canvas.toDataURL("image/png");
  return cachedFisheyeMapUrl;
}

function buildDiscreteTable(levels: number): string {
  const n = Math.max(2, Math.min(16, Math.round(levels)));
  const vals: string[] = [];
  for (let i = 0; i < n; i++) vals.push((i / (n - 1)).toFixed(4));
  return vals.join(" ");
}

// False-color thermal palette (deep indigo -> cobalt -> cyan -> vivid yellow -> orange -> white)
const THERMAL_R = "0.0431 0.0824 0.1137 0.0235 0.1333 0.5294 0.9804 0.9765 1.0000";
const THERMAL_G = "0.0196 0.0706 0.3059 0.7137 0.8275 0.8784 0.8000 0.4510 0.9843";
const THERMAL_B = "0.2118 0.5412 0.8471 0.8314 0.5294 0.2510 0.0824 0.0863 0.9216";
const REC709_GRAY_RGB =
  "0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0 0 0 1 0";

export interface VisualFxFrameState {
  invert?: number;
  thermal?: number;
  gradientMapMix?: number;
  posterize?: number;
  hueRotate?: number;
  fisheye?: number;
}

function buildGradientMapTables(stops: readonly string[]): [string, string, string] {
  const rs: string[] = [];
  const gs: string[] = [];
  const bs: string[] = [];
  for (const hex of stops) {
    const [r, g, b] = hexToRgbUnit(hex);
    rs.push(r.toFixed(4));
    gs.push(g.toFixed(4));
    bs.push(b.toFixed(4));
  }
  return [rs.join(" "), gs.join(" "), bs.join(" ")];
}

function hexToRgbUnit(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function buildChannelTable(
  sCurve: number,
  shadowBias: number,
  highlightBias: number,
): string {
  const steps = 16;
  const values: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const x = i / steps;
    // Filmic smoothstep S-curve blending around midtones
    const smooth = x * x * (3 - 2 * x);
    let y = x + (smooth - x) * sCurve * 0.55;
    // 3-way split toning: shadows affect low luma, highlights affect high luma
    const shadowWeight = Math.pow(1 - x, 2.2);
    const highlightWeight = Math.pow(x, 2.2);
    y += shadowBias * shadowWeight * 0.16 + highlightBias * highlightWeight * 0.16;
    values.push(Math.max(0, Math.min(1, y)).toFixed(4));
  }
  return values.join(" ");
}

/**
 * Deterministic 33-entry Rec.709 soft-knee luminance threshold LUT.
 * Strictly outputs 0.0000 below `threshold - knee` so darks and midtones never wash out.
 */
function buildThresholdTable(threshold: number, knee: number, gamma: number): string {
  const steps = 32;
  const floor = Math.max(0, threshold - knee);
  const span = Math.max(0.02, 1 - floor);
  const values: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const x = i / steps;
    if (x <= floor) {
      values.push("0.0000");
    } else {
      const t = Math.min(1, (x - floor) / span);
      const soft = t * t * (3 - 2 * t);
      const y = Math.pow(soft, gamma);
      values.push(Math.max(0, Math.min(1, y)).toFixed(4));
    }
  }
  return values.join(" ");
}

const REC709_LUMA_TO_ALPHA = "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.2126 0.7152 0.0722 0 0";

export interface GradeLayerOptions {
  backdrop?: boolean;
  /** Optional orthogonal PostProcessStack (takes precedence over legacy color_grade optics with its own intensity). */
  post?: VideoPostProcess;
  /** Optional orthogonal per-clip visual FX (invert/thermal/posterize/hue_rotate/fisheye). */
  fx?: VideoVisualFx;
  /** Separate element that receives post-filter overlays (paper, grain, vignette) so overlays are never blurred/fringed by SVG filters. */
  overlayParent?: HTMLElement;
  /** Exact pixel dimensions for canvas overlay size (and userSpaceOnUse bounds when clipToStage is true). */
  size?: { width: number; height: number };
  /** Lock SVG filter bounds to [0, 0, width, height] for full-stage post-processing (avoids 44% overscan). */
  clipToStage?: boolean;
}

/** Grade presets arrive expanded to their numeric controls. A zero channel is an intentional override. */
export function gradeLayer(parent: HTMLElement, grade?: VideoColorGrade, opts?: GradeLayerOptions) {
  const id = "grade" + nextId++;
  const post = opts?.post;
  const opticsSource = post ?? grade;
  const overlayHost = opts?.overlayParent ?? parent;
  const container = svg("svg"), defs = svg("defs"), filter = svg("filter");
  Object.assign(container.style, { position: "absolute", width: "0", height: "0", pointerEvents: "none" });
  filter.id = id;
  filter.setAttribute("color-interpolation-filters", "sRGB");
  if (opts?.size && opts.clipToStage && !opts.backdrop) {
    filter.setAttribute("filterUnits", "userSpaceOnUse");
    filter.setAttribute("x", "0");
    filter.setAttribute("y", "0");
    filter.setAttribute("width", String(opts.size.width));
    filter.setAttribute("height", String(opts.size.height));
  } else {
    filter.setAttribute("x", "-10%");
    filter.setAttribute("y", "-10%");
    filter.setAttribute("width", "120%");
    filter.setAttribute("height", "120%");
  }

  const balance = svg("feColorMatrix");
  balance.setAttribute("type", "matrix");
  balance.setAttribute("in", "SourceGraphic");
  balance.setAttribute("result", "balanced");

  // 3-way Split Toning & Filmic S-Curve via deterministic 17-entry LUT
  const transfer = svg("feComponentTransfer");
  transfer.setAttribute("in", "balanced");
  transfer.setAttribute("result", "toned");
  const funcR = svg("feFuncR"), funcG = svg("feFuncG"), funcB = svg("feFuncB");
  funcR.setAttribute("type", "table");
  funcG.setAttribute("type", "table");
  funcB.setAttribute("type", "table");
  transfer.append(funcR, funcG, funcB);

  const motion = svg("feGaussianBlur");
  motion.setAttribute("in", "toned");
  motion.setAttribute("edgeMode", "duplicate");
  motion.setAttribute("result", "image");

  // Shared Rec.709 Luminance extractor for highlight-gated optical stages
  const lumaExtract = svg("feColorMatrix");
  lumaExtract.setAttribute("type", "matrix");
  lumaExtract.setAttribute("values", REC709_LUMA_TO_ALPHA);
  lumaExtract.setAttribute("result", "luma_alpha");

  // 1) True Luminance-Threshold Dual-Scale Bloom (screen-blended to prevent highlight blowout)
  const bloomTransfer = svg("feComponentTransfer");
  bloomTransfer.setAttribute("in", "luma_alpha");
  bloomTransfer.setAttribute("result", "bloom_mask");
  const bloomFuncA = svg("feFuncA");
  bloomFuncA.setAttribute("type", "table");
  bloomTransfer.append(bloomFuncA);

  const bloomIsolate = svg("feComposite");
  bloomIsolate.setAttribute("in2", "bloom_mask");
  bloomIsolate.setAttribute("operator", "in");
  bloomIsolate.setAttribute("result", "bloom_hi");

  const bloomCore = svg("feGaussianBlur");
  bloomCore.setAttribute("in", "bloom_hi");
  bloomCore.setAttribute("edgeMode", "none");
  bloomCore.setAttribute("result", "bloom_core");

  const bloomWide = svg("feGaussianBlur");
  bloomWide.setAttribute("in", "bloom_hi");
  bloomWide.setAttribute("edgeMode", "none");
  bloomWide.setAttribute("result", "bloom_wide");

  const bloomPyramid = svg("feComposite");
  bloomPyramid.setAttribute("in", "bloom_core");
  bloomPyramid.setAttribute("in2", "bloom_wide");
  bloomPyramid.setAttribute("operator", "arithmetic");
  bloomPyramid.setAttribute("k1", "0");
  bloomPyramid.setAttribute("k4", "0");
  bloomPyramid.setAttribute("result", "bloom_pyr");

  const bloomBlend = svg("feBlend");
  bloomBlend.setAttribute("in2", "bloom_pyr");
  bloomBlend.setAttribute("mode", "screen");
  bloomBlend.setAttribute("result", "with_bloom");

  // 2) Independent High-Threshold (>=0.88) Horizontal Anamorphic Streak (screen-blended)
  const streakTransfer = svg("feComponentTransfer");
  streakTransfer.setAttribute("in", "luma_alpha");
  streakTransfer.setAttribute("result", "streak_mask");
  const streakFuncA = svg("feFuncA");
  streakFuncA.setAttribute("type", "table");
  streakTransfer.append(streakFuncA);

  const streakIsolate = svg("feComposite");
  streakIsolate.setAttribute("in2", "streak_mask");
  streakIsolate.setAttribute("operator", "in");
  streakIsolate.setAttribute("result", "streak_hi");

  const streakBlur = svg("feGaussianBlur");
  streakBlur.setAttribute("in", "streak_hi");
  streakBlur.setAttribute("edgeMode", "none");
  streakBlur.setAttribute("result", "streak_blur");

  const streakTintMatrix = svg("feColorMatrix");
  streakTintMatrix.setAttribute("type", "matrix");
  streakTintMatrix.setAttribute("in", "streak_blur");
  streakTintMatrix.setAttribute("result", "streak_tinted");

  const streakBlend = svg("feBlend");
  streakBlend.setAttribute("in2", "streak_tinted");
  streakBlend.setAttribute("mode", "screen");
  streakBlend.setAttribute("result", "with_streak");

  // 3) True Luminance-Gated Film Halation (warm red-orange glow, screen-blended)
  const halTransfer = svg("feComponentTransfer");
  halTransfer.setAttribute("in", "luma_alpha");
  halTransfer.setAttribute("result", "hal_mask");
  const halFuncA = svg("feFuncA");
  halFuncA.setAttribute("type", "table");
  halFuncA.setAttribute("tableValues", buildThresholdTable(0.76, 0.07, 1.55));
  halTransfer.append(halFuncA);

  const halIsolate = svg("feComposite");
  halIsolate.setAttribute("in2", "hal_mask");
  halIsolate.setAttribute("operator", "in");
  halIsolate.setAttribute("result", "hal_hi");

  const halTint = svg("feColorMatrix");
  halTint.setAttribute("type", "matrix");
  halTint.setAttribute("in", "hal_hi");
  halTint.setAttribute("result", "hal_tinted");

  const halBlur = svg("feGaussianBlur");
  halBlur.setAttribute("in", "hal_tinted");
  halBlur.setAttribute("edgeMode", "none");
  halBlur.setAttribute("result", "hal_blur");

  const halBlend = svg("feBlend");
  halBlend.setAttribute("in2", "hal_blur");
  halBlend.setAttribute("mode", "screen");
  halBlend.setAttribute("result", "with_hal");

  // 4) RGB Chromatic Aberration: isolate R (+dx) and B (-dx), keep G centered, recombine cleanly
  const caR = svg("feColorMatrix");
  caR.setAttribute("type", "matrix");
  caR.setAttribute("values", "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0");
  caR.setAttribute("result", "ca_r");
  const caROff = svg("feOffset");
  caROff.setAttribute("in", "ca_r");
  caROff.setAttribute("result", "ca_r_off");
  const caG = svg("feColorMatrix");
  caG.setAttribute("type", "matrix");
  caG.setAttribute("values", "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0");
  caG.setAttribute("result", "ca_g");
  const caB = svg("feColorMatrix");
  caB.setAttribute("type", "matrix");
  caB.setAttribute("values", "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0");
  caB.setAttribute("result", "ca_b");
  const caBOff = svg("feOffset");
  caBOff.setAttribute("in", "ca_b");
  caBOff.setAttribute("result", "ca_b_off");
  const caRG = svg("feBlend");
  caRG.setAttribute("in", "ca_r_off");
  caRG.setAttribute("in2", "ca_g");
  caRG.setAttribute("mode", "screen");
  caRG.setAttribute("result", "ca_rg");
  const caRGB = svg("feBlend");
  caRGB.setAttribute("in", "ca_rg");
  caRGB.setAttribute("in2", "ca_b_off");
  caRGB.setAttribute("mode", "screen");
  caRGB.setAttribute("result", "with_ca");

  // 5) Per-clip stylize FX: Thermal false-color LUT, Pop-Art Posterize, and Radial Fisheye Displacement
  const thermGray = svg("feColorMatrix");
  thermGray.setAttribute("type", "matrix");
  thermGray.setAttribute("values", REC709_GRAY_RGB);
  thermGray.setAttribute("result", "therm_gray");
  const thermMap = svg("feComponentTransfer");
  thermMap.setAttribute("in", "therm_gray");
  thermMap.setAttribute("result", "therm_colored");
  const thermR = svg("feFuncR"), thermG = svg("feFuncG"), thermB = svg("feFuncB");
  thermR.setAttribute("type", "table"); thermR.setAttribute("tableValues", THERMAL_R);
  thermG.setAttribute("type", "table"); thermG.setAttribute("tableValues", THERMAL_G);
  thermB.setAttribute("type", "table"); thermB.setAttribute("tableValues", THERMAL_B);
  thermMap.append(thermR, thermG, thermB);
  const thermMix = svg("feComposite");
  thermMix.setAttribute("in", "therm_colored");
  thermMix.setAttribute("operator", "arithmetic");
  thermMix.setAttribute("k1", "0");
  thermMix.setAttribute("k4", "0");
  thermMix.setAttribute("result", "with_thermal");

  // Custom N-stop Gradient Map LUT (preserves source alpha identically via feFuncA type="identity" + arithmetic mix)
  const gmapGray = svg("feColorMatrix");
  gmapGray.setAttribute("type", "matrix");
  gmapGray.setAttribute("values", REC709_GRAY_RGB);
  gmapGray.setAttribute("result", "gmap_gray");
  const gmapMap = svg("feComponentTransfer");
  gmapMap.setAttribute("in", "gmap_gray");
  gmapMap.setAttribute("result", "gmap_colored");
  const gmapR = svg("feFuncR"), gmapG = svg("feFuncG"), gmapB = svg("feFuncB"), gmapA = svg("feFuncA");
  gmapR.setAttribute("type", "table");
  gmapG.setAttribute("type", "table");
  gmapB.setAttribute("type", "table");
  gmapA.setAttribute("type", "identity");
  gmapMap.append(gmapR, gmapG, gmapB, gmapA);
  const gmapMix = svg("feComposite");
  gmapMix.setAttribute("in", "gmap_colored");
  gmapMix.setAttribute("operator", "arithmetic");
  gmapMix.setAttribute("k1", "0");
  gmapMix.setAttribute("k4", "0");
  gmapMix.setAttribute("result", "with_gmap");

  const postTransfer = svg("feComponentTransfer");
  postTransfer.setAttribute("result", "with_posterize");
  const postR = svg("feFuncR"), postG = svg("feFuncG"), postB = svg("feFuncB");
  postR.setAttribute("type", "discrete");
  postG.setAttribute("type", "discrete");
  postB.setAttribute("type", "discrete");
  postTransfer.append(postR, postG, postB);

  const fishImg = svg("feImage");
  fishImg.setAttribute("preserveAspectRatio", "none");
  fishImg.setAttribute("result", "fisheye_map");
  const fishDisp = svg("feDisplacementMap");
  fishDisp.setAttribute("in2", "fisheye_map");
  fishDisp.setAttribute("xChannelSelector", "R");
  fishDisp.setAttribute("yChannelSelector", "G");
  fishDisp.setAttribute("result", "with_fisheye");

  defs.append(filter);
  container.append(defs);
  document.body.append(container);

  const overlayW = opts?.size?.width ?? (parseFloat(parent.style.width) || 1920);
  const overlayH = opts?.size?.height ?? (parseFloat(parent.style.height) || 1080);

  const surfaceKind = opticsSource?.surface_texture && opticsSource.surface_texture !== "none" ? opticsSource.surface_texture : undefined;
  const surface = surfaceKind && (opticsSource?.surface_opacity ?? 0) > 0
    ? createSurfaceOverlay(overlayHost, surfaceKind, overlayW, overlayH)
    : undefined;

  const grain = opticsSource?.grain ? createGrainOverlay(overlayHost, overlayW, overlayH) : undefined;

  const vignette = opticsSource?.vignette ? document.createElement("div") : undefined;
  if (vignette) {
    Object.assign(vignette.style, {
      position: "absolute", inset: "0", zIndex: "2147483647", pointerEvents: "none",
      background: "radial-gradient(ellipse at center,transparent 44%,#000 100%)",
    });
    vignette.dataset.rookiePostOverlay = "vignette";
    overlayHost.append(vignette);
  }

  return {
    filterId: id,
    draw(
      frame: number,
      intensity = grade?.intensity ?? 0,
      saturation = grade?.saturation ?? 0,
      blur = 0,
      directional = 0,
      bloom?: number,
      streak?: number,
      fxState?: VisualFxFrameState,
    ) {
      const colorIntensity = grade ? intensity : 0;
      const opticsIntensity = post ? post.intensity : intensity;
      const temperature = (grade?.temperature ?? 0) * colorIntensity;
      const tint = (grade?.tint ?? 0) * colorIntensity;
      const sCurve = (grade?.s_curve ?? 0) * colorIntensity;
      const halation = (opticsSource?.halation ?? 0) * opticsIntensity;
      const ca = (opticsSource?.chromatic_aberration ?? 0) * opticsIntensity;
      const effectiveBloom = bloom !== undefined ? bloom : (opticsSource?.bloom ?? 0) * opticsIntensity;
      const effectiveStreak = streak !== undefined ? streak : (opticsSource?.anamorphic_streak ?? 0) * opticsIntensity;
      const fxInvert = Math.max(0, Math.min(1, fxState?.invert ?? opts?.fx?.invert ?? 0));
      const fxThermal = Math.max(0, Math.min(1, fxState?.thermal ?? opts?.fx?.thermal ?? 0));
      const gmapStops = opts?.fx?.gradient_map?.stops;
      const fxGmapMix = gmapStops && gmapStops.length >= 2
        ? Math.max(0, Math.min(1, fxState?.gradientMapMix ?? opts?.fx?.gradient_map?.mix ?? 1))
        : 0;
      const fxPosterize = Math.round(fxState?.posterize ?? opts?.fx?.posterize ?? 0);
      const fxHue = fxState?.hueRotate ?? opts?.fx?.hue_rotate ?? 0;
      const fxFisheye = Math.max(-1, Math.min(1, fxState?.fisheye ?? opts?.fx?.fisheye ?? 0));
      const hasSplit = Boolean(grade?.shadows_tint || grade?.highlights_tint) && colorIntensity > 0;
      const needsLumaOptics = effectiveBloom > 0.001 || effectiveStreak > 0.001 || halation > 0.001;
      const needsFxSvg = fxThermal > 0.001 || fxGmapMix > 0.001 || fxPosterize >= 2 || Math.abs(fxFisheye) > 0.001;
      const needsSvg = Boolean(temperature || tint || directional || sCurve || hasSplit || needsLumaOptics || ca || needsFxSvg);

      const filters: string[] = [];
      const hasBasicTone = Boolean(
        grade && ((grade.exposure ?? 0) * colorIntensity || (grade.contrast ?? 0) * colorIntensity || saturation * colorIntensity),
      ) || Boolean(saturation);
      if (hasBasicTone) {
        filters.push(
          "brightness(" + (1 + (grade?.exposure ?? 0) * colorIntensity * 0.65).toFixed(4) + ")",
          "contrast(" + (1 + (grade?.contrast ?? 0) * colorIntensity * 0.75).toFixed(4) + ")",
          "saturate(" + Math.max(0, 1 + saturation * (grade ? colorIntensity : intensity)).toFixed(4) + ")",
        );
      }

      if (needsSvg) {
        balance.setAttribute(
          "values",
          [
            1 + temperature * 0.22 - tint * 0.08, 0, 0, 0, 0,
            0, 1 + tint * 0.16, 0, 0, 0,
            0, 0, 1 - temperature * 0.22 - tint * 0.08, 0, 0,
            0, 0, 0, 1, 0,
          ].join(" "),
        );
        const nodes: Element[] = [balance];
        let head = "balanced";

        if (sCurve > 0.001 || hasSplit) {
          const [sr, sg, sb] = grade?.shadows_tint ? hexToRgbUnit(grade.shadows_tint) : [0.5, 0.5, 0.5];
          const [hr, hg, hb] = grade?.highlights_tint ? hexToRgbUnit(grade.highlights_tint) : [0.5, 0.5, 0.5];
          const sm = grade?.shadows_tint ? colorIntensity : 0;
          const hm = grade?.highlights_tint ? colorIntensity : 0;
          funcR.setAttribute("tableValues", buildChannelTable(sCurve, (sr - 0.5) * 2 * sm, (hr - 0.5) * 2 * hm));
          funcG.setAttribute("tableValues", buildChannelTable(sCurve, (sg - 0.5) * 2 * sm, (hg - 0.5) * 2 * hm));
          funcB.setAttribute("tableValues", buildChannelTable(sCurve, (sb - 0.5) * 2 * sm, (hb - 0.5) * 2 * hm));
          transfer.setAttribute("in", head);
          nodes.push(transfer);
          head = "toned";
        }

        if (directional > 0.001) {
          motion.setAttribute("in", head);
          motion.setAttribute("stdDeviation", directional.toFixed(2) + " 0");
          nodes.push(motion);
          head = "image";
        }

        if (needsLumaOptics) {
          // Extract Rec.709 luminance ONCE from the pre-glow base image so bloom, streak & halation never cascade-feed each other.
          const lumaSource = head;
          lumaExtract.setAttribute("in", lumaSource);
          nodes.push(lumaExtract);

          if (halation > 0.001) {
            // feColorMatrix operates on unpremultiplied RGBA: keep pure Kodak red-orange hue in RGB and scale energy via Alpha.
            const halAlpha = Math.min(1.0, halation * 1.15);
            halIsolate.setAttribute("in", lumaSource);
            halTint.setAttribute(
              "values",
              `1 0 0 0 0 ` +
              `0 0.26 0 0 0 ` +
              `0 0 0.05 0 0 ` +
              `0 0 0 ${halAlpha.toFixed(4)} 0`,
            );
            halBlur.setAttribute("stdDeviation", (8 + 14 * Math.min(1, halation)).toFixed(2));
            halBlend.setAttribute("in", head);
            nodes.push(halTransfer, halIsolate, halTint, halBlur, halBlend);
            head = "with_hal";
          }

          if (effectiveBloom > 0.001) {
            const threshold = opticsSource?.bloom_threshold ?? 0.72;
            const bUnit = Math.min(1, effectiveBloom);
            // Smoothly map [0..2] (supporting beat flash animations) into blowout-safe screen strength [0..1]
            const energy = effectiveBloom <= 1 ? effectiveBloom * 0.78 : Math.min(1, 0.78 + (effectiveBloom - 1) * 0.22);
            bloomFuncA.setAttribute("tableValues", buildThresholdTable(threshold, 0.08, 1.35));
            bloomIsolate.setAttribute("in", lumaSource);
            bloomCore.setAttribute("stdDeviation", (5 + 6 * bUnit).toFixed(2));
            bloomWide.setAttribute("stdDeviation", (18 + 26 * bUnit).toFixed(2));
            bloomPyramid.setAttribute("k2", (0.56 * energy).toFixed(4));
            bloomPyramid.setAttribute("k3", (0.44 * energy).toFixed(4));
            bloomBlend.setAttribute("in", head);
            nodes.push(bloomTransfer, bloomIsolate, bloomCore, bloomWide, bloomPyramid, bloomBlend);
            head = "with_bloom";
          }

          if (effectiveStreak > 0.001) {
            // Independent high threshold >= 0.88 so ordinary white text/UI never gets smeared horizontally.
            // feColorMatrix runs on unpremultiplied RGBA: keep exact tint hue in RGB [0..1] and boost horizontal spread via Alpha before screen blend.
            const streakThreshold = Math.max(0.88, (opticsSource?.bloom_threshold ?? 0.72) + 0.12);
            const sUnit = Math.min(1, effectiveStreak);
            const sAlphaBoost = Math.min(4.0, effectiveStreak * 3.8);
            const [tr, tg, tb] = opticsSource?.anamorphic_tint ? hexToRgbUnit(opticsSource.anamorphic_tint) : [1, 1, 1];
            streakFuncA.setAttribute("tableValues", buildThresholdTable(streakThreshold, 0.04, 2.1));
            streakIsolate.setAttribute("in", lumaSource);
            streakBlur.setAttribute("stdDeviation", (22 + 34 * sUnit).toFixed(2) + " 1.2");
            streakTintMatrix.setAttribute(
              "values",
              `${tr.toFixed(4)} 0 0 0 0 ` +
              `0 ${tg.toFixed(4)} 0 0 0 ` +
              `0 0 ${tb.toFixed(4)} 0 0 ` +
              `0 0 0 ${sAlphaBoost.toFixed(4)} 0`,
            );
            streakBlend.setAttribute("in", head);
            nodes.push(streakTransfer, streakIsolate, streakBlur, streakTintMatrix, streakBlend);
            head = "with_streak";
          }
        }

        if (ca > 0.001) {
          const dx = (1.0 + 4.5 * ca).toFixed(2);
          caR.setAttribute("in", head);
          caG.setAttribute("in", head);
          caB.setAttribute("in", head);
          caROff.setAttribute("dx", dx);
          caROff.setAttribute("dy", "0");
          caBOff.setAttribute("dx", "-" + dx);
          caBOff.setAttribute("dy", "0");
          nodes.push(caR, caROff, caG, caB, caBOff, caRG, caRGB);
          head = "with_ca";
        }

        if (fxThermal > 0.001) {
          thermGray.setAttribute("in", head);
          thermMix.setAttribute("in2", head);
          thermMix.setAttribute("k2", fxThermal.toFixed(4));
          thermMix.setAttribute("k3", (1 - fxThermal).toFixed(4));
          nodes.push(thermGray, thermMap, thermMix);
          head = "with_thermal";
        }

        if (fxGmapMix > 0.001 && gmapStops) {
          const [rt, gt, bt] = buildGradientMapTables(gmapStops);
          gmapGray.setAttribute("in", head);
          gmapR.setAttribute("tableValues", rt);
          gmapG.setAttribute("tableValues", gt);
          gmapB.setAttribute("tableValues", bt);
          gmapMix.setAttribute("in2", head);
          gmapMix.setAttribute("k2", fxGmapMix.toFixed(4));
          gmapMix.setAttribute("k3", (1 - fxGmapMix).toFixed(4));
          nodes.push(gmapGray, gmapMap, gmapMix);
          head = "with_gmap";
        }

        if (fxPosterize >= 2) {
          const table = buildDiscreteTable(fxPosterize);
          postTransfer.setAttribute("in", head);
          postR.setAttribute("tableValues", table);
          postG.setAttribute("tableValues", table);
          postB.setAttribute("tableValues", table);
          nodes.push(postTransfer);
          head = "with_posterize";
        }

        if (Math.abs(fxFisheye) > 0.001) {
          const mapUrl = fisheyeMapUrl();
          if (mapUrl) {
            fishImg.setAttribute("href", mapUrl);
            fishImg.setAttribute("x", "0");
            fishImg.setAttribute("y", "0");
            fishImg.setAttribute("width", String(overlayW));
            fishImg.setAttribute("height", String(overlayH));
            fishDisp.setAttribute("in", head);
            const scalePx = Math.round(Math.min(overlayW, overlayH) * 0.42 * fxFisheye);
            fishDisp.setAttribute("scale", String(scalePx));
            nodes.push(fishImg, fishDisp);
            head = "with_fisheye";
          }
        }

        filter.replaceChildren(...nodes);
        filters.push("url(#" + id + ")");
      }

      if (fxInvert > 0.001) filters.push("invert(" + fxInvert.toFixed(4) + ")");
      if (Math.abs(fxHue) > 0.01) filters.push("hue-rotate(" + fxHue.toFixed(2) + "deg)");
      if (blur) filters.push("blur(" + blur + "px)");
      const filterCss = filters.join(" ");
      if (opts?.backdrop) {
        parent.style.backdropFilter = filterCss;
        (parent.style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter = filterCss;
        parent.style.filter = "";
      } else {
        parent.style.filter = filterCss;
      }
      if (surface) surface.draw((opticsSource?.surface_opacity ?? 0) * opticsIntensity);
      if (grain) grain.draw(frame, (opticsSource?.grain ?? 0) * opticsIntensity * 0.52);
      if (vignette) vignette.style.opacity = String((opticsSource?.vignette ?? 0) * opticsIntensity * 0.82);
    },
    dispose() {
      container.remove();
      surface?.dispose();
      grain?.dispose();
      vignette?.remove();
    },
  };
}
