import React, { useCallback, useEffect, useMemo, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"
import * as Clipboard from "expo-clipboard"
import { File, Paths } from "expo-file-system"
import * as Haptics from "expo-haptics"
import * as Linking from "expo-linking"
import * as MediaLibrary from "expo-media-library"
import * as Sharing from "expo-sharing"

import { AuiBadge, AuiButton, AuiCallout, AuiField } from "../components/AuiPrimitives"
import {
  hasNativeDirectShare,
  shareVideoDirectlyToPackage,
} from "../../modules/rookie-direct-share"
import type { MobileExportItem, RookieApiClient } from "../lib/api"
import {
  buildSplitPlatformClipboard,
  checkCopyGuardrails,
  getPlatformSpec,
  MOBILE_PLATFORMS,
  type MobileAccountPreset,
  type MobilePlatformId,
} from "../lib/opsHelpers"
import { aui } from "../lib/theme"

interface PublishScreenProps {
  api: RookieApiClient
  activeAccount: MobileAccountPreset
}

export function PublishScreen({ api, activeAccount }: PublishScreenProps) {
  const [items, setItems] = useState<MobileExportItem[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const [selected, setSelected] = useState<MobileExportItem | null>(null)
  const [platform, setPlatform] = useState<MobilePlatformId>("instagram")
  const [splitCopy, setSplitCopy] = useState(false)
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [tagsText, setTagsText] = useState("")
  const [busyAction, setBusyAction] = useState<null | "primary" | "open">(null)
  const [localVideoUri, setLocalVideoUri] = useState<string | null>(null)
  const [savedToGallery, setSavedToGallery] = useState(false)
  const [exportingVariants, setExportingVariants] = useState(false)

  const loadExports = useCallback(async () => {
    try {
      const list = await api.listExports(30)
      setItems(list)
    } catch (err) {
      Alert.alert("拉取成片失败", err instanceof Error ? err.message : "请检查网络")
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [api])

  useEffect(() => {
    void loadExports()
  }, [loadExports])

  const openPublishSheet = (item: MobileExportItem) => {
    void Haptics.selectionAsync()
    setSelected(item)
    setTitle(item.title || "")
    setBody(item.project_title ? `${item.project_title} · ${activeAccount.niche}` : "")
    setTagsText(activeAccount.defaultTags.join(", "))
    setLocalVideoUri(null)
    setSavedToGallery(false)
    setBusyAction(null)
  }

  const parsedTags = useMemo(
    () =>
      tagsText
        .split(/[,，\s]+/)
        .map((t) => t.replace(/^#+/, "").trim())
        .filter(Boolean),
    [tagsText],
  )

  const guardrails = useMemo(
    () =>
      checkCopyGuardrails({
        platform,
        title,
        body,
        bannedWords: activeAccount.bannedWords,
      }),
    [activeAccount.bannedWords, body, platform, title],
  )

  const clipboardPayload = useMemo(
    () =>
      buildSplitPlatformClipboard({
        platform,
        title,
        body,
        tags: parsedTags,
        ctaSuffix: activeAccount.ctaSuffix,
      }),
    [activeAccount.ctaSuffix, body, parsedTags, platform, title],
  )

  const spec = getPlatformSpec(platform)
  const hasBannedHit = guardrails.some((g) => g.kind === "banned_word")
  const directNativeReady = hasNativeDirectShare()

  const writeCaptionToClipboard = async () => {
    if (splitCopy && clipboardPayload.titleText && clipboardPayload.bodyText) {
      // Copy body+tags FIRST, wait 420ms so Android/Samsung Clipboard History records two distinct entries,
      // then copy title LAST so direct paste immediately inserts Title and History #2 inserts Body+Tags.
      await Clipboard.setStringAsync(clipboardPayload.bodyText)
      await new Promise((r) => setTimeout(r, 420))
      await Clipboard.setStringAsync(clipboardPayload.titleText)
      return
    }
    await Clipboard.setStringAsync(clipboardPayload.combinedText)
  }

  const ensureLocalAndGallery = async (): Promise<string | null> => {
    if (!selected) return null
    let uri = localVideoUri
    if (!uri) {
      const signedUrl = await api.getExportDownloadUrl(selected.id)
      const dest = new File(Paths.cache, `rookie-${selected.id}.mp4`)
      const downloaded = await File.downloadFileAsync(signedUrl, dest, { idempotent: true })
      if (!downloaded?.uri) throw new Error("下载未返回本地文件路径")
      uri = downloaded.uri
      setLocalVideoUri(uri)
    }
    if (!savedToGallery) {
      try {
        const perm = await MediaLibrary.requestPermissionsAsync(true)
        if (perm.granted) {
          await MediaLibrary.Asset.create(uri)
          setSavedToGallery(true)
        }
      } catch {
        // Keep flowing even if gallery write is declined
      }
    }
    await writeCaptionToClipboard()
    return uri
  }

  const launchTargetApp = async () => {
    try {
      const canOpen = await Linking.canOpenURL(spec.appSchemeUrl)
      await Linking.openURL(canOpen ? spec.appSchemeUrl : spec.fallbackWebUrl)
    } catch {
      await Linking.openURL(spec.fallbackWebUrl)
    }
  }

  // Unified 1-click primary flow: download -> save gallery -> copy caption -> native share (or direct app switch for WeChat Channels)
  const handlePrimaryPublish = async () => {
    if (hasBannedHit) {
      Alert.alert("命中禁词护栏", guardrails.map((g) => g.detail).join("\n"))
      return
    }
    setBusyAction("primary")
    try {
      const uri = await ensureLocalAndGallery()
      if (!uri) return
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)

      if (platform === "channels") {
        await launchTargetApp()
        return
      }

      // In standalone Android APK: launch target app's upload screen directly via setPackage (zero chooser sheet!)
      if (directNativeReady) {
        const direct = await shareVideoDirectlyToPackage({
          fileUri: uri,
          packageName: spec.androidPackage,
          title: clipboardPayload.titleText,
          text: splitCopy ? clipboardPayload.bodyText : clipboardPayload.combinedText,
        })
        if (direct.launched) {
          return
        }
      }

      // Expo Go or hidden Secure-Folder fallback: open Android share sheet
      const available = await Sharing.isAvailableAsync()
      if (available) {
        await Sharing.shareAsync(uri, {
          mimeType: "video/mp4",
          dialogTitle: `发往 ${spec.label}（已存相册并复制文案）`,
        })
      } else {
        await launchTargetApp()
      }
    } catch (err) {
      Alert.alert("发帖准备失败", err instanceof Error ? err.message : "请重试")
    } finally {
      setBusyAction(null)
    }
  }

  // Secondary direct flow for dual-apps / Samsung Secure Folder: save gallery + copy caption + auto switch to target app
  const handleSaveAndOpenApp = async () => {
    if (hasBannedHit) {
      Alert.alert("命中禁词护栏", guardrails.map((g) => g.detail).join("\n"))
      return
    }
    setBusyAction("open")
    try {
      await ensureLocalAndGallery()
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      await launchTargetApp()
    } catch (err) {
      Alert.alert("操作失败", err instanceof Error ? err.message : "请重试")
    } finally {
      setBusyAction(null)
    }
  }

  const handleQuickGlobalVariants = async (mode: "subtle_dedup" | "exact") => {
    if (!selected) return
    setExportingVariants(true)
    try {
      const res = await api.exportPlatformVariants(selected.id, [
        { platform: "douyin", mode },
        { platform: "xiaohongshu", mode },
        { platform: "youtube_shorts", mode },
        { platform: "instagram_reels", mode },
        { platform: "tiktok", mode },
      ])
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      await loadExports()
      Alert.alert(
        "全球多平台变体已导出",
        `已为抖音、小红书、YT Shorts、IG Reels、TikTok 生成 ${res.variants.length} 条独立成片（${mode === "exact" ? "原画极速版" : "去重微调版"}），已刷新到成片列表顶部。`,
      )
    } catch (err) {
      Alert.alert("批量派生失败", err instanceof Error ? err.message : "请检查网络")
    } finally {
      setExportingVariants(false)
    }
  }

  const handleCopyOnly = async () => {
    await writeCaptionToClipboard()
    void Haptics.selectionAsync()
    Alert.alert(
      splitCopy ? "已分 2 次写入剪贴板" : "文案已复制",
      splitCopy
        ? `① 直接粘贴 = 标题\n② 键盘剪贴板历史第 2 条 = 正文 + 标签`
        : `已复制适配 ${spec.label} 的合并文案。`,
    )
  }

  return (
    <View style={styles.root}>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={aui.fg} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={aui.fg}
              onRefresh={() => {
                setRefreshing(true)
                void loadExports()
              }}
            />
          }
          ListHeaderComponent={
            <View style={styles.listHeader}>
              <Text style={styles.metaTitle}>CLOUD EXPORTS · {items.length}</Text>
            </View>
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>还没有云端导出成片</Text>
              <Text style={styles.emptyText}>在 Studio 导出 MP4 后下拉刷新，即可一键发往各平台。</Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              onPress={() => openPublishSheet(item)}
            >
              {item.poster_url ? (
                <Image source={{ uri: item.poster_url }} style={styles.thumb} />
              ) : (
                <View style={[styles.thumb, styles.thumbEmpty]}>
                  <Text style={styles.thumbLabel}>MP4</Text>
                </View>
              )}
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {item.project_title || "未命名项目"}
                  {item.duration_seconds ? ` · ${Math.round(item.duration_seconds)}s` : ""}
                </Text>
              </View>
              <AuiBadge label="发布" />
            </Pressable>
          )}
        />
      )}

      {/* AffectUI Clean Flat Publish Sheet */}
      <Modal visible={Boolean(selected)} animationType="slide" onRequestClose={() => setSelected(null)}>
        <View style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <View style={styles.modalHeaderText}>
              <Text style={styles.metaTitle}>MOBILE HANDOFF</Text>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {selected?.title}
              </Text>
            </View>
            <AuiButton label="关闭" variant="ghost" size="sm" onPress={() => setSelected(null)} />
          </View>

          <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
            {/* Underline-style horizontal platform tabs */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.platTabs}
            >
              {MOBILE_PLATFORMS.map((p) => {
                const active = platform === p.id
                return (
                  <Pressable
                    key={p.id}
                    style={[styles.platTab, active && styles.platTabActive]}
                    onPress={() => {
                      void Haptics.selectionAsync()
                      setPlatform(p.id)
                      setSplitCopy(p.hasSeparateTitleField)
                    }}
                  >
                    <Text style={[styles.platTabText, active && styles.platTabTextActive]}>
                      {p.label}
                    </Text>
                  </Pressable>
                )
              })}
            </ScrollView>

            {guardrails.length > 0 ? (
              <AuiCallout tone="danger">
                {guardrails.map((g, idx) => (
                  <Text key={idx} style={styles.guardrailText}>
                    {g.detail}
                  </Text>
                ))}
              </AuiCallout>
            ) : null}

            <AuiField
              label="标题"
              hint={`${title.trim().length}/${spec.titleMaxLen}`}
              value={title}
              onChangeText={setTitle}
              placeholder="输入视频标题"
            />

            <AuiField
              label="正文文案"
              hint={`${body.trim().length}/${spec.bodyMaxLen}`}
              value={body}
              onChangeText={setBody}
              multiline
              placeholder="输入钩子与互动引子"
            />

            <AuiField
              label="标签"
              hint={`最多 ${spec.maxTags} 个`}
              value={tagsText}
              onChangeText={setTagsText}
              placeholder="逗号分隔"
            />

            <Pressable
              style={styles.splitToggleRow}
              onPress={() => {
                void Haptics.selectionAsync()
                setSplitCopy((v) => !v)
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.splitToggleTitle}>分 2 次复制（标题与正文分离）</Text>
                <Text style={styles.splitToggleHint}>
                  {splitCopy
                    ? "已开启：先复制正文+标签，420ms 后再复制标题，直接适配输入法剪贴板历史"
                    : "已关闭：合并为一条完整文案复制（适合 IG / TikTok / X 单框粘贴）"}
                </Text>
              </View>
              <AuiBadge label={splitCopy ? "分 2 次" : "单条"} tone={splitCopy ? "solid" : "muted"} />
            </Pressable>

            <AuiCallout tone="neutral">
              <Text style={styles.hintText}>{spec.handoffHint}</Text>
            </AuiCallout>
          </ScrollView>

          {/* Streamlined AffectUI Footer: 1 Primary CTA + 2 Quiet Secondary Links */}
          <View style={styles.modalFooter}>
            <AuiButton
              variant="primary"
              label={
                busyAction === "primary"
                  ? "正在下载并存相册..."
                  : platform === "channels"
                    ? "存相册、复制文案并前往微信"
                    : directNativeReady
                      ? `直达 ${spec.label} 发布页（已备文案）`
                      : `存相册、复制文案并分享到 ${spec.label}`
              }
              loading={busyAction === "primary"}
              disabled={busyAction !== null}
              onPress={() => void handlePrimaryPublish()}
            />

            <View style={styles.footerSecondary}>
              {platform !== "channels" ? (
                <AuiButton
                  variant="ghost"
                  size="sm"
                  label={busyAction === "open" ? "准备中..." : `存相册并直接切去 ${spec.label}`}
                  loading={busyAction === "open"}
                  disabled={busyAction !== null}
                  onPress={() => void handleSaveAndOpenApp()}
                />
              ) : null}
              <AuiButton
                variant="ghost"
                size="sm"
                label="仅复制文案"
                onPress={() => void handleCopyOnly()}
              />
              <AuiButton
                variant="ghost"
                size="sm"
                label={exportingVariants ? "派生中..." : "全球 5 平台快速派生"}
                loading={exportingVariants}
                disabled={exportingVariants || busyAction !== null}
                onPress={() => {
                  Alert.alert("从当前成片快速导出全球 5 平台版", "抖音 + 小红书 + YouTube Shorts + Instagram Reels + TikTok", [
                    { text: "取消", style: "cancel" },
                    { text: "原画不变极速版", onPress: () => void handleQuickGlobalVariants("exact") },
                    { text: "细微差异去重版", onPress: () => void handleQuickGlobalVariants("subtle_dedup") },
                  ])
                }}
              />
            </View>
            <Text style={styles.footerModeHint}>
              {directNativeReady
                ? "独立 APK 模式：点击主按钮将跳过选应用弹窗，直接带视频飞进目标上传页"
                : "当前为 Expo Go 预览（需在弹窗点一次应用）；打独立 APK 安装后将免弹窗直跳"}
            </Text>
          </View>
        </View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: aui.bg },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  list: { paddingHorizontal: 16, paddingBottom: 24 },
  listHeader: { paddingTop: 14, paddingBottom: 8 },
  metaTitle: { color: aui.fgMeta, fontSize: 11, fontWeight: "600", letterSpacing: 0.8 },
  empty: { paddingTop: 88, alignItems: "center", gap: 6, paddingHorizontal: 24 },
  emptyTitle: { color: aui.fg, fontSize: 15, fontWeight: "600" },
  emptyText: { color: aui.fgMuted, fontSize: 13, textAlign: "center", lineHeight: 20 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
  },
  rowPressed: { backgroundColor: aui.accentHover },
  thumb: { width: 48, height: 64, borderRadius: aui.radiusSm, backgroundColor: aui.muted },
  thumbEmpty: { justifyContent: "center", alignItems: "center" },
  thumbLabel: { color: aui.fgMeta, fontSize: 10, fontWeight: "600" },
  rowBody: { flex: 1, gap: 3 },
  rowTitle: { color: aui.fg, fontSize: 14, fontWeight: "500" },
  rowMeta: { color: aui.fgMuted, fontSize: 12 },

  modalRoot: { flex: 1, backgroundColor: aui.bg, paddingTop: 48 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
    gap: 12,
  },
  modalHeaderText: { flex: 1, gap: 2 },
  modalTitle: { color: aui.fg, fontSize: 15, fontWeight: "600" },
  modalBody: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 28, gap: 14 },
  platTabs: {
    flexDirection: "row",
    gap: 18,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
    paddingBottom: 2,
  },
  platTab: { paddingVertical: 10, borderBottomWidth: 1.5, borderBottomColor: "transparent" },
  platTabActive: { borderBottomColor: aui.primary },
  platTabText: { color: aui.fgMeta, fontSize: 13, fontWeight: "500" },
  platTabTextActive: { color: aui.fg, fontWeight: "600" },
  guardrailText: { color: aui.danger, fontSize: 12, fontWeight: "500" },
  splitToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: aui.radius,
    borderWidth: 1,
    borderColor: aui.borderSubtle,
    backgroundColor: aui.inset,
  },
  splitToggleTitle: { color: aui.fg, fontSize: 13, fontWeight: "500" },
  splitToggleHint: { color: aui.fgMeta, fontSize: 11.5, lineHeight: 16 },
  hintText: { color: aui.fgMuted, fontSize: 12, lineHeight: 18 },

  modalFooter: {
    borderTopWidth: 1,
    borderTopColor: aui.borderSubtle,
    backgroundColor: aui.inset,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 24,
    gap: 6,
  },
  footerSecondary: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
  },
  footerModeHint: {
    color: aui.fgMeta,
    fontSize: 11,
    textAlign: "center",
  },
})
