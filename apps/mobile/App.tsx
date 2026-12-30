import React, { useEffect, useMemo, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"
import * as Haptics from "expo-haptics"
import { StatusBar } from "expo-status-bar"
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context"

import {
  consumeIncomingSharedText,
  subscribeIncomingSharedText,
} from "./modules/rookie-direct-share"
import { AuiButton, AuiField } from "./src/components/AuiPrimitives"
import { RookieApiClient } from "./src/lib/api"
import {
  DEFAULT_ACCOUNT_PRESETS,
  parseSharedInboxPayload,
  type MobileAccountPreset,
} from "./src/lib/opsHelpers"
import {
  clearSession,
  DEFAULT_API_BASE_URL,
  loadAccounts,
  loadApiBaseUrl,
  loadSession,
  saveAccounts,
  saveApiBaseUrl,
  type StoredUser,
} from "./src/lib/storage"
import { aui } from "./src/lib/theme"
import { DocsScreen } from "./src/screens/DocsScreen"
import { LoginScreen } from "./src/screens/LoginScreen"
import { PublishScreen } from "./src/screens/PublishScreen"
import { SettingsScreen } from "./src/screens/SettingsScreen"
import { TeleprompterScreen } from "./src/screens/TeleprompterScreen"

type TabId = "publish" | "teleprompter" | "docs" | "settings"

export default function App() {
  const [booting, setBooting] = useState(true)
  const [baseUrl, setBaseUrl] = useState(DEFAULT_API_BASE_URL)
  const [token, setToken] = useState<string | null>(null)
  const [user, setUser] = useState<StoredUser | null>(null)
  const [accounts, setAccounts] = useState<MobileAccountPreset[]>(DEFAULT_ACCOUNT_PRESETS)
  const [activeAccountId, setActiveAccountId] = useState(DEFAULT_ACCOUNT_PRESETS[0]!.id)

  const [tab, setTab] = useState<TabId>("publish")
  const [draftScript, setDraftScript] = useState<{ title: string; script: string } | null>(null)
  const [incomingShare, setIncomingShare] = useState<{
    rawText: string
    title: string
    content: string
    tags: string[]
    platformLabel: string
  } | null>(null)
  const [savingShare, setSavingShare] = useState(false)
  const [watchingShare, setWatchingShare] = useState(false)

  useEffect(() => {
    void (async () => {
      try {
        const [url, sess, accts] = await Promise.all([
          loadApiBaseUrl(),
          loadSession(),
          loadAccounts(),
        ])
        setBaseUrl(url)
        if (sess) {
          setToken(sess.token)
          setUser(sess.user)
        }
        setAccounts(accts.accounts)
        setActiveAccountId(accts.activeId)
      } finally {
        setBooting(false)
      }
    })()
  }, [])

  const api = useMemo(() => new RookieApiClient(baseUrl, token), [baseUrl, token])
  const activeAccount =
    accounts.find((a) => a.id === activeAccountId) ?? accounts[0] ?? DEFAULT_ACCOUNT_PRESETS[0]!

  useEffect(() => {
    if (!token) return
    const checkShare = () => {
      const payload = consumeIncomingSharedText()
      if (!payload?.text) return
      const parsed = parseSharedInboxPayload(payload.text, payload.subject)
      setIncomingShare({
        rawText: payload.text,
        title: parsed.suggestedTitle,
        content: parsed.markdownBody,
        tags: parsed.tags,
        platformLabel: parsed.platformLabel,
      })
    }
    checkShare()
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") checkShare()
    })
    const unsubscribeNative = subscribeIncomingSharedText(checkShare)
    return () => {
      sub.remove()
      unsubscribeNative()
    }
  }, [token])

  const handleWatchIncomingShare = async () => {
    if (!incomingShare) return
    setWatchingShare(true)
    try {
      const res = await api.watchUrlAndSummarize({
        url: incomingShare.rawText,
        max_videos: 3,
        save_to_library: true,
      })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setIncomingShare(null)
      setTab("docs")
      Alert.alert(
        "AI 完整看完并已归档",
        `已看完 ${res.watched_videos.length} 条视频（${res.platform}），完整拉片总结已存入「资料心法」。`,
      )
    } catch (err) {
      Alert.alert("观看拆解失败", err instanceof Error ? err.message : "可先点下方「仅存链接模板」归档")
    } finally {
      setWatchingShare(false)
    }
  }

  const handleSaveIncomingShare = async () => {
    if (!incomingShare) return
    setSavingShare(true)
    try {
      await api.createDoc({
        title: incomingShare.title.trim() || "手机收藏情报",
        content: incomingShare.content,
        tags: incomingShare.tags,
        doc_kind: "intel",
      })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setIncomingShare(null)
      setTab("docs")
      Alert.alert("已存入云端资料库", "链接与拆解模板已归档到「资料心法」，在电脑或手机里随时可 @ 引用。")
    } catch (err) {
      Alert.alert("保存失败", err instanceof Error ? err.message : "请检查网络连接")
    } finally {
      setSavingShare(false)
    }
  }

  const handleSelectAccount = (id: string) => {
    void Haptics.selectionAsync()
    setActiveAccountId(id)
    void saveAccounts(accounts, id)
  }

  const handleUpdateAccount = (updated: MobileAccountPreset) => {
    const next = accounts.map((a) => (a.id === updated.id ? updated : a))
    setAccounts(next)
    void saveAccounts(next, activeAccountId)
  }

  if (booting) {
    return (
      <SafeAreaProvider>
        <View style={styles.boot}>
          <StatusBar style="light" />
          <ActivityIndicator color={aui.fg} />
        </View>
      </SafeAreaProvider>
    )
  }

  if (!token || !user) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        <LoginScreen
          initialBaseUrl={baseUrl}
          onLoggedIn={(url, tok, u) => {
            setBaseUrl(url)
            setToken(tok)
            setUser(u)
          }}
        />
      </SafeAreaProvider>
    )
  }

  const isCameraTab = tab === "teleprompter"

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SafeAreaView style={styles.root} edges={isCameraTab ? ["bottom"] : ["top", "bottom"]}>
        {/* 48px AffectUI Clean Command Bar */}
        {!isCameraTab ? (
          <View style={styles.header}>
            <Text style={styles.headerBrand}>Rookie</Text>
            <Pressable
              style={({ pressed }) => [styles.accountPill, pressed && styles.accountPillPressed]}
              onPress={() => {
                const idx = accounts.findIndex((a) => a.id === activeAccount.id)
                const next = accounts[(idx + 1) % accounts.length]!
                handleSelectAccount(next.id)
              }}
            >
              <View style={styles.accountDot} />
              <Text style={styles.accountPillText} numberOfLines={1}>
                {activeAccount.name}
              </Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.content}>
          {tab === "teleprompter" ? (
            <TeleprompterScreen
              api={api}
              activeAccount={activeAccount}
              initialScript={draftScript?.script}
              initialTitle={draftScript?.title}
            />
          ) : tab === "publish" ? (
            <PublishScreen api={api} activeAccount={activeAccount} />
          ) : tab === "docs" ? (
            <DocsScreen
              api={api}
              onSendToTeleprompter={(title, script) => {
                setDraftScript({ title, script })
                setTab("teleprompter")
              }}
            />
          ) : (
            <SettingsScreen
              baseUrl={baseUrl}
              user={user}
              accounts={accounts}
              activeAccountId={activeAccount.id}
              onSelectAccount={handleSelectAccount}
              onUpdateAccount={handleUpdateAccount}
              onChangeBaseUrl={async (next) => {
                const clean = await saveApiBaseUrl(next)
                setBaseUrl(clean)
              }}
              onLogout={async () => {
                await clearSession()
                setToken(null)
                setUser(null)
              }}
            />
          )}
        </View>

        {/* Flat AffectUI Underline Bottom Navigation */}
        <View style={styles.tabBar}>
          {(
            [
              ["publish", "发帖"],
              ["teleprompter", "提词开拍"],
              ["docs", "资料心法"],
              ["settings", "双号设置"],
            ] as Array<[TabId, string]>
          ).map(([id, label]) => {
            const active = tab === id
            return (
              <Pressable
                key={id}
                style={styles.tabBtn}
                onPress={() => {
                  if (!active) {
                    void Haptics.selectionAsync()
                    setTab(id)
                  }
                }}
              >
                <View style={[styles.tabIndicator, active && styles.tabIndicatorActive]} />
                <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{label}</Text>
              </Pressable>
            )
          })}
        </View>

        {/* Share-to-Rookie Quick Archive Sheet */}
        <Modal
          visible={Boolean(incomingShare)}
          animationType="slide"
          onRequestClose={() => setIncomingShare(null)}
        >
          <View style={styles.shareModalRoot}>
            <View style={styles.shareModalHeader}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.shareMeta}>
                  SHARE TO ROOKIE · {incomingShare?.platformLabel}
                </Text>
                <Text style={styles.shareTitle}>一键收入云端情报资料库</Text>
              </View>
              <AuiButton
                label="关闭"
                variant="ghost"
                size="sm"
                onPress={() => setIncomingShare(null)}
              />
            </View>
            <ScrollView contentContainerStyle={styles.shareModalBody} keyboardShouldPersistTaps="handled">
              <AuiField
                label="资料标题"
                value={incomingShare?.title ?? ""}
                onChangeText={(title) =>
                  setIncomingShare((prev) => (prev ? { ...prev, title } : prev))
                }
              />
              <AuiField
                label="Markdown 情报笔记"
                value={incomingShare?.content ?? ""}
                onChangeText={(content) =>
                  setIncomingShare((prev) => (prev ? { ...prev, content } : prev))
                }
                multiline
                style={{ minHeight: 240 }}
              />
            </ScrollView>
            <View style={[styles.shareModalFooter, { gap: 8 }]}>
              <AuiButton
                variant="primary"
                label={watchingShare ? "AI 正在完整看视频并总结..." : "AI 完整看完并总结入库"}
                loading={watchingShare}
                disabled={savingShare || watchingShare}
                onPress={() => void handleWatchIncomingShare()}
              />
              <AuiButton
                variant="secondary"
                label={savingShare ? "正在保存..." : "仅存链接与拆解模板"}
                loading={savingShare}
                disabled={savingShare || watchingShare}
                onPress={() => void handleSaveIncomingShare()}
              />
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  boot: { flex: 1, backgroundColor: aui.page, justifyContent: "center", alignItems: "center" },
  root: { flex: 1, backgroundColor: aui.bg },
  header: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
    backgroundColor: aui.bg,
  },
  headerBrand: { color: aui.fg, fontSize: 15, fontWeight: "600", letterSpacing: -0.2 },
  accountPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: aui.secondary,
    borderWidth: 1,
    borderColor: aui.borderSubtle,
    borderRadius: aui.radius,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: "70%",
  },
  accountPillPressed: { backgroundColor: aui.muted },
  accountDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: aui.fg },
  accountPillText: { color: aui.fgMuted, fontSize: 12, fontWeight: "500" },
  content: { flex: 1, backgroundColor: aui.bg },
  tabBar: {
    flexDirection: "row",
    backgroundColor: aui.inset,
    borderTopWidth: 1,
    borderTopColor: aui.borderSubtle,
  },
  tabBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: 10,
    paddingTop: 8,
    position: "relative",
  },
  tabIndicator: {
    position: "absolute",
    top: 0,
    width: 28,
    height: 1.5,
    backgroundColor: "transparent",
  },
  tabIndicatorActive: { backgroundColor: aui.primary },
  tabLabel: { color: aui.fgMeta, fontSize: 12, fontWeight: "500" },
  tabLabelActive: { color: aui.fg, fontWeight: "600" },
  shareModalRoot: { flex: 1, backgroundColor: aui.bg, paddingTop: 48 },
  shareModalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
    gap: 12,
  },
  shareMeta: { color: aui.fgMeta, fontSize: 11, fontWeight: "600", letterSpacing: 0.8 },
  shareTitle: { color: aui.fg, fontSize: 15, fontWeight: "600" },
  shareModalBody: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 24, gap: 14 },
  shareModalFooter: {
    borderTopWidth: 1,
    borderTopColor: aui.borderSubtle,
    backgroundColor: aui.inset,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 24,
  },
})
