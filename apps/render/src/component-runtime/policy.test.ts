import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { COMPONENT_DEPENDENCIES, type RemotionProject } from "./contract";
import {
  assertRemotionProject,
  scopedImports,
} from "./policy";

function project(visual: string): RemotionProject {
  const entry = `import React from "react";
import { Composition, registerRoot } from "remotion";
import Visual from "./Visual";
const Root = () => <Composition id="GeneratedVisual" component={Visual} fps={30} width={640} height={360} durationInFrames={60} />;
registerRoot(Root);
`;
  const files = [
    { path: "src/index.tsx", content: entry },
    { path: "src/Visual.tsx", content: visual },
  ].map((file) => ({ ...file, digest: createHash("sha256").update(file.content, "utf8").digest("hex") }));
  return {
    schema_version: 1, dependencies: COMPONENT_DEPENDENCIES, resources: [],
    entry: "src/index.tsx",
    composition_id: "GeneratedVisual",
    files,
    props: {},
    props_schema: { type: "object", additionalProperties: false, properties: {}, required: [] },
  };
}

test("inline SVG local fragment references are allowed", () => {
  const source = project(`export default function Visual() {
    return <AbsoluteFill><svg width={640} height={360}>
      <defs>
        <filter id="soft"><feGaussianBlur stdDeviation={4} /></filter>
        <mask id="hole"><rect width={640} height={360} fill="white" /></mask>
      </defs>
      <rect width={640} height={360} filter="url(#soft)" mask="url(#hole)" fill="white" />
    </svg></AbsoluteFill>;
  }`);
  assert.doesNotThrow(() => assertRemotionProject(source, []));
});

test("declared JSON layout modules remain data and keep their original bytes", () => {
  const source = project(`import layout from "./layout.json";
    export default function Visual() { return <div>{layout.title}</div>; }`);
  const layout = (content: string) => ({
    path: "src/layout.json",
    content,
    digest: createHash("sha256").update(content, "utf8").digest("hex"),
  });
  assert.throws(() => assertRemotionProject(source, []), /does not resolve/);
  const file = layout('{"title":"Value","camera":{"x":320}}\n');
  source.files.push(file);
  assert.doesNotThrow(() => assertRemotionProject(source, []));
  assert.equal(scopedImports(file, "./shim"), file.content);
  source.files[2] = layout('{"title":}');
  assert.throws(() => assertRemotionProject(source, []), /valid JSON/);
  source.files[2] = layout('{"texture":"https://example.test/image.png"}');
  assert.throws(() => assertRemotionProject(source, []), /external URLs/);
});

test("external and data resources remain forbidden beside local fragments", () => {
  for (const value of [
    "data:image/svg+xml;base64,AAAA",
    "https://example.test/image.png",
    "url(//example.test/image.png)",
    "url(#safe) url(https://example.test/image.png)",
  ]) {
    const source = project(`export default function Visual() {
      const forbidden = ${JSON.stringify(value)};
      return <AbsoluteFill>{forbidden}</AbsoluteFill>;
    }`);
    assert.throws(() => assertRemotionProject(source, []), /external URLs, CSS and data resources/);
  }
  for (const expr of [
    "`https://${host}/leak.png`",
    "`data:image/svg+xml,${payload}`",
    "`url(${dynamicUrl})`",
  ]) {
    const source = project(`export default function Visual({ host, payload, dynamicUrl }: any) {
      const forbidden = ${expr};
      return <AbsoluteFill>{forbidden}</AbsoluteFill>;
    }`);
    assert.throws(() => assertRemotionProject(source, []), /external URLs, CSS and data resources/);
  }
  const dynamicLocalFragment = project(`export default function Visual({ id }: { id: string }) {
    return <AbsoluteFill><svg width={640} height={360}><rect fill={\`url(#grad-\${id})\`} /></svg></AbsoluteFill>;
  }`);
  assert.doesNotThrow(() => assertRemotionProject(dynamicLocalFragment, []));
});

