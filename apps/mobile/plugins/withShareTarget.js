const fs = require("fs")
const path = require("path")
const { withAndroidManifest, withDangerousMod } = require("@expo/config-plugins")

/**
 * 1) Adds an Android ACTION_SEND (text/plain) intent-filter onto .MainActivity so users can tap
 *    "Share -> Rookie Mobile" from YouTube, Instagram, TikTok, X, Reddit, Bilibili, or Xiaohongshu
 *    to archive viral reference links directly into Rookie's cloud Library Docs.
 * 2) Injects a dedicated Android network_security_config XML on the host <application> instead of
 *    setting usesCleartextTraffic in a library manifest (preventing Gradle Manifest Merger conflicts
 *    and keeping production builds HTTPS-strict while allowing local/LAN HTTP in preview/dev builds).
 */
module.exports = function withShareTarget(config) {
  const allowLanCleartext =
    process.env.EAS_BUILD_PROFILE !== "production" ||
    process.env.EXPO_PUBLIC_ALLOW_LAN_HTTP === "1"

  config = withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0]
    if (!app) return mod

    app.$ = app.$ || {}
    app.$["android:networkSecurityConfig"] = "@xml/rookie_network_security_config"

    if (!Array.isArray(app.activity)) return mod
    const mainActivity =
      app.activity.find((a) => a.$?.["android:name"] === ".MainActivity") || app.activity[0]
    if (!mainActivity) return mod

    mainActivity["intent-filter"] = mainActivity["intent-filter"] || []
    const alreadyExists = mainActivity["intent-filter"].some((f) =>
      f.action?.some((act) => act.$?.["android:name"] === "android.intent.action.SEND"),
    )
    if (!alreadyExists) {
      mainActivity["intent-filter"].push({
        action: [{ $: { "android:name": "android.intent.action.SEND" } }],
        category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }],
        data: [{ $: { "android:mimeType": "text/plain" } }],
      })
    }
    return mod
  })

  return withDangerousMod(config, [
    "android",
    async (mod) => {
      const xmlDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "xml",
      )
      fs.mkdirSync(xmlDir, { recursive: true })
      const xmlContent = allowLanCleartext
        ? `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true" />
</network-security-config>
`
        : `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`
      fs.writeFileSync(path.join(xmlDir, "rookie_network_security_config.xml"), xmlContent, "utf8")
      return mod
    },
  ])
}
