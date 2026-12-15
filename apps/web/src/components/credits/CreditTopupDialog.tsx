"use client"

import { useEffect, useState } from "react"
import { Trans, useTranslation } from "react-i18next"

import { CreditPackagePicker } from "@/components/credits/CreditPackagePicker"
import { formatCredits } from "@/components/credits/tx-row"
import { LEGAL_LINKS } from "@/components/landing/content"
import { Dialog } from "@/components/ui/dialog-clean"
import { Lock } from "@/components/ui/icons"
import { apiFetch, WALLET_REFRESH_EVENT } from "@/lib/api"
import type { CreditTopupRequest } from "@/lib/credits"

/** A short purchase path opened at the spend point. Checkout returns to the
 * originating route and confirms in place; Settings → Credits stays optional. */
export function CreditTopupDialog({
  open,
  shortfall,
  onClose,
}: {
  open: boolean
  shortfall: CreditTopupRequest | null
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const [balance, setBalance] = useState<number | null>(null)

  useEffect(() => {
    if (!open || shortfall) return
    let cancelled = false
    const loadBalance = async () => {
      try {
        const res = await apiFetch("/api/v1/wallet", { toast: false })
        if (!res.ok) return
        const data = (await res.json()) as { balance?: number }
        if (!cancelled && typeof data.balance === "number") {
          setBalance(data.balance)
        }
      } catch {
        /* silent — balance subtitle stays omitted on transient network failure */
      }
    }
    void loadBalance()
    window.addEventListener(WALLET_REFRESH_EVENT, loadBalance)
    return () => {
      cancelled = true
      window.removeEventListener(WALLET_REFRESH_EVENT, loadBalance)
    }
  }, [open, shortfall])

  const description = shortfall
    ? t("credits.insufficient", {
        balance: formatCredits(shortfall.balance, i18n.language),
        required: formatCredits(shortfall.required, i18n.language),
      })
    : balance !== null
      ? t("credits.currentBalance", {
          balance: formatCredits(balance, i18n.language),
        })
      : undefined

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      width={440}
      title={t("credits.buyTitle")}
      closeLabel={t("common.close")}
      description={description}
    >
      {open && (
        <div className="pt-2.5 pb-0.5">
          <CreditPackagePicker shortfall={shortfall} onCancel={onClose} />
          <div className="mt-4 space-y-1.5 text-center">
            <p className="inline-flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <Lock className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t("credits.trustLine")}</span>
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              <Trans
                i18nKey="credits.legalNotice"
                components={{
                  terms: (
                    <a
                      href={LEGAL_LINKS.terms}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 transition-colors hover:text-foreground"
                    />
                  ),
                  privacy: (
                    <a
                      href={LEGAL_LINKS.privacy}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 transition-colors hover:text-foreground"
                    />
                  ),
                }}
              />
            </p>
          </div>
        </div>
      )}
    </Dialog>
  )
}
