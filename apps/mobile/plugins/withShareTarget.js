const { withAndroidManifest } = require("@expo/config-plugins")

/**
 * Adds an Android ACTION_SEND (text/plain) intent-filter onto .MainActivity so users can tap
 * "Share -> Rookie Mobile" from YouTube, Instagram, TikTok, X, Reddit, Bilibili, or Xiaohongshu
 * to archive viral reference links directly into Rookie's cloud Library Docs.
 */
module.exports = function withShareTarget(config) {
  return withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0]
    if (!app || !Array.isArray(app.activity)) return mod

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
}
