import React, { useState } from "react"
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { AuiBadge, AuiButton, AuiField } from "../components/AuiPrimitives"
import type { MobileAccountPreset } from "../lib/opsHelpers"
import type { StoredUser } from "../lib/storage"
import { aui } from "../lib/theme"

interface SettingsScreenProps {
  baseUrl: string
  user: StoredUser
  accounts: MobileAccountPreset[]
  activeAccountId: string
  onSelectAccount: (id: string) => void
  onUpdateAccount: (updated: MobileAccountPreset) => void
  onChangeBaseUrl: (next: string) => Promise<void>
  onLogout: () => Promise<void>
}

export function SettingsScreen({
  baseUrl,
  user,
  accounts,
  activeAccountId,
  onSelectAccount,
  onUpdateAccount,
  onChangeBaseUrl,
  onLogout,
}: SettingsScreenProps) {
  const [urlDraft, setUrlDraft] = useState(baseUrl)
  const active = accounts.find((a) => a.id === activeAccountId) ?? accounts[0]!
  const [bannedDraft, setBannedDraft] = useState(active.bannedWords.join(", "))
  const [tagsDraft, setTagsDraft] = useState(active.defaultTags.join(", "))

  const handleSelect = (acct: MobileAccountPreset) => {
    onSelectAccount(acct.id)
    setBannedDraft(acct.bannedWords.join(", "))
    setTagsDraft(acct.defaultTags.join(", "))
  }

  const handleSaveAccountRules = () => {
    onUpdateAccount({
      ...active,
      bannedWords: bannedDraft
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      defaultTags: tagsDraft
        .split(/[,，\s]+/)
        .map((s) => s.replace(/^#+/, "").trim())
        .filter(Boolean),
    })
    Alert.alert("已保存账号规则", `已更新「${active.name}」的标签与禁词护栏。`)
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.container}>
      <Text style={styles.metaTitle}>ACCOUNT PROFILES</Text>
      <View style={styles.flatList}>
        {accounts.map((acct) => {
          const isSelected = acct.id === active.id
          return (
            <Pressable
              key={acct.id}
              style={[styles.profileRow, isSelected && styles.profileRowActive]}
              onPress={() => handleSelect(acct)}
            >
              <View style={styles.profileRowBody}>
                <Text style={styles.accountName}>{acct.name}</Text>
                <Text style={styles.accountNiche}>{acct.niche}</Text>
              </View>
              {isSelected ? <AuiBadge label="当前" /> : null}
            </Pressable>
          )
        })}
      </View>

      <View style={styles.section}>
        <AuiField
          label="当前账号默认标签"
          value={tagsDraft}
          onChangeText={setTagsDraft}
          placeholder="逗号分隔"
        />

        <AuiField
          label="当前账号禁词护栏"
          hint="逗号分隔 · 发帖实时拦截"
          value={bannedDraft}
          onChangeText={setBannedDraft}
          multiline
        />

        <AuiButton label="保存当前账号规则" variant="primary" onPress={handleSaveAccountRules} />
      </View>

      <View style={styles.divider} />

      <View style={styles.section}>
        <Text style={styles.metaTitle}>CONNECTION · {user.email}</Text>
        <AuiField
          label="Rookie API 地址"
          value={urlDraft}
          onChangeText={setUrlDraft}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <AuiButton
          label="更新服务器地址"
          variant="secondary"
          onPress={() =>
            void onChangeBaseUrl(urlDraft).then(() => Alert.alert("已更新服务器地址"))
          }
        />
        <AuiButton
          label="退出登录"
          variant="danger"
          onPress={() =>
            Alert.alert("退出登录", "确定退出当前 Rookie 账号吗？（不会影响桌面端和 Web）", [
              { text: "取消", style: "cancel" },
              { text: "退出", style: "destructive", onPress: () => void onLogout() },
            ])
          }
        />
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: aui.bg },
  container: { padding: 16, gap: 14, paddingBottom: 48 },
  metaTitle: { color: aui.fgMeta, fontSize: 11, fontWeight: "600", letterSpacing: 0.8 },
  flatList: {
    borderTopWidth: 1,
    borderTopColor: aui.borderSubtle,
  },
  profileRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: aui.borderSubtle,
  },
  profileRowActive: { backgroundColor: aui.card, borderRadius: aui.radius },
  profileRowBody: { flex: 1, gap: 3 },
  accountName: { color: aui.fg, fontSize: 14, fontWeight: "600" },
  accountNiche: { color: aui.fgMuted, fontSize: 12 },
  section: { gap: 12 },
  divider: { height: 1, backgroundColor: aui.borderSubtle, marginVertical: 4 },
})
