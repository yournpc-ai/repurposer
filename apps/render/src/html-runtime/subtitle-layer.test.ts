import assert from "node:assert/strict";
import test from "node:test";
import type { SubtitleTrack, VideoSpec } from "@rookie/video-spec";
import {
  computeSubtitleBox,
  findActiveSubtitleCue,
  parseInlineHighlight,
  subtitleLayer,
} from "./subtitle-layer";

type MockNode = {
  tagName: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: Array<MockNode | string>;
  textContent: string;
  append(...nodes: Array<MockNode | string>): void;
  replaceChildren(...nodes: Array<MockNode | string>): void;
  removeAttribute(name: string): void;
  remove(): void;
};

function createMockElement(tagName: string): MockNode {
  const node: MockNode = {
    tagName: tagName.toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    textContent: "",
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    removeAttribute(name) {
      if (name === "data-cue-id") delete this.dataset.cueId;
    },
    remove() {
      this.children = [];
    },
  };
  return node;
}

function withMockDocument<T>(fn: () => T): T {
  const prev = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => createMockElement(tag),
  };
  try {
    return fn();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prev;
    }
  }
}

function makeSpec(subtitles: SubtitleTrack | null): VideoSpec {
  return {
    family: "video",
    format: 1,
    fps: { num: 60, den: 1 },
    width: 1080,
    height: 1920,
    background: "#1A120C",
    sample_rate: 48000,
    duration_frames: 600,
    fonts: [
      {
        font_id: "noto-sans-sc",
        font_set_digest: "f".repeat(64),
        family: "Noto Sans SC",
        weight: 400,
        format: "opentype",
        url: "assets/noto.otf",
        digest: "a".repeat(64),
      },
    ],
    tracks: [],
    subtitles,
    provenance: {
      composition_id: "comp",
      composition_version_id: "ver",
      content_digest: "d".repeat(64),
    },
  };
}

test("parseInlineHighlight extracts highlighted spans on EN and ZH lines cleanly", () => {
  assert.deepEqual(parseInlineHighlight("plan a **three-day trip** to Tokyo."), [
    { text: "plan a ", highlight: false },
    { text: "three-day trip", highlight: true },
    { text: " to Tokyo.", highlight: false },
  ]);
  assert.deepEqual(parseInlineHighlight("策划一趟**东京三日游**。"), [
    { text: "策划一趟", highlight: false },
    { text: "东京三日游", highlight: true },
    { text: "。", highlight: false },
  ]);
});

test("computeSubtitleBox places portrait bottom captions symmetrically inside feed safe zone", () => {
  const box = computeSubtitleBox(1080, 1920, "bottom", 0);
  assert.equal(box.x, 152);
  assert.equal(box.width, 776);
  assert.equal(box.x, 1080 - (box.x + box.width));
  assert.ok(box.y + box.height <= 1920 * 0.78);
  assert.ok(box.x + box.width <= 1080 * 0.86);
});

test("subtitleLayer uses fit-content frosted glass box for glass preset and hides cleanly on gaps", () => {
  withMockDocument(() => {
    const parent = createMockElement("div");
    const spec = makeSpec({
      style: {
        preset: "glass",
        font_size: 40,
        font: { font_id: "noto-sans-sc", digest: "f".repeat(64) },
        position: "bottom",
        y_offset_px: 0,
        color: "#F8FAFC",
        highlight_color: "#F6C15E",
        karaoke: false,
        weight: 600,
        line_height: 1.22,
        letter_spacing: 0,
        text_transform: "none",
        secondary_line_scale: 0.76,
        secondary_line_opacity: 0.88,
        background: "#0C1018",
        background_mode: "box",
        background_opacity: 0.7,
        background_padding: [26, 12],
        background_radius: 16,
        border: { color: "#334155", width: 1 },
        strokes: [],
        shadows: [],
      },
      cues: [
        {
          cue_id: "c1",
          start_s: 1.0,
          end_s: 2.5,
          text: "**Error.**\n**报错了。**",
        },
      ],
      render_mode: "builtin",
    });

    const layer = subtitleLayer(spec, parent as unknown as HTMLElement);
    assert.ok(layer);
    const root = layer.root as unknown as MockNode;
    const plate = root.children[0] as MockNode;

    // Before cue start: hidden (zero empty card)
    layer.draw(0);
    assert.equal(plate.style.display, "none");
    assert.equal(plate.children.length, 0);

    // Inside cue: fit-content frosted glass box + inline highlight without dimming ZH
    layer.draw(90); // 1.5s
    assert.equal(plate.style.width, "fit-content");
    assert.equal(plate.style.borderRadius, "16px");
    assert.ok(plate.style.backdropFilter.includes("blur(14px)"));
    assert.ok(plate.style.border.includes("0.18"), "frosted subtitle border must stay subtle (0.18 alpha) on dark scenes");
    assert.equal(plate.children.length, 2);
    const zhLine = plate.children[1] as MockNode;
    assert.equal(zhLine.style.marginTop, "6px");
    const zhSpan = zhLine.children[0] as MockNode;
    assert.equal(zhSpan.style.color, "#F6C15E");
    assert.equal(zhSpan.style.fontWeight, "700");
    assert.equal(zhSpan.dataset.subtitleHighlight, "1");

    // Exact end boundary: hidden immediately (strict [start_s, end_s) exclusivity)
    layer.draw(150); // 2.5s
    assert.equal(plate.style.display, "none");
    assert.equal(plate.children.length, 0);
  });
});

