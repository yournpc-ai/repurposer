import React, { useState } from "react"
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"

import { AuiButton, AuiField, AuiSegmented } from "../components/AuiPrimitives"
import { RookieApiClient } from "../lib/api"
import { saveApiBaseUrl, saveSession, type StoredUser } from "../lib/storage"
import { aui } from "../lib/theme"

interface LoginScreenProps {
  initialBaseUrl: string
  onLoggedIn: (baseUrl: string, token: string, user: StoredUser) => void
}

export function LoginScreen({ initialBaseUrl, onLoggedIn }: LoginScreenProps) {
  const [baseUrl, setBaseUrl] = useState(initialBaseUrl)
  const [mode, setMode] = useState<"email" | "token">("email")
  const [email, setEmail] = useState("")
  const [code, setCode] = useState("")
  const [codeSent, setCodeSent] = useState(false)
  const [manualToken, setManualToken] = useState("")
  const [busy, setBusy] = useState(false)

  const handleSendCode = async () => {
    if (!email.trim()) {
      Alert.alert("请输入邮箱")
      return
    }
    setBusy(true)
    try {
      const cleanUrl = await saveApiBaseUrl(baseUrl)
      const client = new RookieApiClient(cleanUrl)
      await client.sendCode(email.trim())
      setCodeSent(true)
      Alert.alert("验证码已发送", "请查收邮箱中的 6 位登录验证码。")
    } catch (err) {
      const msg = err instanceof Error ? err.message : "请检查服务器地址与网络"
      Alert.alert("发送失败", `目标：${baseUrl}\n原因：${msg}`)
    } finally {
      setBusy(false)
    }
  }

  const handleVerify = async () => {
    setBusy(true)
    try {
      const cleanUrl = await saveApiBaseUrl(baseUrl)
      if (mode === "token") {
        const tok = manualToken.trim()
        if (!tok) {
          Alert.alert("请粘贴 API Key 或访问令牌")
          return
        }
        const client = new RookieApiClient(cleanUrl, tok)
        const user = await client.getProfile()
        await saveSession(tok, user)
        onLoggedIn(cleanUrl, tok, user)
        return
      }
      if (!email.trim() || !code.trim()) {
        Alert.alert("请输入邮箱和验证码")
        return
      }
      const client = new RookieApiClient(cleanUrl)
      const res = await client.verifyCode(email.trim(), code.trim())
      await saveSession(res.token, res.user)
      onLoggedIn(cleanUrl, res.token, res.user)
    } catch (err) {
      Alert.alert("登录失败", err instanceof Error ? err.message : "验证失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.brand}>ROOKIE MOBILE</Text>
        <Text style={styles.title}>随时随地录口播、改心法、发社媒</Text>
        <Text style={styles.subtitle}>
          多端独立会话，登录手机端不会让桌面端或 Web 下线。
        </Text>

        <AuiField
          label="Rookie 服务器地址"
          hint="线上域名或局域网 IP"
          value={baseUrl}
          onChangeText={setBaseUrl}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="https://rookie.neuronworks.co.uk"
        />

        <AuiSegmented<"email" | "token">
          value={mode}
          onChange={setMode}
          options={[
            { value: "email", label: "邮箱验证码" },
            { value: "token", label: "API Key 直连" },
          ]}
        />

        {mode === "email" ? (
          <>
            <View style={styles.inlineRow}>
              <View style={{ flex: 1 }}>
                <AuiField
                  label="邮箱"
                  value={email}
                  onChangeText={setEmail}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  placeholder="you@example.com"
                />
              </View>
              <AuiButton
                label={codeSent ? "重发" : "发验证码"}
                variant="secondary"
                disabled={busy}
                onPress={() => void handleSendCode()}
                style={styles.sendBtn}
              />
            </View>
            <AuiField
              label="验证码"
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              placeholder="6 位数字验证码"
            />
          </>
        ) : (
          <AuiField
            label="Rookie API Key"
            value={manualToken}
            onChangeText={setManualToken}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            placeholder="rookie_..."
          />
        )}

        <AuiButton
          label="连接并登录"
          variant="primary"
          loading={busy}
          onPress={() => void handleVerify()}
          style={{ marginTop: 6 }}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: aui.bg },
  container: { padding: 24, paddingTop: 72, gap: 16 },
  brand: { color: aui.fgMeta, fontSize: 11, fontWeight: "700", letterSpacing: 1.6 },
  title: { color: aui.fg, fontSize: 22, fontWeight: "600", lineHeight: 30, letterSpacing: -0.3 },
  subtitle: { color: aui.fgMuted, fontSize: 13.5, lineHeight: 20, marginBottom: 4 },
  inlineRow: { flexDirection: "row", gap: 8, alignItems: "flex-end" },
  sendBtn: { height: 42 },
})
