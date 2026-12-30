"use client"

import { useCallback, useEffect, useState } from "react"
import { ArrowRight, Gem, Plus } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"

import { useAuth } from "@/lib/auth-context"
import { Button } from "@/components/ui/button-clean"
import { Popover } from "@/components/ui/popover-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { apiFetch, WALLET_REFRESH_EVENT } from "@/lib/api"
import { useSettingsDialog } from "@/components/settings/settings-dialog-context"
import {
  formatCredits,
  TransactionRow,
  type WalletTransaction,
} from "@/components/credits/tx-row"

interface WalletState {
  balance: number
  held: number
}

/** Studio balance and recent ledger entries. Opening the popover refreshes both. */
export function CreditsPill({ refreshKey }: { refreshKey: string }) {
  const { t, i18n } = useTranslation()
  const { isAuthenticated } = useAuth()
  const { openSettings, openCreditTopup } = useSettingsDialog()
  const [wallet, setWallet] = useState<WalletState | null>(null)
  const [walletLoading, setWalletLoading] = useState(true)
  const [items, setItems] = useState<WalletTransaction[] | null>(null)
  const [open, setOpen] = useState(false)

  const fetchWallet = useCallback(async () => {
    try {
      const res = await apiFetch("/api/v1/wallet", { toast: false })
      if (!res.ok) return
      setWallet((await res.json()) as WalletState)
    } catch {
      /* silent — the pill keeps its last value (or "—") */
    } finally {
      setWalletLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!isAuthenticated) return
    void fetchWallet()
    window.addEventListener(WALLET_REFRESH_EVENT, fetchWallet)
    return () => window.removeEventListener(WALLET_REFRESH_EVENT, fetchWallet)
  }, [isAuthenticated, fetchWallet, refreshKey])

  // Every open refetches BOTH endpoints — the ledger is the truth, never a
  // cached snapshot. Three rows: the popover is a preview, the full ledger
  // is the settings section's seat.
  useEffect(() => {
    if (!open || !isAuthenticated) return
    void fetchWallet()
    let cancelled = false
    void (async () => {
      try {
        const res = await apiFetch("/api/v1/wallet/transactions?limit=3", {
          toast: false,
        })
        if (!res.ok) return
        const data = (await res.json()) as { items: WalletTransaction[] }
        if (!cancelled) setItems(data.items)
      } catch {
        /* silent — the list keeps its last value */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, isAuthenticated, fetchWallet])

  if (!isAuthenticated) return null

  const openHistory = () => {
    setOpen(false)
    openSettings("credits")
  }

  return (
    <div className="relative">
      <Button
        variant="ghost"
        aria-label={t("common.credits")}
        aria-haspopup="dialog"
        aria-expanded={open}
        icon={<Gem className="size-4" />}
        onClick={() => setOpen(!open)}
      >
        {wallet ? formatCredits(wallet.balance, i18n.language) : "—"}
      </Button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        aria-label={t("common.credits")}
        align="end"
        width={280}
        focusOnOpen={false}
      >
        <div className="space-y-3">
          {/* Scheme A: inset balance card + full-width primary CTA */}
          <div className="space-y-2.5 rounded-lg bg-muted p-3">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">
                {t("credits.available")}
              </p>
              <div className="mt-1 flex flex-wrap items-baseline gap-2">
                {wallet === null && walletLoading ? (
                  <Loading label={t("common.loading")}>
                    <Skeleton width={92} height={32} radius={6} />
                  </Loading>
                ) : (
                  <p className="break-words text-[26px] leading-8 font-semibold tracking-tight tabular-nums text-foreground">
                    {wallet ? formatCredits(wallet.balance, i18n.language) : "—"}
                  </p>
                )}
                {wallet != null && wallet.held > 0 && (
                  <span className="rounded bg-card px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                    {t("credits.heldInline", {
                      count: formatCredits(wallet.held, i18n.language),
                    })}
                  </span>
                )}
              </div>
              {wallet != null && wallet.balance < 0 && (
                <p className="mt-1.5 text-xs leading-snug text-muted-foreground">
                  {t("credits.negativeNote")}
                </p>
              )}
            </div>

            <Button
              type="button"
              variant="primary"
              size="md"
              icon={<Plus className="size-3.5" />}
              className="h-9 w-full rounded-md text-xs"
              onClick={() => {
                setOpen(false)
                openCreditTopup()
              }}
            >
              {t("credits.buyTitle")}
            </Button>
          </div>

          <section className="space-y-1.5">
            <div className="flex items-center justify-between px-1.5">
              <h3 className="text-xs font-medium text-muted-foreground">
                {t("credits.recent")}
              </h3>
              <button
                type="button"
                onClick={openHistory}
                className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/75"
              >
                <span>{t("credits.viewAll")}</span>
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>

            <div>
              {items === null ? (
                <Loading label={t("common.loading")} className="space-y-1">
                  {[0, 1, 2].map((idx) => (
                    <div key={idx} className="flex items-center gap-2.5 px-1.5 py-2">
                      <Skeleton height={28} width={28} radius={6} />
                      <div className="flex-1 space-y-1.5">
                        <Skeleton line height={12} width="55%" />
                        <Skeleton line height={10} width="35%" />
                      </div>
                      <Skeleton line height={12} width={40} />
                    </div>
                  ))}
                </Loading>
              ) : items.length === 0 ? (
                <p className="px-1.5 py-4 text-center text-xs text-muted-foreground">
                  {t("credits.tx.empty")}
                </p>
              ) : (
                items.map((item) => (
                  <TransactionRow
                    key={item.id}
                    item={item}
                    onClick={openHistory}
                  />
                ))
              )}
            </div>
          </section>
        </div>
      </Popover>
    </div>
  )
}
