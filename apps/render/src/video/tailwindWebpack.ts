import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { WebpackOverrideFn } from "@remotion/bundler";

const require = createRequire(import.meta.url);
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
export const RENDER_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const VIDEO_REMOTION_SRC = path.join(REPO_ROOT, "packages/video-remotion/src");
export const MOTION_KIT_ENTRY = path.join(VIDEO_REMOTION_SRC, "kit/index.ts");
export const TAILWIND_CSS_ENTRY = require.resolve("tailwindcss/index.css");

const POSTCSS_LOADER = require.resolve("postcss-loader");
const tailwindPostcss = require("@tailwindcss/postcss");

function isCssRule(rule: unknown): rule is { test?: RegExp; use?: unknown } {
  return Boolean(
    rule &&
      typeof rule === "object" &&
      "test" in rule &&
      (rule as { test?: unknown }).test instanceof RegExp &&
      (rule as { test: RegExp }).test.test("app.css"),
  );
}

/**
 * Shared offline Tailwind v4 + @repurposer/motion-kit webpack override used by
 * both regular renderVideo() and the isolated component sandbox worker.
 *
 * Passing `base` explicitly avoids `@tailwindcss/postcss` calling `process.cwd()`,
 * which is blocked under macOS Seatbelt when the parent dirs of `work` are unreadable.
 */
export function createMotionKitWebpack(baseDir: string): WebpackOverrideFn {
  return (config) => {
    const existingRules = config.module?.rules ?? [];
    const updatedRules = existingRules.map((rule) => {
      if (!isCssRule(rule)) return rule;
      const prevUse = Array.isArray(rule.use) ? rule.use : rule.use ? [rule.use] : [];
      const filtered = prevUse.filter((item) => {
        const loader = typeof item === "string" ? item : (item as { loader?: string })?.loader ?? "";
        return !loader.includes("postcss-loader");
      });
      return {
        ...(rule as Record<string, unknown>),
        use: [
          ...filtered,
          {
            loader: POSTCSS_LOADER,
            options: {
              postcssOptions: {
                plugins: [tailwindPostcss({ base: baseDir })],
              },
            },
          },
        ],
      };
    });

    const existingModules = config.resolve?.modules ?? ["node_modules"];
    const modules = [...new Set([path.join(RENDER_ROOT, "node_modules"), ...existingModules])];
    const prevAlias = config.resolve?.alias;
    const alias = Array.isArray(prevAlias)
      ? [...prevAlias, { name: "@repurposer/motion-kit", alias: MOTION_KIT_ENTRY }]
      : { ...(prevAlias ?? {}), "@repurposer/motion-kit": MOTION_KIT_ENTRY };

    return {
      ...config,
      resolve: {
        ...config.resolve,
        alias,
        modules,
      },
      module: {
        ...config.module,
        rules: updatedRules,
      },
    };
  };
}
