import assert from "node:assert/strict";
import test from "node:test";
import { deriveTextParts, type VideoClip, type VideoTextObject } from "@rookie/video-spec";
import { textLayer } from "./text-layer";

class FakeElement {
  tagName: string;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: (FakeElement | string)[] = [];
  textContent = "";
  offsetWidth = 0;
  offsetLeft = 0;
  offsetTop = 0;
  offsetParent: FakeElement | null = null;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: (FakeElement | string)[]) {
    this.children.push(...nodes);
  }

  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
}

class FakeSpanElement extends FakeElement {
  constructor() {
    super("span");
  }
}

function installFakeDom() {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevHtmlSpan = (globalThis as { HTMLSpanElement?: unknown }).HTMLSpanElement;
  (globalThis as { document: unknown }).document = {
    createElement(tag: string) {
      return tag.toLowerCase() === "span" ? new FakeSpanElement() : new FakeElement(tag);
    },
  };
  (globalThis as { HTMLSpanElement: unknown }).HTMLSpanElement = FakeSpanElement;
  return () => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document: unknown }).document = prevDoc;
    if (prevHtmlSpan === undefined) delete (globalThis as { HTMLSpanElement?: unknown }).HTMLSpanElement;
    else (globalThis as { HTMLSpanElement: unknown }).HTMLSpanElement = prevHtmlSpan;
  };
}

function findByPartId(node: FakeElement, partId: string): FakeElement[] {
  const found: FakeElement[] = [];
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.dataset.partId === partId) found.push(child);
    found.push(...findByPartId(child, partId));
  }
  return found;
}

function makeTextObject(overrides: Omit<Partial<VideoTextObject>, "style"> & { style?: Partial<VideoTextObject["style"]> } = {}): VideoTextObject {
  const text = overrides.text ?? "Hello world\n你好世界";
  const baseStyle: VideoTextObject["style"] = {
    font_size: 40,
    weight: 700,
    color: "#FFFFFF",
    background: "#0B1020",
    background_opacity: 0.72,
    background_padding: [22, 10],
    background_radius: 0,
    background_mode: "pill",
    border: null,
    align: "center",
    line_height: 1.35,
    letter_spacing: 0,
    text_transform: "none",
    secondary_line_scale: 0.8,
    secondary_line_opacity: 0.88,
    font: { font_id: "noto", digest: "0".repeat(64) },
  };
  return {
    kind: "text",
    object_id: "cap-1",
    text,
    parts: deriveTextParts(text, "line"),
    segmentation_version: "scalar-grapheme-v1",
    layout_version: "explicit-line-inline-v1",
    layout: { x: 0, y: 0, width: 1200, height: 180 },
    transform: { x: 0, y: 0, scale: 1, rotation: 0, origin: "center" },
    opacity: 1,
    ...overrides,
    style: { ...baseStyle, ...overrides.style },
  };
}

function makeClip(obj: VideoTextObject, animations: VideoClip["animations"] = []): VideoClip {
  return {
    clip_id: "clip-1",
    scene_id: "s1",
    start_frame: 0,
    end_frame: 90,
    source: null,
    animations,
    object: obj,
  };
}

function renderPlate(obj: VideoTextObject, animations: VideoClip["animations"] = []) {
  const layer = textLayer(obj, makeClip(obj, animations), { num: 30, den: 1 }, "Noto");
  layer.draw(0, 0, 0);
  const root = layer.element as unknown as FakeElement;
  const plate = root.children[0] as FakeElement;
  return { root, plate };
}

