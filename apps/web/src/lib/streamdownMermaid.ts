import { cjk } from "@streamdown/cjk"
import type { DiagramPlugin, MermaidConfig } from "@streamdown/mermaid"
import type { PluginConfig } from "streamdown"

let pluginPromise: Promise<DiagramPlugin> | null = null

function loadMermaidPlugin(): Promise<DiagramPlugin> {
  if (!pluginPromise) {
    pluginPromise = import("@streamdown/mermaid").then((mod) =>
      mod.createMermaidPlugin({
        config: {
          fontFamily: "inherit",
          securityLevel: "strict",
          suppressErrorRendering: true,
        },
      }),
    )
  }
  return pluginPromise
}

function themeConfig(config?: MermaidConfig): MermaidConfig {
  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
  return {
    theme: isDark ? "dark" : "default",
    fontFamily: "inherit",
    ...config,
  }
}

/** Lazy-loaded wrapper around @streamdown/mermaid so mermaid is only fetched
 * when a markdown document actually renders a ```mermaid block. */
export const lazyMermaidPlugin: DiagramPlugin = {
  name: "mermaid",
  type: "diagram",
  language: "mermaid",
  getMermaid(config?: MermaidConfig) {
    let currentConfig = themeConfig(config)
    return {
      initialize(next: MermaidConfig) {
        currentConfig = themeConfig(next)
      },
      async render(id: string, source: string) {
        const plugin = await loadMermaidPlugin()
        return plugin.getMermaid(currentConfig).render(id, source)
      },
    }
  },
}

export const streamdownPlugins: PluginConfig = {
  cjk,
  mermaid: lazyMermaidPlugin,
}
