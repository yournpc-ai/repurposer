import React, { useCallback, useEffect, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native"
import * as Haptics from "expo-haptics"

import { AuiBadge, AuiButton, AuiField, AuiSegmented } from "../components/AuiPrimitives"
import type { LibraryDocKind, MobileLibraryDoc, RookieApiClient } from "../lib/api"
import { aui } from "../lib/theme"

interface DocsScreenProps {
  api: RookieApiClient
  onSendToTeleprompter: (title: string, script: string) => void
}

const KIND_LABELS: Record<LibraryDocKind, string> = {
  playbook: "运营心法",
  topics: "选题库",
  intel: "趋势情报",
  note: "通用资料",
}

export function DocsScreen({ api, onSendToTeleprompter }: DocsScreenProps) {
  const [docs, setDocs] = useState<MobileLibraryDoc[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const [editing, setEditing] = useState<MobileLibraryDoc | "new" | null>(null)
  const [title, setTitle] = useState("")
  const [content, setContent] = useState("")
  const [kind, setKind] = useState<LibraryDocKind>("topics")
  const [saving, setSaving] = useState(false)

  const [watchOpen, setWatchOpen] = useState(false)
  const [watchUrlInput, setWatchUrlInput] = useState("")
  const [watchFocus, setWatchFocus] = useState("")
  const [watchCount, setWatchCount] = useState<"1" | "3" | "5">("3")
  const [watching, setWatching] = useState(false)

  const load = useCallback(async () => {
    try {
      setDocs(await api.listDocs())
    } catch (err) {
      Alert.alert("加载资料库失败", err instanceof Error ? err.message : "请检查网络")
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [api])

  useEffect(() => {
    void load()
  }, [load])

  const openEditor = (doc: MobileLibraryDoc | "new") => {
    void Haptics.selectionAsync()
    setEditing(doc)
    if (doc === "new") {
      setTitle("")
      setContent("")
      setKind("topics")
    } else {
      setTitle(doc.title)
      setContent(doc.content)
      setKind(doc.doc_kind)
    }
  }

  const handleSave = async () => {
    if (!title.trim()) {
      Alert.alert("请输入文档标题")
      return
    }
    setSaving(true)
    try {
      if (editing === "new") {
        await api.createDoc({ title: title.trim(), content, doc_kind: kind })
      } else if (editing) {
        await api.updateDoc(editing.id, {
          title: title.trim(),
          content,
          doc_kind: kind,
          mode: "replace",
        })
      }
      setEditing(null)
      await load()
    } catch (err) {
      Alert.alert("保存失败", err instanceof Error ? err.message : "请重试")
    } finally {
      setSaving(false)
    }
  }

  const handleWatchUrl = async () => {
    if (!watchUrlInput.trim()) {
      Alert.alert("请粘贴链接", "支持 B 站视频/UP 主主页、抖音分享口令或 YouTube/TikTok 链接。")
      return
    }
    setWatching(true)
    try {
      const res = await api.watchUrlAndSummarize({
        url: watchUrlInput.trim(),
        focus_prompt: watchFocus.trim() || undefined,
        max_videos: Number(watchCount),
        save_to_library: true,
      })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setWatchOpen(false)
      setWatchUrlInput("")
      setWatchFocus("")
      await load()
      if (res.saved_doc) {
        openEditor(res.saved_doc)
      }
      Alert.alert("深度拉片完成", `已完整观看 ${res.watched_videos.length} 条视频（${res.platform}），完整总结已存入「资料心法」。`)
    } catch (err) {
      Alert.alert("观看拆解失败", err instanceof Error ? err.message : "请检查链接与网络")
    } finally {
      setWatching(false)
    }
  }

  return (
    <View style={styles.root}>
      <View style={styles.topBar}>
        <Text style={styles.metaTitle}>PERSONAL DOCS · {docs.length}</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <AuiButton label="AI 看链接" variant="secondary" size="sm" onPress={() => setWatchOpen(true)} />
          <AuiButton label="+ 新建" variant="primary" size="sm" onPress={() => openEditor("new")} />
        </View>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={aui.fg} />
        </View>
      ) : (
        <FlatList
          data={docs}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={aui.fg}
              onRefresh={() => {
                setRefreshing(true)
                void load()
              }}
            />
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>个人资料库还是空的</Text>
              <Text style={styles.emptyText}>
                把你的「四维人格心法」或 30 秒口播稿存进来，外出随时改稿、一键送进提词器开拍。
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              onPress={() => openEditor(item)}
            >
              <View style={styles.rowTop}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {item.title}
                </Text>
                <AuiBadge label={KIND_LABELS[item.doc_kind] ?? "资料"} />
              </View>
              <Text style={styles.preview} numberOfLines={2}>
                {item.content || "（空白文档）"}
              </Text>
              <View style={styles.rowActions}>
                <AuiButton
                  label="送入提词器开拍"
                  variant="secondary"
                  size="sm"
                  onPress={() => onSendToTeleprompter(item.title, item.content)}
                />
              </View>
            </Pressable>
          )}
        />
      )}

      <Modal visible={Boolean(editing)} animationType="slide" onRequestClose={() => setEditing(null)}>
        <View style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <AuiButton label="取消" variant="ghost" size="sm" onPress={() => setEditing(null)} />
            <Text style={styles.modalTitle}>{editing === "new" ? "新建文档" : "编辑文档"}</Text>
            <AuiButton
              label="保存"
              variant="primary"
              size="sm"
              loading={saving}
              onPress={() => void handleSave()}
            />
          </View>

          <View style={styles.modalBody}>
            <AuiSegmented<LibraryDocKind>
              value={kind}
              onChange={setKind}
              options={[
                { value: "playbook", label: KIND_LABELS.playbook },
                { value: "topics", label: KIND_LABELS.topics },
                { value: "intel", label: KIND_LABELS.intel },
                { value: "note", label: KIND_LABELS.note },
              ]}
            />

            <AuiField
              label="标题"
              value={title}
              onChangeText={setTitle}
              placeholder="例如：四维人格运营心法"
            />
            <AuiField
              label="Markdown 正文"
              value={content}
              onChangeText={setContent}
              multiline
              style={styles.editor}
              placeholder="用 Markdown 编写心法、30 秒脚本或趋势笔记..."
            />
          </View>
        </View>
      </Modal>

      <Modal visible={watchOpen} animationType="slide" onRequestClose={() => setWatchOpen(false)}>
        <View style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <AuiButton label="取消" variant="ghost" size="sm" onPress={() => setWatchOpen(false)} />
            <Text style={styles.modalTitle}>AI 完整看视频 / 拆博主</Text>
            <AuiButton
              label={watching ? "观看中" : "开始拆解"}
              variant="primary"
              size="sm"
              loading={watching}
              onPress={() => void handleWatchUrl()}
            />
          </View>
          <View style={styles.modalBody}>
            <AuiField
              label="视频或博主主页链接（可直接贴抖音/B站分享口令）"
              value={watchUrlInput}
              onChangeText={setWatchUrlInput}
              multiline
              style={{ minHeight: 84 }}
              placeholder="粘贴 B 站 BV 链接 / UP 主主页 / 抖音整段分享文本 / YouTube 链接..."
            />
            <AuiField
              label="重点关注方向（可选）"
              value={watchFocus}
              onChangeText={setWatchFocus}
              placeholder="例如：前 3 秒钩子、剪辑节奏、评论区争议点"
            />
            <AuiSegmented<"1" | "3" | "5">
              value={watchCount}
              onChange={setWatchCount}
              options={[
                { value: "1", label: "看 1 条" },
                { value: "3", label: "主页看 3 条" },
                { value: "5", label: "主页看 5 条" },
              ]}
            />
          </View>
        </View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: aui.bg },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
  },
  metaTitle: { color: aui.fgMeta, fontSize: 11, fontWeight: "600", letterSpacing: 0.8 },
  list: { paddingHorizontal: 16, paddingBottom: 24 },
  empty: { paddingTop: 88, alignItems: "center", gap: 6, paddingHorizontal: 24 },
  emptyTitle: { color: aui.fg, fontSize: 15, fontWeight: "600" },
  emptyText: { color: aui.fgMuted, fontSize: 13, textAlign: "center", lineHeight: 20 },
  row: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
    gap: 8,
  },
  rowPressed: { backgroundColor: aui.accentHover },
  rowTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowTitle: { color: aui.fg, fontSize: 14, fontWeight: "600", flex: 1 },
  preview: { color: aui.fgMuted, fontSize: 13, lineHeight: 19 },
  rowActions: { flexDirection: "row", justifyContent: "flex-end", paddingTop: 2 },
  modalRoot: { flex: 1, backgroundColor: aui.bg, paddingTop: 48 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
  },
  modalTitle: { color: aui.fg, fontSize: 15, fontWeight: "600" },
  modalBody: { flex: 1, padding: 16, gap: 14 },
  editor: { flex: 1, minHeight: 280, lineHeight: 22 },
})
