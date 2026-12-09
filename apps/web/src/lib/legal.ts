/**
 * Legal document configuration & route constants.
 *
 * Replace the three placeholder values below (or set the corresponding VITE_*
 * build-time environment variables) before public launch.
 */

function envString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export const LEGAL_ROUTES = {
  terms: "/terms",
  privacy: "/privacy",
} as const

export const LEGAL_CONFIG = {
  brandName: "Rookie",
  /** Placeholder — set VITE_OPERATOR_NAME or edit here once entity is finalized. */
  operatorNameEn: envString(import.meta.env.VITE_OPERATOR_NAME) || "[Operator / Company Legal Name]",
  operatorNameZh: envString(import.meta.env.VITE_OPERATOR_NAME_ZH) || envString(import.meta.env.VITE_OPERATOR_NAME) || "[运营主体 / 公司法定名称]",
  /** Placeholder — set VITE_PUBLIC_DOMAIN or falls back to current origin at runtime. */
  domain: envString(import.meta.env.VITE_PUBLIC_DOMAIN) || "[https://your-domain.com]",
  /** Placeholder — set VITE_SUPPORT_EMAIL or edit here once inbox is finalized. */
  supportEmail: envString(import.meta.env.VITE_SUPPORT_EMAIL) || "[support@your-domain.com]",
  /** Placeholder — set VITE_LEGAL_JURISDICTION once governing law is finalized. */
  jurisdictionEn: envString(import.meta.env.VITE_LEGAL_JURISDICTION) || "[Applicable Jurisdiction]",
  jurisdictionZh: envString(import.meta.env.VITE_LEGAL_JURISDICTION_ZH) || envString(import.meta.env.VITE_LEGAL_JURISDICTION) || "[适用法律管辖地]",
  lastUpdated: "2026-12-09",
} as const

export function resolvedLegalDomain(): string {
  if (!LEGAL_CONFIG.domain.startsWith("[")) return LEGAL_CONFIG.domain
  if (typeof window !== "undefined" && window.location?.origin && !window.location.origin.includes("localhost")) {
    return window.location.origin
  }
  return LEGAL_CONFIG.domain
}