test("staticFile accepts fixed resources through ordinary expressions", () => {
  const resourcePath = "source-snapshots/page.png";
  const visuals = [
    `const PAGE_IMG = ${JSON.stringify(resourcePath)};
     export default function Visual() {
       return <AbsoluteFill><Img src={staticFile(PAGE_IMG)} /></AbsoluteFill>;
     }`,
    `const PAGE_IMG = "ignored-by-the-runtime-binding.png";
     export default function Visual(PAGE_IMG: string) {
       return <AbsoluteFill><Img src={staticFile(PAGE_IMG)} /></AbsoluteFill>;
     }`,
    `export default function Visual({ page }: { page: string }) {
       return <AbsoluteFill><Img src={staticFile(page)} /></AbsoluteFill>;
     }`,
    `export default function Visual({ pages }: { pages: string[] }) {
       return <AbsoluteFill><Img src={staticFile(pages[0])} /></AbsoluteFill>;
     }`,
  ];
  for (const visual of visuals) {
    assert.doesNotThrow(() => assertRemotionProject(project(visual), [{ path: resourcePath }]));
  }
});

test("staticFile still rejects undeclared literals and malformed calls", () => {
  const visuals = [
    `export default function Visual() {
       return <AbsoluteFill><Img src={staticFile("source-snapshots/other.png")} /></AbsoluteFill>;
     }`,
    `export default function Visual() {
       return <AbsoluteFill><Img src={staticFile()} /></AbsoluteFill>;
     }`,
    `export default function Visual({ page }: { page: string }) {
       return <AbsoluteFill><Img src={staticFile(page, "source-snapshots/page.png")} /></AbsoluteFill>;
     }`,
  ];
  for (const visual of visuals) {
    assert.throws(() => assertRemotionProject(project(visual), [{ path: "source-snapshots/page.png" }]));
  }
});

test("staticFile cannot be aliased or detached from its guarded call", () => {
  const visuals = [
    `import { staticFile as load } from "remotion";
     export default function Visual() {
       return <AbsoluteFill>{load("source-snapshots/page.png")}</AbsoluteFill>;
     }`,
    `export default function Visual() {
       const load = staticFile;
       return <AbsoluteFill>{load("source-snapshots/page.png")}</AbsoluteFill>;
     }`,
  ];
  for (const visual of visuals) {
    assert.throws(
      () => assertRemotionProject(project(visual), [{ path: "source-snapshots/page.png" }]),
      /guard cannot be bypassed/,
    );
  }
});

test("only remotion module specifiers are rewritten in the execution copy", () => {
  const file = project('export default () => null').files[0];
  assert.equal(scopedImports(file, "../shim"), file.content.replace('from "remotion"', 'from "../shim"'));
});

test("whitelisted L1/L2 modules pass while wall-clock libraries, namespace icons, and CSS animation classes are rejected", () => {
  const allowed = project(`import React from "react";
    import { Reveal, GlassCard, PathDraw, useThemeTokens, useClipConfig } from "@repurposer/motion-kit";
    import { HugeiconsIcon } from "@hugeicons/react";
    import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
    import { scaleLinear } from "d3-scale";
    import { line } from "d3-shape";
    import { interpolateNumber } from "d3-interpolate";
    import { evolvePath } from "@remotion/paths";
    import { makeCircle } from "@remotion/shapes";
    import { noise2D } from "@remotion/noise";
    export default function Visual() {
      const tokens = useThemeTokens();
      const { durationInFrames } = useClipConfig();
      const s = scaleLinear().domain([0, durationInFrames]).range([0, 100]);
      void line; void interpolateNumber; void evolvePath; void makeCircle; void noise2D;
      return <GlassCard className="flex items-center gap-2 rounded-xl bg-[var(--mk-surface)] p-2">
        <Reveal><HugeiconsIcon icon={ArrowRight01Icon} size={16} color={tokens.accent} /></Reveal>
        <svg width={100} height={20}><PathDraw d={\`M 0 10 L \${s(5)} 10\`} /></svg>
      </GlassCard>;
    }`);
  assert.doesNotThrow(() => assertRemotionProject(allowed, []));

  const namespaceIcons = project(`import * as Icons from "@hugeicons/core-free-icons";
    export default function Visual() { return <div>{String(Boolean(Icons))}</div>; }`);
  assert.throws(() => assertRemotionProject(namespaceIcons, []), /named icon imports/);

  for (const mod of ["framer-motion", "motion", "gsap", "d3-selection"]) {
    const denied = project(`import { x } from ${JSON.stringify(mod)};
      export default function Visual() { return <div>{String(x)}</div>; }`);
    assert.throws(() => assertRemotionProject(denied, []), /undeclared dependency/);
  }

  for (const code of [
    `export default function Visual() { return <div className="animate-spin" />; }`,
    `export default function Visual({ extra }: { extra: string }) { return <div className={\`flex \${extra} animate-pulse\`} />; }`,
  ]) {
    assert.throws(() => assertRemotionProject(project(code), []), /not frame-deterministic/);
  }
});
