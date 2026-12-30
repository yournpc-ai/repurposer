import React, { type ComponentRef, useEffect, useRef, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native"
import { CameraView, useCameraPermissions, useMicrophonePermissions } from "expo-camera"
import * as Haptics from "expo-haptics"
import * as MediaLibrary from "expo-media-library"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import {
  canDrawOverlayTeleprompter,
  closeFloatingTeleprompter,
  hasNativeDirectShare,
  isFloatingTeleprompterRunning,
  launchFloatingTeleprompter,
  openOverlayPermissionSettings,
} from "../../modules/rookie-direct-share"
import type { MobileLibraryDoc, RookieApiClient } from "../lib/api"
import { estimateTeleprompterDurationSec, type MobileAccountPreset } from "../lib/opsHelpers"
import { aui } from "../lib/theme"

interface TeleprompterScreenProps {
  api: RookieApiClient
  activeAccount: MobileAccountPreset
  initialScript?: string
  initialTitle?: string
}

const DEFAULT_SCRIPT = `都说天蝎男没共情力？其实你完全搞反了。

天蝎男的感知力高得吓人，你语气一变，他三秒内就已经察觉到了。

但他为什么偏偏装看不见？因为只要他叠上恐惧回避和蓝色性格，你的委屈在他脑子里不是求安慰，而是控诉他做得不够好。

为了不输、不被拿捏，他只能先用冷漠把你推开。

天蝎男，你敢说我说错了吗？`

export function TeleprompterScreen({
  api,
  activeAccount,
  initialScript,
  initialTitle,
}: TeleprompterScreenProps) {
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const isLandscape = width > height

  const cameraRef = useRef<CameraView>(null)
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null)
  const scrollOffsetRef = useRef(0)
  const mountedRef = useRef(true)
  const countdownActiveRef = useRef(false)
  const recordedLandscapeRef = useRef(false)

  const [camPerm, requestCamPerm] = useCameraPermissions()
  const [micPerm, requestMicPerm] = useMicrophonePermissions()

  const [facing, setFacing] = useState<"front" | "back">("front")
  const [scriptTitle, setScriptTitle] = useState(initialTitle || "口播原片")
  const [script, setScript] = useState(initialScript || DEFAULT_SCRIPT)
  const [fontSize, setFontSize] = useState(20)
  const [speedPxPerSec, setSpeedPxPerSec] = useState(34)
  const [boxOpacity, setBoxOpacity] = useState(0.58)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [recording, setRecording] = useState(false)
  const [recordedUri, setRecordedUri] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [overlayActive, setOverlayActive] = useState(() => isFloatingTeleprompterRunning())

  const [editorOpen, setEditorOpen] = useState(false)
  const [docs, setDocs] = useState<MobileLibraryDoc[]>([])
  const [loadingDocs, setLoadingDocs] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setOverlayActive(isFloatingTeleprompterRunning())
      }
    })
    return () => {
      mountedRef.current = false
      countdownActiveRef.current = false
      sub.remove()
    }
  }, [])

  useEffect(() => {
    if (initialScript) setScript(initialScript)
    if (initialTitle) setScriptTitle(initialTitle)
  }, [initialScript, initialTitle])

  // Smooth auto-scroll while recording
  useEffect(() => {
    if (!recording) return
    const tickMs = 50
    const delta = (speedPxPerSec * tickMs) / 1000
    const id = setInterval(() => {
      scrollOffsetRef.current += delta
      scrollRef.current?.scrollTo({ y: scrollOffsetRef.current, animated: false })
    }, tickMs)
    return () => clearInterval(id)
  }, [recording, speedPxPerSec])

  const resetScroll = () => {
    scrollOffsetRef.current = 0
    scrollRef.current?.scrollTo({ y: 0, animated: true })
  }

  const ensurePermissions = async (): Promise<boolean> => {
    const cam = camPerm?.granted ? camPerm : await requestCamPerm()
    const mic = micPerm?.granted ? micPerm : await requestMicPerm()
    if (!cam.granted || !mic.granted) {
      Alert.alert("需要相机与麦克风权限", "请在系统设置中允许 Rookie Mobile 使用相机和麦克风。")
      return false
    }
    return true
  }

  const handleToggleFloatingOverlay = async () => {
    void Haptics.selectionAsync()
    if (!hasNativeDirectShare()) {
      Alert.alert(
        "独立 APK 专属能力",
        "系统级悬浮提词窗（可配合三星原相机/轻颜/抖音横竖屏录制）需要原生悬浮窗权限，打完新版独立 APK 后即可一键开启。",
      )
      return
    }
    if (overlayActive) {
      await closeFloatingTeleprompter()
      setOverlayActive(false)
      return
    }
    if (!canDrawOverlayTeleprompter()) {
      Alert.alert(
        "开启悬浮窗权限",
        "仅使用 Android 标准「显示在其他应用上层」权限（非无障碍、0 风控），开启后可在任意相机软件上方固定显示提词器。",
        [
          { text: "取消", style: "cancel" },
          {
            text: "去开启",
            onPress: () => {
              openOverlayPermissionSettings()
            },
          },
        ],
      )
      return
    }

    const res = await launchFloatingTeleprompter({
      title: scriptTitle.trim() || "Rookie 提词",
      script,
      fontSizeSp: fontSize,
      speedPxPerSec,
      opacity: boxOpacity,
      landscape: isLandscape,
    })
    if (res.shown) {
      setOverlayActive(true)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      Alert.alert(
        "悬浮提词窗已固定在顶层",
        "现在可以直接切去三星原相机 / 轻颜 / 抖音相机录竖屏或横屏口播；悬浮窗顶栏支持拖动贴镜头、切横/竖条、调速与开始滚动。",
      )
    } else {
      Alert.alert("启动悬浮窗失败", res.reason || "请确认已开启悬浮窗权限")
    }
  }

  const startRecordingFlow = async () => {
    if (countdownActiveRef.current || recording) return
    if (!(await ensurePermissions())) return
    if (!mountedRef.current) return

    countdownActiveRef.current = true
    recordedLandscapeRef.current = isLandscape
    setRecordedUri(null)
    resetScroll()
    setCountdown(3)
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)

    try {
      for (const next of [2, 1]) {
        await new Promise((r) => setTimeout(r, 850))
        if (!mountedRef.current || !countdownActiveRef.current) return
        setCountdown(next)
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      }
      await new Promise((r) => setTimeout(r, 850))
      if (!mountedRef.current || !countdownActiveRef.current) return
      setCountdown(null)
      countdownActiveRef.current = false
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)

      setRecording(true)
      const video = await cameraRef.current?.recordAsync({ maxDuration: 180 })
      if (mountedRef.current && video?.uri) {
        setRecordedUri(video.uri)
      }
    } catch (err) {
      if (mountedRef.current) {
        Alert.alert("录制中断", err instanceof Error ? err.message : "请重试")
      }
    } finally {
      countdownActiveRef.current = false
      if (mountedRef.current) {
        setCountdown(null)
        setRecording(false)
      }
    }
  }

  const stopRecording = () => {
    cameraRef.current?.stopRecording()
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
  }

  const handleUploadToRookie = async () => {
    if (!recordedUri) return
    setUploading(true)
    try {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")
      const wasLandscape = recordedLandscapeRef.current
      const orientTag = wasLandscape ? "16x9" : "9x16"
      const filename = `talking-head-${orientTag}-${stamp}.mp4`
      const uploaded = await api.uploadTalkingHeadVideo(recordedUri, filename)

      // Also archive exact spoken script as an editable doc so Rookie uses it directly without ASR typos
      if (script.trim()) {
        await api
          .createDoc({
            title: `${scriptTitle.trim() || "口播逐字稿"} · ${stamp}`,
            content: `# ${scriptTitle.trim() || "口播逐字稿"}\n\n- 对应原片资产：\`${uploaded.title}\` (\`${uploaded.id}\`)\n- 录制方向：${wasLandscape ? "横屏 16:9" : "竖屏 9:16"}\n- 运营账号：${activeAccount.name}\n\n---\n\n${script.trim()}`,
            tags: ["口播原稿", wasLandscape ? "横屏口播" : "竖屏口播", ...activeAccount.defaultTags.slice(0, 2)],
            doc_kind: "note",
          })
          .catch(() => {})
      }
      Alert.alert("已直传 Rookie 资产库", `原片「${uploaded.title}」与逐字稿已同步，在电脑或手机对话里随时可 @ 引用剪辑。`)
      setRecordedUri(null)
    } catch (err) {
      Alert.alert("上传失败", err instanceof Error ? err.message : "请检查网络")
    } finally {
      setUploading(false)
    }
  }

  const handleSaveToGallery = async () => {
    if (!recordedUri) return
    try {
      const perm = await MediaLibrary.requestPermissionsAsync(true)
      if (!perm.granted) {
        Alert.alert("需要相册写入权限", "请允许保存视频到手机相册。")
        return
      }
      await MediaLibrary.Asset.create(recordedUri)
      Alert.alert("已保存到相册")
    } catch (err) {
      Alert.alert("存相册失败", err instanceof Error ? err.message : "请重试")
    }
  }

  const openScriptPicker = async () => {
    setEditorOpen(true)
    setLoadingDocs(true)
    try {
      const list = await api.listDocs()
      setDocs(list)
    } catch {
      setDocs([])
    } finally {
      setLoadingDocs(false)
    }
  }

  const estSec = estimateTeleprompterDurationSec(script)

  if (!camPerm?.granted) {
    return (
      <View style={styles.permBox}>
        <Text style={styles.permTitle}>贴镜头滚动提词录口播（支持横竖屏 + 悬浮窗）</Text>
        <Text style={styles.permText}>
          支持横屏 16:9 与竖屏 9:16 自适应取景；也可直接开启系统级悬浮提词窗，配合三星原相机、轻颜或抖音相机录制。
        </Text>
        <Pressable style={styles.primaryBtn} onPress={() => void ensurePermissions()}>
          <Text style={styles.primaryBtnText}>开启相机与麦克风</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} onPress={() => void handleToggleFloatingOverlay()}>
          <Text style={styles.ghostBtnText}>
            {overlayActive ? "关闭系统悬浮提词窗" : "仅开启悬浮提词窗（配合其他相机）"}
          </Text>
        </Pressable>
      </View>
    )
  }

  return (
    <View style={styles.root}>
      <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing={facing} mode="video" />

      {/* Top-pinned teleprompter: adapts automatically for Portrait 9:16 and Landscape 16:9 */}
      <View
        style={[
          styles.prompterBox,
          isLandscape ? styles.prompterBoxLandscape : styles.prompterBoxPortrait,
          {
            top: Math.max(8, insets.top + 4),
            backgroundColor: `rgba(11, 11, 13, ${boxOpacity.toFixed(2)})`,
          },
        ]}
      >
        <View style={styles.prompterHeader}>
          <Text style={styles.prompterMeta} numberOfLines={1}>
            {isLandscape ? "横屏 · " : "竖屏 · "}
            {scriptTitle} · 约 {estSec}s
          </Text>
          <View style={styles.prompterActions}>
            <Pressable
              onPress={() => void handleToggleFloatingOverlay()}
              style={[styles.miniChip, overlayActive && styles.miniChipActive]}
            >
              <Text style={[styles.miniChipText, overlayActive && styles.miniChipTextActive]}>
                {overlayActive ? "关悬浮" : "悬浮窗"}
              </Text>
            </Pressable>
            <Pressable onPress={resetScroll} style={styles.miniChip}>
              <Text style={styles.miniChipText}>复位</Text>
            </Pressable>
            <Pressable onPress={() => void openScriptPicker()} style={styles.miniChip}>
              <Text style={styles.miniChipText}>换稿</Text>
            </Pressable>
          </View>
        </View>
        <View pointerEvents="none" style={styles.eyeLine} />
        <ScrollView
          ref={scrollRef}
          style={styles.prompterScroll}
          showsVerticalScrollIndicator={false}
          onScroll={(e) => {
            scrollOffsetRef.current = e.nativeEvent.contentOffset.y
          }}
          scrollEventThrottle={16}
        >
          <Text style={[styles.prompterText, { fontSize, lineHeight: Math.round(fontSize * 1.46) }]}>
            {script}
            {"\n\n\n\n"}
          </Text>
        </ScrollView>
      </View>

      {countdown !== null ? (
        <View pointerEvents="none" style={styles.countdownOverlay}>
          <Text style={styles.countdownText}>{countdown}</Text>
        </View>
      ) : null}

      {/* Studio controls: right vertical rail in Landscape while shooting; bottom bar in Portrait or post-record review */}
      <View
        style={[
          isLandscape && !recordedUri ? styles.controlsRailLandscape : styles.controlsBar,
          isLandscape && !recordedUri
            ? { right: Math.max(12, insets.right + 6) }
            : { paddingBottom: Math.max(16, insets.bottom + 8) },
        ]}
      >
        {recordedUri ? (
          <View style={styles.afterRecordBox}>
            <Text style={styles.afterRecordTitle}>录制完成，可直接传给 Rookie 精剪</Text>
            <View style={styles.afterRecordRow}>
              <Pressable style={styles.ghostBtn} onPress={() => setRecordedUri(null)}>
                <Text style={styles.ghostBtnText}>重录</Text>
              </Pressable>
              <Pressable style={styles.ghostBtn} onPress={() => void handleSaveToGallery()}>
                <Text style={styles.ghostBtnText}>存相册</Text>
              </Pressable>
              <Pressable
                style={[styles.primaryBtn, { flex: 1 }]}
                onPress={() => void handleUploadToRookie()}
                disabled={uploading}
              >
                {uploading ? (
                  <ActivityIndicator color={aui.onPrimary} />
                ) : (
                  <Text style={styles.primaryBtnText}>直传资产库</Text>
                )}
              </Pressable>
            </View>
          </View>
        ) : (
          <>
            <View style={isLandscape ? styles.tuneColLandscape : styles.tuneRow}>
              <Pressable
                style={styles.tuneChip}
                onPress={() => setSpeedPxPerSec((v) => (v >= 56 ? 20 : v + 12))}
              >
                <Text style={styles.tuneChipText}>速 {speedPxPerSec}</Text>
              </Pressable>
              <Pressable
                style={styles.tuneChip}
                onPress={() => setFontSize((v) => (v >= 28 ? 16 : v + 3))}
              >
                <Text style={styles.tuneChipText}>字 {fontSize}</Text>
              </Pressable>
              <Pressable
                style={styles.tuneChip}
                onPress={() => setBoxOpacity((v) => (v >= 0.8 ? 0.35 : Number((v + 0.22).toFixed(2))))}
              >
                <Text style={styles.tuneChipText}>透 {Math.round(boxOpacity * 100)}%</Text>
              </Pressable>
              <Pressable
                style={styles.tuneChip}
                onPress={() => setFacing((f) => (f === "front" ? "back" : "front"))}
              >
                <Text style={styles.tuneChipText}>{facing === "front" ? "前置" : "后置"}</Text>
              </Pressable>
            </View>

            <Pressable
              style={[
                styles.recordBtn,
                recording && styles.recordBtnActive,
                countdown !== null && { opacity: 0.45 },
              ]}
              disabled={countdown !== null}
              onPress={recording ? stopRecording : () => void startRecordingFlow()}
            >
              <View style={[styles.recordInner, recording && styles.recordInnerStop]} />
            </Pressable>
          </>
        )}
      </View>

      {/* Script Editor & Cloud Docs Import Modal */}
      <Modal visible={editorOpen} animationType="slide" onRequestClose={() => setEditorOpen(false)}>
        <View style={[styles.modalRoot, { paddingTop: insets.top + 12 }]}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>编辑提词稿 / 从云端资料库导入</Text>
            <Pressable style={styles.miniChip} onPress={() => setEditorOpen(false)}>
              <Text style={styles.miniChipText}>完成</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
            <Text style={styles.fieldLabel}>云端资料库快捷拉稿</Text>
            {loadingDocs ? (
              <ActivityIndicator color={aui.fg} style={{ marginVertical: 10 }} />
            ) : docs.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
                {docs.map((d) => (
                  <Pressable
                    key={d.id}
                    style={styles.docPill}
                    onPress={() => {
                      setScriptTitle(d.title)
                      setScript(d.content)
                    }}
                  >
                    <Text style={styles.docPillText} numberOfLines={1}>
                      {d.title}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : (
              <Text style={styles.hint}>暂无云端文档，可在「资料库」新建或直接在下方贴入稿子。</Text>
            )}

            <Text style={styles.fieldLabel}>稿件标题</Text>
            <TextInput
              style={styles.input}
              value={scriptTitle}
              onChangeText={setScriptTitle}
              placeholderTextColor={aui.fgMeta}
            />

            <Text style={[styles.fieldLabel, { marginTop: 12 }]}>提词正文</Text>
            <TextInput
              style={[styles.input, styles.textArea]}
              value={script}
              onChangeText={setScript}
              multiline
              textAlignVertical="top"
              placeholder="粘贴你的口播脚本..."
              placeholderTextColor={aui.fgMeta}
            />
          </ScrollView>
        </View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  permBox: {
    flex: 1,
    backgroundColor: aui.bg,
    justifyContent: "center",
    padding: 28,
    gap: 12,
  },
  permTitle: { color: aui.fg, fontSize: 19, fontWeight: "600", letterSpacing: -0.2 },
  permText: { color: aui.fgMuted, fontSize: 13.5, lineHeight: 21 },
  prompterBox: {
    position: "absolute",
    alignSelf: "center",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    overflow: "hidden",
  },
  prompterBoxPortrait: {
    width: "84%",
    height: 188,
  },
  prompterBoxLandscape: {
    width: "62%",
    height: 122,
  },
  prompterHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  prompterMeta: { color: "rgba(255,255,255,0.72)", fontSize: 11, flex: 1, marginRight: 8 },
  prompterActions: { flexDirection: "row", gap: 6 },
  miniChip: {
    backgroundColor: "rgba(255,255,255,0.16)",
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  miniChipActive: {
    backgroundColor: aui.primary,
  },
  miniChipText: { color: "#FFF", fontSize: 11, fontWeight: "600" },
  miniChipTextActive: { color: aui.onPrimary },
  eyeLine: {
    position: "absolute",
    left: 10,
    right: 10,
    top: 40,
    height: 30,
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.08)",
  },
  prompterScroll: { flex: 1 },
  prompterText: { color: "#FFFFFF", fontWeight: "600", textAlign: "left" },
  countdownOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  countdownText: { color: "#FFF", fontSize: 84, fontWeight: "800" },
  controlsBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: "rgba(11,11,13,0.72)",
    alignItems: "center",
    gap: 12,
  },
  controlsRailLandscape: {
    position: "absolute",
    top: 12,
    bottom: 12,
    width: 112,
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 16,
    backgroundColor: "rgba(11,11,13,0.68)",
  },
  tuneRow: { flexDirection: "row", gap: 8, flexWrap: "wrap", justifyContent: "center" },
  tuneColLandscape: { gap: 6, alignItems: "center" },
  tuneChip: {
    backgroundColor: "rgba(255,255,255,0.14)",
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  tuneChipText: { color: "#FFF", fontSize: 11.5, fontWeight: "600" },
  recordBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 4,
    borderColor: "#FFF",
    justifyContent: "center",
    alignItems: "center",
  },
  recordBtnActive: { borderColor: aui.danger },
  recordInner: { width: 50, height: 50, borderRadius: 25, backgroundColor: aui.danger },
  recordInnerStop: { width: 24, height: 24, borderRadius: 6 },
  afterRecordBox: { width: "100%", gap: 10 },
  afterRecordTitle: { color: aui.fg, fontSize: 13, fontWeight: "600", textAlign: "center" },
  afterRecordRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  primaryBtn: {
    backgroundColor: aui.primary,
    borderRadius: aui.radius,
    paddingVertical: 11,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  primaryBtnText: { color: aui.onPrimary, fontSize: 13.5, fontWeight: "600" },
  ghostBtn: {
    backgroundColor: aui.secondary,
    borderWidth: 1,
    borderColor: aui.borderSubtle,
    borderRadius: aui.radius,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  ghostBtnText: { color: aui.fg, fontSize: 13, fontWeight: "500" },
  modalRoot: { flex: 1, backgroundColor: aui.bg, paddingHorizontal: 16 },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
  },
  modalTitle: { color: aui.fg, fontSize: 15, fontWeight: "600" },
  modalBody: { flex: 1, paddingTop: 14 },
  fieldLabel: { color: aui.fgMuted, fontSize: 12, fontWeight: "500", marginBottom: 6 },
  hint: { color: aui.fgMeta, fontSize: 12, marginBottom: 12 },
  docPill: {
    backgroundColor: aui.secondary,
    borderWidth: 1,
    borderColor: aui.borderSubtle,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: aui.radius,
    marginRight: 8,
    maxWidth: 180,
  },
  docPillText: { color: aui.fg, fontSize: 12, fontWeight: "500" },
  input: {
    backgroundColor: aui.inset,
    borderWidth: 1,
    borderColor: aui.borderSubtle,
    borderRadius: aui.radius,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: aui.fg,
    fontSize: 14,
  },
  textArea: { minHeight: 260, lineHeight: 22 },
})