test("single-line pill keeps 999px capsule radius, original padding, and frosted glass", () => {
  const restore = installFakeDom();
  try {
    const obj = makeTextObject({
      text: "Single line caption",
      style: { background_mode: "pill", background_radius: 14, background_padding: [22, 10], background_opacity: 0.75 },
    });
    const { plate } = renderPlate(obj);
    assert.equal(plate.style.borderRadius, "999px");
    assert.equal(plate.style.padding, "10px 22px");
    assert.equal(plate.style.backdropFilter, "blur(12px) saturate(1.2)");
    assert.equal(plate.style.boxShadow, "0 8px 24px rgba(0, 0, 0, 0.14)");

    // Trailing newline after single line still counts as single-line
    const trailing = makeTextObject({
      text: "Single line caption\n",
      style: { background_mode: "pill", background_radius: 14, background_padding: [22, 10] },
    });
    const { plate: trailingPlate } = renderPlate(trailing);
    assert.equal(trailingPlate.style.borderRadius, "999px");
    assert.equal(trailingPlate.style.padding, "10px 22px");
  } finally {
    restore();
  }
});

test("multiline pill uses sane card radius, enforces minimum comfortable padding, and preserves frosted glass", () => {
  const restore = installFakeDom();
  try {
    const cases = [
      { background_radius: 12, expected: "12px" },
      { background_radius: 0, expected: "16px" },
      { background_radius: 100, expected: "16px" },
      { background_radius: 999, expected: "16px" },
      { background_radius: 32, expected: "24px" },
      { background_radius: 20, expected: "20px" },
    ];
    for (const { background_radius, expected } of cases) {
      const obj = makeTextObject({
        text: "What is it worth?\n到底值多少钱？",
        style: { background_mode: "pill", background_radius, background_padding: [22, 10], background_opacity: 0.72 },
      });
      const { plate } = renderPlate(obj);
      assert.equal(plate.style.borderRadius, expected, `radius for background_radius=${background_radius}`);
      assert.equal(plate.style.padding, "12px 24px");
      assert.equal(plate.style.backdropFilter, "blur(12px) saturate(1.2)");
      assert.equal(plate.style.boxShadow, "0 8px 24px rgba(0, 0, 0, 0.14)");
    }

    // Larger explicit padding is preserved on multiline
    const generous = makeTextObject({
      text: "Line one\r\nLine two",
      style: { background_mode: "pill", background_radius: 18, background_padding: [32, 18] },
    });
    const { plate: generousPlate } = renderPlate(generous);
    assert.equal(generousPlate.style.borderRadius, "18px");
    assert.equal(generousPlate.style.padding, "18px 32px");

    // Non-pill box keeps exact configured radius even when multiline
    const box = makeTextObject({
      text: "Line one\nLine two",
      style: { background_mode: "box", background_radius: 30, background_padding: [22, 10] },
    });
    const { plate: boxPlate } = renderPlate(box);
    assert.equal(boxPlate.style.borderRadius, "30px");
    assert.equal(boxPlate.style.padding, "12px 24px");

    // Non-compact multiline (no background and no border) keeps original padding
    const plain = makeTextObject({
      text: "Line one\nLine two",
      style: { background: null, border: null, background_padding: [22, 10] },
    });
    const { plate: plainPlate } = renderPlate(plain);
    assert.equal(plainPlate.style.padding, "10px 22px");
  } finally {
    restore();
  }
});

