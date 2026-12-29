/**
 * Offline Tailwind CSS v4 compiler for HTML ProgramObjects.
 *
 * Compiles only the utility classes referenced in the composition's HTML
 * program sources, injecting the project's global theme tokens (--color-bg,
 * --color-surface, --color-ink, --color-muted, --color-accent,
 * --color-accent-secondary, --color-tone-cool, --color-tone-warm,
 * --color-line, --font-display, --font-sans) so
 * changing global theme tokens restyles every HTML scene consistently without
 * rewriting code. Zero network requests; 100% deterministic offline & live.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { compile } from "tailwindcss";
import type { VideoSpec } from "@rookie/video-spec";

const req = createRequire(import.meta.url);
const twDir = path.dirname(req.resolve("tailwindcss/package.json"));
const THEME_CSS = fs.readFileSync(path.join(twDir, "theme.css"), "utf8");
const UTILITIES_CSS = fs.readFileSync(path.join(twDir, "utilities.css"), "utf8");

export type TailwindThemeTokens = {
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  accentSecondary: string;
  toneCool: string;
  toneWarm: string;
  fontDisplay: string;
  fontSans: string;
};

const DEFAULT_TOKENS: TailwindThemeTokens = {
  bg: "#0B0B0D",
  surface: "#16161A",
  ink: "#F5F5F7",
  muted: "#9A9AA4",
  line: "#2A2A32",
  accent: "#FF5A36",
  accentSecondary: "#38BDF8",
  toneCool: "#5D9BB2",
  toneWarm: "#E8B968",
  fontDisplay: "Inter, 'Noto Sans SC', sans-serif",
  fontSans: "Inter, 'Noto Sans SC', sans-serif",
};

function safeFontToken(name: string | undefined, fallback: string): string {
  if (!name) return fallback;
  const cleaned = name.replace(/["';{}<>\\]/g, "").trim();
  if (!cleaned) return fallback;
  return `'${cleaned}', 'Noto Sans SC', Inter, sans-serif`;
}

export function resolveThemeTokens(spec?: Pick<VideoSpec, "background" | "style" | "fonts">): TailwindThemeTokens {
  const st = spec?.style;
  const primaryFont = spec?.fonts?.[0]?.family;
  const secondaryFont = spec?.fonts?.[1]?.family ?? primaryFont;
  const bg = st?.canvas_bg ?? spec?.background ?? DEFAULT_TOKENS.bg;
  return {
    bg,
    surface: st?.surface_bg ?? DEFAULT_TOKENS.surface,
    ink: st?.ink ?? DEFAULT_TOKENS.ink,
    muted: st?.secondary_ink ?? DEFAULT_TOKENS.muted,
    line: st?.line_color ?? DEFAULT_TOKENS.line,
    accent: st?.accent ?? DEFAULT_TOKENS.accent,
    accentSecondary: st?.accent_secondary ?? DEFAULT_TOKENS.accentSecondary,
    toneCool: st?.tone_cool ?? DEFAULT_TOKENS.toneCool,
    toneWarm: st?.tone_warm ?? DEFAULT_TOKENS.toneWarm,
    fontDisplay: safeFontToken(primaryFont, DEFAULT_TOKENS.fontDisplay),
    fontSans: safeFontToken(secondaryFont, DEFAULT_TOKENS.fontSans),
  };
}

// Cache compiled Tailwind compilers by theme token signature (small bounded LRU).
const compilerCache = new Map<string, Promise<Awaited<ReturnType<typeof compile>>>>();
const cssOutputCache = new Map<string, string>();

async function getCompiler(tokens: TailwindThemeTokens) {
  const key = JSON.stringify(tokens);
  let cached = compilerCache.get(key);
  if (!cached) {
    const themeBlock = `
@theme {
  --color-bg: ${tokens.bg};
  --color-surface: ${tokens.surface};
  --color-ink: ${tokens.ink};
  --color-muted: ${tokens.muted};
  --color-line: ${tokens.line};
  --color-accent: ${tokens.accent};
  --color-accent-secondary: ${tokens.accentSecondary};
  --color-tone-cool: ${tokens.toneCool};
  --color-tone-warm: ${tokens.toneWarm};
  --font-display: ${tokens.fontDisplay};
  --font-sans: ${tokens.fontSans};
}
`;
    // Deliberately omit preflight.css so existing inline-CSS HTML/SVG programs
    // retain exact margins, headings, and borders with zero regression.
    const entryCss = `${THEME_CSS}\n${themeBlock}\n${UTILITIES_CSS}`;
    cached = compile(entryCss);
    if (compilerCache.size >= 16) compilerCache.delete(compilerCache.keys().next().value!);
    compilerCache.set(key, cached);
  }
  return cached;
}

/**
 * Extract Tailwind utility candidate tokens from arbitrary JS/HTML ProgramObject source.
 * Captures standard utilities (flex, gap-6, bg-surface/80, text-ink), responsive/state
 * variants, and bracketed arbitrary values (w-[420px], bg-[#12161C]/80, text-[56px]).
 */
export function extractTailwindCandidates(sources: readonly string[]): string[] {
  const seen = new Set<string>();
  const hasClassAttrRe = /\b(?:class|className)\s*=/;
  // Match whitespace/quote/delimiter-separated class-like tokens, allowing balanced [...] arbitrary values.
  const tokenRe = /[A-Za-z0-9_:@!\-./]+(?:\[[^\s"'`<>]+\](?:\/[A-Za-z0-9_.\-%\[\]]+)?)?/g;
  for (const src of sources) {
    if (!src || !hasClassAttrRe.test(src)) continue;
    for (const match of src.matchAll(tokenRe)) {
      const tok = match[0];
      if (tok.length >= 2 && tok.length <= 96 && !tok.includes("://")) {
        seen.add(tok);
      }
    }
  }
  return Array.from(seen).sort();
}

export async function compileTailwindForPrograms(
  sources: readonly string[],
  spec?: Pick<VideoSpec, "background" | "style" | "fonts">,
): Promise<string> {
  if (sources.length === 0) return "";
  const candidates = extractTailwindCandidates(sources);
  if (candidates.length === 0) return "";
  const tokens = resolveThemeTokens(spec);
  const cacheKey = JSON.stringify(tokens) + "\n" + candidates.join(" ");
  const hit = cssOutputCache.get(cacheKey);
  if (hit !== undefined) return hit;

  const compiler = await getCompiler(tokens);
  const built = compiler.build(candidates);
  // Keep only non-empty compiled output; strip comment header & guard </style.
  const safeCss = built.replace(/<\/style/gi, "<\\/style");
  if (cssOutputCache.size >= 64) cssOutputCache.delete(cssOutputCache.keys().next().value!);
  cssOutputCache.set(cacheKey, safeCss);
  return safeCss;
}
