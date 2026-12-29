import React from "react"
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View,
  type ViewStyle,
} from "react-native"
import * as Haptics from "expo-haptics"
import { aui } from "../lib/theme"

export interface AuiButtonProps {
  label: string
  variant?: "primary" | "secondary" | "ghost" | "danger"
  size?: "sm" | "md"
  loading?: boolean
  disabled?: boolean
  onPress: () => void
  style?: ViewStyle
}

export function AuiButton({
  label,
  variant = "secondary",
  size = "md",
  loading = false,
  disabled = false,
  onPress,
  style,
}: AuiButtonProps) {
  const isDisabled = disabled || loading
  return (
    <Pressable
      disabled={isDisabled}
      onPress={() => {
        void Haptics.selectionAsync()
        onPress()
      }}
      style={({ pressed }) => [
        styles.btnBase,
        size === "sm" ? styles.btnSm : styles.btnMd,
        variant === "primary" && styles.btnPrimary,
        variant === "secondary" && styles.btnSecondary,
        variant === "ghost" && styles.btnGhost,
        variant === "danger" && styles.btnDanger,
        pressed && !isDisabled && styles.btnPressed,
        isDisabled && styles.btnDisabled,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          size="small"
          color={variant === "primary" ? aui.onPrimary : aui.fg}
        />
      ) : (
        <Text
          numberOfLines={1}
          style={[
            styles.btnText,
            size === "sm" && styles.btnTextSm,
            variant === "primary" && styles.btnTextPrimary,
            variant === "ghost" && styles.btnTextMuted,
            variant === "danger" && styles.btnTextDanger,
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  )
}

export function AuiSegmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (next: T) => void
}) {
  return (
    <View style={styles.segTrack}>
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <Pressable
            key={opt.value}
            onPress={() => {
              if (!active) {
                void Haptics.selectionAsync()
                onChange(opt.value)
              }
            }}
            style={[styles.segItem, active && styles.segItemActive]}
          >
            <Text style={[styles.segText, active && styles.segTextActive]} numberOfLines={1}>
              {opt.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

export function AuiField({
  label,
  hint,
  multiline,
  style,
  ...rest
}: TextInputProps & { label: string; hint?: string }) {
  return (
    <View style={styles.fieldWrap}>
      <View style={styles.fieldHeader}>
        <Text style={styles.fieldLabel}>{label}</Text>
        {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
      </View>
      <TextInput
        placeholderTextColor={aui.fgMeta}
        multiline={multiline}
        textAlignVertical={multiline ? "top" : "center"}
        style={[styles.input, multiline && styles.textArea, style]}
        {...rest}
      />
    </View>
  )
}

export function AuiCallout({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "danger" | "warning"
  children: React.ReactNode
}) {
  return (
    <View
      style={[
        styles.callout,
        tone === "danger" && styles.calloutDanger,
        tone === "warning" && styles.calloutWarning,
      ]}
    >
      {children}
    </View>
  )
}

export function AuiBadge({
  label,
  tone = "neutral",
}: {
  label: string
  tone?: "neutral" | "warning" | "solid" | "muted"
}) {
  return (
    <View
      style={[
        styles.badge,
        tone === "warning" && styles.badgeWarning,
        tone === "solid" && styles.badgeSolid,
        tone === "muted" && styles.badgeMuted,
      ]}
    >
      <Text
        style={[
          styles.badgeText,
          tone === "warning" && styles.badgeTextWarning,
          tone === "solid" && styles.badgeTextSolid,
        ]}
      >
        {label}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  btnBase: {
    borderRadius: aui.radius,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
  },
  btnMd: { minHeight: 42, paddingHorizontal: 16, paddingVertical: 10 },
  btnSm: { minHeight: 32, paddingHorizontal: 11, paddingVertical: 6 },
  btnPrimary: { backgroundColor: aui.primary },
  btnSecondary: {
    backgroundColor: aui.secondary,
    borderWidth: 1,
    borderColor: aui.borderSubtle,
  },
  btnGhost: { backgroundColor: "transparent" },
  btnDanger: {
    backgroundColor: aui.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(224,122,109,0.28)",
  },
  btnPressed: { opacity: 0.78, transform: [{ scale: 0.985 }] },
  btnDisabled: { opacity: 0.45 },
  btnText: { color: aui.fg, fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1 },
  btnTextSm: { fontSize: 12 },
  btnTextPrimary: { color: aui.onPrimary, fontWeight: "600" },
  btnTextMuted: { color: aui.fgMuted, fontWeight: "500" },
  btnTextDanger: { color: aui.danger },

  segTrack: {
    flexDirection: "row",
    backgroundColor: aui.inset,
    borderRadius: aui.radius,
    padding: 3,
    borderWidth: 1,
    borderColor: aui.borderSubtle,
  },
  segItem: {
    flex: 1,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: aui.radiusSm,
    alignItems: "center",
  },
  segItemActive: { backgroundColor: aui.muted },
  segText: { color: aui.fgMuted, fontSize: 12, fontWeight: "500" },
  segTextActive: { color: aui.fg, fontWeight: "600" },

  fieldWrap: { gap: 6 },
  fieldHeader: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
  },
  fieldLabel: { color: aui.fgMuted, fontSize: 12, fontWeight: "500" },
  fieldHint: { color: aui.fgMeta, fontSize: 11, fontVariant: ["tabular-nums"] },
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
  textArea: { minHeight: 92, lineHeight: 20 },

  callout: {
    borderLeftWidth: 2,
    borderLeftColor: aui.borderStrong,
    paddingLeft: 12,
    paddingVertical: 2,
    gap: 4,
  },
  calloutDanger: { borderLeftColor: aui.danger },
  calloutWarning: { borderLeftColor: aui.warning },

  badge: {
    backgroundColor: aui.muted,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: aui.radiusSm,
  },
  badgeWarning: { backgroundColor: aui.warningSoft },
  badgeSolid: { backgroundColor: aui.primary },
  badgeMuted: { backgroundColor: aui.inset, borderWidth: 1, borderColor: aui.borderSubtle },
  badgeText: { color: aui.fgMuted, fontSize: 11, fontWeight: "500" },
  badgeTextWarning: { color: aui.warning },
  badgeTextSolid: { color: aui.onPrimary, fontWeight: "600" },
})