test("subtitleLayer returns null when render_mode is program", () => {
  withMockDocument(() => {
    const parent = createMockElement("div");
    const spec = makeSpec({
      style: {
        preset: "clean",
        font_size: 40,
        font: { font_id: "noto-sans-sc", digest: "f".repeat(64) },
        position: "bottom",
        y_offset_px: 0,
        color: "#FFFFFF",
        highlight_color: "#FACC15",
        karaoke: false,
        weight: 600,
        line_height: 1.22,
        letter_spacing: 0,
        text_transform: "none",
        secondary_line_scale: 0.76,
        secondary_line_opacity: 0.88,
        background: null,
        background_mode: "box",
        background_opacity: 1,
        background_padding: [0, 0],
        background_radius: 0,
        border: null,
        strokes: [],
        shadows: [],
      },
      cues: [{ cue_id: "c1", start_s: 0, end_s: 2, text: "Hi" }],
      render_mode: "program",
    });
    assert.equal(subtitleLayer(spec, parent as unknown as HTMLElement), null);
    assert.equal(findActiveSubtitleCue(spec.subtitles!.cues, 1.0)?.cue_id, "c1");
  });
});

test("subtitleLayer skips frosted backdrop when background_opacity is 0 and tokenizes CJK karaoke per character", () => {
  withMockDocument(() => {
    const parent = createMockElement("div");
    const spec = makeSpec({
      style: {
        preset: "glass",
        font_size: 40,
        font: { font_id: "noto-sans-sc", digest: "f".repeat(64) },
        position: "bottom",
        y_offset_px: 0,
        color: "#F8FAFC",
        highlight_color: "#F6C15E",
        karaoke: true,
        weight: 600,
        line_height: 1.22,
        letter_spacing: 0,
        text_transform: "none",
        secondary_line_scale: 0.76,
        secondary_line_opacity: 0.88,
        background: "#0C1018",
        background_mode: "box",
        background_opacity: 0,
        background_padding: [26, 12],
        background_radius: 16,
        border: null,
        strokes: [],
        shadows: [],
      },
      cues: [
        {
          cue_id: "cjk1",
          start_s: 0,
          end_s: 2,
          text: "你好世界",
          words: [
            { text: "你", start_s: 0.0, end_s: 0.5 },
            { text: "好", start_s: 0.5, end_s: 1.0 },
            { text: "世", start_s: 1.0, end_s: 1.5 },
            { text: "界", start_s: 1.5, end_s: 2.0 },
          ],
        },
      ],
      render_mode: "builtin",
    });

    const layer = subtitleLayer(spec, parent as unknown as HTMLElement);
    assert.ok(layer);
    const root = layer.root as unknown as MockNode;
    const plate = root.children[0] as MockNode;
    assert.equal(plate.style.backdropFilter, undefined);
    assert.equal(plate.style.boxShadow, undefined);

    layer.draw(15); // 0.25s -> only first CJK character "你" is highlighted
    const line1 = plate.children[0] as MockNode;
    assert.equal(line1.children.length, 4);
    const spans = line1.children as MockNode[];
    assert.equal(spans[0].textContent, "你");
    assert.equal(spans[0].style.color, "#F6C15E");
    assert.equal(spans[1].textContent, "好");
    assert.notEqual(spans[1].style.color, "#F6C15E");
  });
});

