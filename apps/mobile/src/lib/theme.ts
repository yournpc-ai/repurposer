/**
 * AffectUI Clean dark tokens mirrored 1:1 from apps/web/src/styles.css (.dark):
 * page #0e0e10 → inset #111113 → background #141416 → card #1b1b1e → muted #212124
 */
export const aui = {
  // Surface ladder
  page: "#0E0E10",
  inset: "#111113",
  bg: "#141416",
  card: "#1B1B1E",
  secondary: "#1D1D20",
  muted: "#212124",

  // Hairlines & borders
  borderSubtle: "rgba(255, 255, 255, 0.08)",
  borderStrong: "rgba(255, 255, 255, 0.16)",
  accentHover: "rgba(255, 255, 255, 0.08)",

  // 3-tier ink hierarchy
  fg: "rgba(255, 255, 255, 0.90)",
  fgMuted: "rgba(255, 255, 255, 0.62)",
  fgMeta: "rgba(255, 255, 255, 0.45)",

  // Monochrome primary + restrained semantic anchors
  primary: "#F4F4F5",
  onPrimary: "#111113",
  danger: "#E07A6D",
  dangerSoft: "rgba(224, 122, 109, 0.12)",
  warning: "#FFCE80",
  warningSoft: "rgba(255, 206, 128, 0.12)",
  success: "#D4D4D8",
  successSoft: "rgba(255, 255, 255, 0.09)",

  // Media scrim (camera overlays)
  mediaScrim: "rgba(14, 14, 16, 0.72)",
  mediaBorder: "rgba(255, 255, 255, 0.14)",

  // Radius scale (--aui-radius-sm/base/lg)
  radiusSm: 5,
  radius: 7,
  radiusLg: 10,
  radiusFull: 999,
} as const

// Backward-compatible alias
export const theme = aui
