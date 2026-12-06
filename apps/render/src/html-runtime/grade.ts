import type { VideoColorGrade } from "@rookie/video-spec";
import { svg } from "./media";

let nextId = 0;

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

/** Grade presets arrive expanded to their numeric controls. A zero channel is an intentional override. */
export function gradeLayer(parent: HTMLElement, grade?: VideoColorGrade, opts?: { backdrop?: boolean }) {
  const id = "grade" + nextId++;
  const container = svg("svg"), defs = svg("defs"), filter = svg("filter");
  Object.assign(container.style, { position: "absolute", width: "0", height: "0", pointerEvents: "none" });
  filter.id = id;
  filter.setAttribute("color-interpolation-filters", "sRGB");
  filter.setAttribute("x", "-10%");
  filter.setAttribute("y", "-10%");
  filter.setAttribute("width", "120%");
  filter.setAttribute("height", "120%");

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

  // Film Halation: extract high-luma pixels tinted warm red-orange, blur, screen-blend back
  const halationMask = svg("feColorMatrix");
  halationMask.setAttribute("type", "matrix");
  halationMask.setAttribute("in", "image");
  halationMask.setAttribute("result", "hal_hi");
  const halationBlur = svg("feGaussianBlur");
  halationBlur.setAttribute("in", "hal_hi");
  halationBlur.setAttribute("result", "hal_blur");
  const halationBlend = svg("feBlend");
  halationBlend.setAttribute("in", "image");
  halationBlend.setAttribute("in2", "hal_blur");
  halationBlend.setAttribute("mode", "screen");
  halationBlend.setAttribute("result", "with_hal");

  // RGB Chromatic Aberration: isolate R (+dx) and B (-dx), keep G centered, recombine cleanly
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

  // Soft optical bloom
  const glow = svg("feGaussianBlur");
  glow.setAttribute("result", "glow");
  const blend = svg("feBlend");
  blend.setAttribute("in2", "glow");
  blend.setAttribute("mode", "screen");

  defs.append(filter);
  container.append(defs);
  document.body.append(container);

  const vignette = grade?.vignette ? document.createElement("div") : undefined;
  if (vignette) {
    Object.assign(vignette.style, {
      position: "absolute", inset: "0", zIndex: "2147483647", pointerEvents: "none",
      background: "radial-gradient(ellipse at center,transparent 44%,#000 100%)",
    });
    parent.append(vignette);
  }
  const grain = grade?.grain ? svg("svg") : undefined;
  const noise = svg("feTurbulence");
  if (grain) {
    const grainFilter = svg("filter"), grey = svg("feColorMatrix"), rect = svg("rect");
    grainFilter.id = id + "noise";
    noise.setAttribute("type", "fractalNoise");
    noise.setAttribute("baseFrequency", "0.82");
    noise.setAttribute("numOctaves", "2");
    noise.setAttribute("stitchTiles", "stitch");
    grey.setAttribute("type", "saturate");
    grey.setAttribute("values", "0");
    grainFilter.append(noise, grey);
    defs.append(grainFilter);
    rect.setAttribute("width", "100%");
    rect.setAttribute("height", "100%");
    rect.setAttribute("filter", "url(#" + grainFilter.id + ")");
    grain.append(rect);
    Object.assign(grain.style, {
      position: "absolute", inset: "0", zIndex: "2147483647", width: "100%", height: "100%",
      pointerEvents: "none", mixBlendMode: "overlay",
    });
    parent.append(grain);
  }

  return {
    filterId: id,
    draw(frame: number, intensity = grade?.intensity ?? 0, saturation = grade?.saturation ?? 0, blur = 0, directional = 0, bloom = 0) {
      const temperature = (grade?.temperature ?? 0) * intensity;
      const tint = (grade?.tint ?? 0) * intensity;
      const sCurve = (grade?.s_curve ?? 0) * intensity;
      const halation = (grade?.halation ?? 0) * intensity;
      const ca = (grade?.chromatic_aberration ?? 0) * intensity;
      const hasSplit = Boolean(grade?.shadows_tint || grade?.highlights_tint) && intensity > 0;
      const needsSvg = Boolean(temperature || tint || directional || bloom || sCurve || hasSplit || halation || ca);

      const filters: string[] = [];
      if (grade || saturation) {
        filters.push(
          "brightness(" + (1 + (grade?.exposure ?? 0) * intensity * 0.65).toFixed(4) + ")",
          "contrast(" + (1 + (grade?.contrast ?? 0) * intensity * 0.75).toFixed(4) + ")",
          "saturate(" + Math.max(0, 1 + saturation * intensity).toFixed(4) + ")",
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
          const sm = grade?.shadows_tint ? intensity : 0;
          const hm = grade?.highlights_tint ? intensity : 0;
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

        if (halation > 0.001) {
          const gain = (halation * 0.65).toFixed(4);
          // Warm red-orange film halation extracted from top highlights (>0.65 luma)
          halationMask.setAttribute("in", head);
          halationMask.setAttribute(
            "values",
            `${(1.25 * Number(gain)).toFixed(4)} 0 0 0 ${(-0.78 * Number(gain)).toFixed(4)} ` +
            `${(0.38 * Number(gain)).toFixed(4)} ${(0.2 * Number(gain)).toFixed(4)} 0 0 ${(-0.42 * Number(gain)).toFixed(4)} ` +
            `0 0 ${(0.08 * Number(gain)).toFixed(4)} 0 ${(-0.08 * Number(gain)).toFixed(4)} ` +
            `0 0 0 1 0`,
          );
          halationBlur.setAttribute("stdDeviation", (7 + 12 * halation).toFixed(2));
          halationBlend.setAttribute("in", head);
          nodes.push(halationMask, halationBlur, halationBlend);
          head = "with_hal";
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

        if (bloom > 0.001) {
          glow.setAttribute("in", head);
          glow.setAttribute("stdDeviation", String(6 + 10 * bloom));
          blend.setAttribute("in", head);
          nodes.push(glow, blend);
        }

        filter.replaceChildren(...nodes);
        filters.push("url(#" + id + ")");
      }

      if (blur) filters.push("blur(" + blur + "px)");
      const filterCss = filters.join(" ");
      if (opts?.backdrop) {
        parent.style.backdropFilter = filterCss;
        (parent.style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter = filterCss;
        parent.style.filter = "";
      } else {
        parent.style.filter = filterCss;
      }
      if (vignette) vignette.style.opacity = String(grade!.vignette * intensity * 0.82);
      if (grain) {
        noise.setAttribute("seed", String((frame * 17 + 13) % 97 + 1));
        grain.style.opacity = String(grade!.grain * intensity * 0.42);
      }
    },
    dispose() {
      container.remove();
      grain?.remove();
      vignette?.remove();
    },
  };
}