test("subtitleLayer guards swapped [v,h] padding, pill horizontal cap clearance, 1080p secondary floor, and row-merged shrink-wrap", () => {
  withMockDocument(() => {
    // 1. Single-line pill with CSS-swapped [14, 28] and cramped horizontal padding
    const parent1 = createMockElement("div");
    const pillSpec = makeSpec({
      style: {
        preset: "glass",
        font_size: 40,
        font: { font_id: "noto-sans-sc", digest: "f".repeat(64) },
        position: "bottom",
        y_offset_px: 0,
        color: "#FFFFFF",
        highlight_color: "#F6C15E",
        karaoke: false,
        weight: 600,
        line_height: 1.22,
        letter_spacing: 0,
        text_transform: "none",
        secondary_line_scale: 0.8,
        secondary_line_opacity: 0.88,
        background: "#1A1A1A",
        background_mode: "pill",
        background_opacity: 0.85,
        background_padding: [14, 28],
        background_radius: 999,
        border: null,
        strokes: [],
        shadows: [],
      },
      cues: [{ cue_id: "p1", start_s: 0, end_s: 2, text: "往往 **80%** 的视觉部分，都是留白" }],
      render_mode: "builtin",
    });
    const pillLayer = subtitleLayer(pillSpec, parent1 as unknown as HTMLElement);
    assert.ok(pillLayer);
    const pillPlate = (pillLayer.root as unknown as MockNode).children[0] as MockNode;
    pillLayer.draw(15);
    assert.equal(pillPlate.style.borderRadius, "999px");
    const [padTopStr, padRightStr] = pillPlate.style.padding.split(" ");
    const padY = parseFloat(padTopStr);
    const padX = parseFloat(padRightStr);
    assert.ok(padY <= 18, `expected vertical padding clamped, got ${padY}`);
    assert.ok(padX >= 34, `expected pill horizontal clearance >= 34px, got ${padX}`);

    // 2. Bilingual 1080p subtitle with small font_size (28) + swapped [10, 26] padding
    const parent2 = createMockElement("div");
    const biSpec = makeSpec({
      style: {
        preset: "glass",
        font_size: 28,
        font: { font_id: "noto-sans-sc", digest: "f".repeat(64) },
        position: "bottom",
        y_offset_px: 0,
        color: "#FFFFFF",
        highlight_color: "#F6C15E",
        karaoke: false,
        weight: 600,
        line_height: 1.22,
        letter_spacing: 0,
        text_transform: "none",
        secondary_line_scale: 0.8,
        secondary_line_opacity: 0.88,
        background: "#1A1A1A",
        background_mode: "box",
        background_opacity: 0.85,
        background_padding: [10, 26],
        background_radius: 12,
        border: null,
        strokes: [],
        shadows: [],
      },
      cues: [{ cue_id: "b1", start_s: 0, end_s: 2, text: "Buried at document ten.\n埋在第十份时骤降。" }],
      render_mode: "builtin",
    });
    const biLayer = subtitleLayer(biSpec, parent2 as unknown as HTMLElement);
    assert.ok(biLayer);
    const biPlate = (biLayer.root as unknown as MockNode).children[0] as MockNode;
    biLayer.draw(15);
    const [biPadYStr, biPadXStr] = biPlate.style.padding.split(" ");
    assert.equal(parseFloat(biPadYStr), 12);
    assert.equal(parseFloat(biPadXStr), 26);
    const zhLine = biPlate.children[1] as MockNode;
    assert.ok(parseFloat(zhLine.style.fontSize) >= 27, `expected 1080p secondary floor >= 27px, got ${zhLine.style.fontSize}`);

    // 3. Multi-span Range shrink-wrap merges spans on the same visual row without over-shrinking
    const doc = globalThis.document as unknown as Record<string, unknown>;
    let callIdx = 0;
    doc.createRange = () => ({
      selectNodeContents() {},
      getClientRects() {
        callIdx++;
        if (callIdx === 1) {
          // Line 1 wrapped into 2 rows; row 2 has 3 spans ("jump " + "6.4x" + " output") spanning x=100..540 (width 440)
          return [
            { top: 10, bottom: 40, left: 120, right: 520, width: 400, height: 30 },
            { top: 48, bottom: 78, left: 100, right: 200, width: 100, height: 30 },
            { top: 48, bottom: 78, left: 200, right: 270, width: 70, height: 30 },
            { top: 48, bottom: 78, left: 270, right: 540, width: 270, height: 30 },
          ];
        }
        return [{ top: 88, bottom: 112, left: 150, right: 470, width: 320, height: 24 }];
      },
    });
    const parent3 = createMockElement("div");
    const shrinkLayer = subtitleLayer(biSpec, parent3 as unknown as HTMLElement);
    assert.ok(shrinkLayer);
    const shrinkPlate = (shrinkLayer.root as unknown as MockNode).children[0] as MockNode & {
      getBoundingClientRect?: () => { width: number };
    };
    shrinkPlate.getBoundingClientRect = () => ({ width: 778 });
    shrinkLayer.draw(15);
    // Max merged row width = 440 + padX(26)*2 + 2 = 494px (NOT 270px single span, NOT 778px pinned box)
    assert.equal(shrinkPlate.style.width, "494px");
  });
});