test("secondary line avoids double-dimming when spans set explicit color, dims otherwise", () => {
  const restore = installFakeDom();
  try {
    const text = "What is it worth?\n到底值多少钱？";
    const lines = deriveTextParts(text, "line").filter(p => !/^[\r\n]+$/.test(p.text));
    assert.equal(lines.length, 2);

    // 1. Explicit color on secondary line => opacity stays 1 (no double-dimming)
    const explicitObj = makeTextObject({
      text,
      parts: lines,
      spans: [{ text: "What is it worth?\n", color: "#FFFFFF" }, { text: "到底值多少钱？", color: "#EAD9BF" }],
      style: { secondary_line_opacity: 0.88 },
    });
    const { plate: explicitPlate } = renderPlate(explicitObj);
    assert.equal(findByPartId(explicitPlate, lines[0].part_id)[0].style.opacity, "1");
    assert.equal(findByPartId(explicitPlate, lines[1].part_id)[0].style.opacity, "1");

    // 2. No spans => secondary line dims by secondary_line_opacity (0.88)
    const unstyledObj = makeTextObject({
      text,
      parts: lines,
      spans: undefined,
      style: { secondary_line_opacity: 0.88 },
    });
    const { plate: unstyledPlate } = renderPlate(unstyledObj);
    assert.equal(findByPartId(unstyledPlate, lines[0].part_id)[0].style.opacity, "1");
    assert.equal(findByPartId(unstyledPlate, lines[1].part_id)[0].style.opacity, "0.88");

    // 3. Spans with explicit color only on line 1 => line 2 still dims by 0.88
    const line1OnlyObj = makeTextObject({
      text,
      parts: lines,
      spans: [{ text: "What is it worth?\n", color: "#FFFFFF" }, { text: "到底值多少钱？" }],
      style: { secondary_line_opacity: 0.88 },
    });
    const { plate: line1OnlyPlate } = renderPlate(line1OnlyObj);
    assert.equal(findByPartId(line1OnlyPlate, lines[1].part_id)[0].style.opacity, "0.88");

    // 4. Blank/whitespace color on line 2 does not count as explicit color
    const blankColorObj = makeTextObject({
      text,
      parts: lines,
      spans: [{ text: "What is it worth?\n" }, { text: "到底值多少钱？", color: "   " }],
      style: { secondary_line_opacity: 0.88 },
    });
    const { plate: blankColorPlate } = renderPlate(blankColorObj);
    assert.equal(findByPartId(blankColorPlate, lines[1].part_id)[0].style.opacity, "0.88");

    // 5. Single span run with explicit color crossing both lines => line 2 not double-dimmed
    const crossLineObj = makeTextObject({
      text,
      parts: lines,
      spans: [{ text, color: "#EAD9BF" }],
      style: { secondary_line_opacity: 0.88 },
    });
    const { plate: crossLinePlate } = renderPlate(crossLineObj);
    assert.equal(findByPartId(crossLinePlate, lines[1].part_id)[0].style.opacity, "1");

    // 6. Keyframed opacity multiplies without double-dimming when color is explicit
    const anim: VideoClip["animations"] = [{
      animation_id: "fade-l2",
      target_object_id: "cap-1",
      target_text_part_id: lines[1].part_id,
      property: "opacity",
      keyframes: [{ at: 0, value: 0.5, easing: { kind: "hold" } }],
    }];
    assert.equal(findByPartId(renderPlate(explicitObj, anim).plate, lines[1].part_id)[0].style.opacity, "0.5");
    assert.equal(findByPartId(renderPlate(unstyledObj, anim).plate, lines[1].part_id)[0].style.opacity, String(0.5 * 0.88));
  } finally {
    restore();
  }
});

test("secondary line receives scaled vertical marginTop separation", () => {
  const restore = installFakeDom();
  try {
    const text = "Primary line\nSecondary line";
    const lines = deriveTextParts(text, "line").filter(p => !/^[\r\n]+$/.test(p.text));

    const { plate: p40 } = renderPlate(makeTextObject({ text, parts: lines, style: { font_size: 40, secondary_line_opacity: 0.88 } }));
    assert.equal(findByPartId(p40, lines[0].part_id)[0].style.marginTop, undefined);
    assert.equal(findByPartId(p40, lines[1].part_id)[0].style.marginTop, "6px");

    const { plate: p20 } = renderPlate(makeTextObject({ text, parts: lines, style: { font_size: 20, secondary_line_opacity: 0.88 } }));
    assert.equal(findByPartId(p20, lines[1].part_id)[0].style.marginTop, "4px");

    const { plate: p60 } = renderPlate(makeTextObject({ text, parts: lines, style: { font_size: 60, secondary_line_opacity: 0.88 } }));
    assert.equal(findByPartId(p60, lines[1].part_id)[0].style.marginTop, "8px");
  } finally {
    restore();
  }
});
