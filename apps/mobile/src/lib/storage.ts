import * as SecureStore from "expo-secure-store"
import {
  DEFAULT_ACCOUNT_PRESETS,
  normalizeBaseUrl,
  type MobileAccountPreset,
} from "./opsHelpers"

const KEY_API_BASE = "rookie.api_base_url"
const KEY_TOKEN = "rookie.auth_token"
const KEY_USER = "rookie.auth_user"
const KEY_ACCOUNTS = "rookie.account_presets"
const KEY_ACTIVE_ACCOUNT = "rookie.active_account_id"

export const DEFAULT_API_BASE_URL = normalizeBaseUrl(
  process.env.EXPO_PUBLIC_API_BASE_URL || "https://rookie.neuronworks.co.uk",
)

export interface StoredUser {
  id: string
  email: string
  name: string | null
}

export async function loadApiBaseUrl(): Promise<string> {
  const saved = await SecureStore.getItemAsync(KEY_API_BASE)
  if (!saved || saved === "http://192.168.1.2:8000") {
    return DEFAULT_API_BASE_URL
  }
  return normalizeBaseUrl(saved)
}

export async function saveApiBaseUrl(url: string): Promise<string> {
  const clean = normalizeBaseUrl(url)
  await SecureStore.setItemAsync(KEY_API_BASE, clean)
  return clean
}

export async function loadSession(): Promise<{ token: string; user: StoredUser } | null> {
  const token = await SecureStore.getItemAsync(KEY_TOKEN)
  const rawUser = await SecureStore.getItemAsync(KEY_USER)
  if (!token || !rawUser) return null
  try {
    return { token, user: JSON.parse(rawUser) as StoredUser }
  } catch {
    return null
  }
}

export async function saveSession(token: string, user: StoredUser): Promise<void> {
  await SecureStore.setItemAsync(KEY_TOKEN, token)
  await SecureStore.setItemAsync(KEY_USER, JSON.stringify(user))
}

export async function clearSession(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_TOKEN)
  await SecureStore.deleteItemAsync(KEY_USER)
}

export async function loadAccounts(): Promise<{
  accounts: MobileAccountPreset[]
  activeId: string
}> {
  const raw = await SecureStore.getItemAsync(KEY_ACCOUNTS)
  const activeId = (await SecureStore.getItemAsync(KEY_ACTIVE_ACCOUNT)) || DEFAULT_ACCOUNT_PRESETS[0]!.id
  if (!raw) {
    return { accounts: DEFAULT_ACCOUNT_PRESETS, activeId }
  }
  try {
    const parsed = JSON.parse(raw) as MobileAccountPreset[]
    if (Array.isArray(parsed) && parsed.length > 0) {
      return { accounts: parsed, activeId }
    }
  } catch {
    // fallback to defaults
  }
  return { accounts: DEFAULT_ACCOUNT_PRESETS, activeId }
}

export async function saveAccounts(accounts: MobileAccountPreset[], activeId: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_ACCOUNTS, JSON.stringify(accounts))
  await SecureStore.setItemAsync(KEY_ACTIVE_ACCOUNT, activeId)
}
