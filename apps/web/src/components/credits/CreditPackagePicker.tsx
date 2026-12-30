"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Info } from "@/components/ui/icons"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button-clean"
import { Loading, Skeleton } from "@/components/ui/skeleton-clean"
import { TextField } from "@/components/ui/text-field-clean"
import { Tooltip } from "@/components/ui/tooltip-clean"
import { useSettingsDialog } from "@/components/settings/settings-dialog-context"
import { formatCredits } from "@/components/credits/tx-row"
import type { CreditTopupRequest } from "@/lib/credits"
import {
  buildCheckoutReturnPath,
  createCheckoutSession,
  estimateTopupVideos,
  fetchCreditPackages,
  formatCurrencySymbol,
  formatMoneyCompact,
  parseAmountMinor,
  pickInitialTopup,
  type CreditPackageCatalog,
} from "@/lib/payments"
import { cn } from "@/lib/utils"

/** AffectUI Clean value morph + comfortable currency-prefix breathing room. */
const topupMotionCss = /* css */ `
@keyframes ui-topup-val {
  from {
    opacity: 0;
    filter: blur(2px);
    transform: translateY(2px);
  }
}
.ui-topup-val {
  animation: ui-topup-val 220ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.ui-topup-field .ui-tfc__box {
  height: 44px;
  border-radius: 8px;
}
.ui-topup-field .ui-tfc__affix[data-side="start"] {
  margin-inline-end: 2px;
}
.ui-topup-field .ui-tfc__affix[data-side="end"] {
  margin-inline-start: 0;
  font-size: 12px;
  letter-spacing: 0.04em;
}
@media (prefers-reduced-motion: reduce) {
  .ui-topup-val {
    animation: none;
  }
}
`

/** The only amount-selection and Checkout-start component, hosted solely by
 * the top-up dialog. Presets stay mutually exclusive with the custom input;
 * typing a custom amount clears presets and reveals the live credit summary. */
export function CreditPackagePicker({
  shortfall = null,
}: {
  shortfall?: CreditTopupRequest | null
  onCancel?: () => void
}) {
  const { t, i18n } = useTranslation()
  const { settingsOpen } = useSettingsDialog()
  const amountInputId = useId()
  const [catalog, setCatalog] = useState<CreditPackageCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [amountInput, setAmountInput] = useState("")
  const [purchasing, setPurchasing] = useState(false)
  const redirectingRef = useRef(false)

  // Returning from Stripe via the browser Back button can restore this page from
  // bfcache while `purchasing` is still true; reset it on restore/focus so the
  // dialog never stays frozen on "Opening Stripe Checkout…".
  useEffect(() => {
    const resetAfterReturn = (event?: Event) => {
      const fromBfcache =
        typeof PageTransitionEvent !== "undefined" &&
        event instanceof PageTransitionEvent &&
        event.persisted
      if (!fromBfcache && !redirectingRef.current) return
      if (document.visibilityState === "hidden") return
      redirectingRef.current = false
      setPurchasing(false)
    }
    window.addEventListener("pageshow", resetAfterReturn)
    window.addEventListener("focus", resetAfterReturn)
    document.addEventListener("visibilitychange", resetAfterReturn)
    return () => {
      window.removeEventListener("pageshow", resetAfterReturn)
      window.removeEventListener("focus", resetAfterReturn)
      document.removeEventListener("visibilitychange", resetAfterReturn)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadFailed(false)
    void fetchCreditPackages()
      .then((next) => {
        if (cancelled) return
        setCatalog(next)
        const initial = pickInitialTopup(next, shortfall)
        setSelectedKey(initial.selectedKey)
        setAmountInput(initial.amountInput)
      })
      .catch(() => {
        if (cancelled) return
        setCatalog(null)
        setSelectedKey(null)
        setLoadFailed(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [reloadKey, shortfall])

  const packages = catalog?.items ?? []
  const policy = catalog?.custom ?? null
  const selected = packages.find((item) => item.key === selectedKey) ?? null
  const parsedCustomMinor = parseAmountMinor(amountInput)
  const amountMinor = selected ? selected.amount_minor : parsedCustomMinor
  const amountValid =
    amountMinor !== null &&
    (selected !== null ||
      (policy !== null &&
        amountMinor >= policy.min_amount_minor &&
        amountMinor <= policy.max_amount_minor))
  const credits =
    amountValid && amountMinor !== null
      ? (selected?.credits ??
        (policy !== null
          ? Math.floor((amountMinor * policy.credits_per_major) / 100)
          : null))
      : null

  const buy = async () => {
    if (amountMinor === null || !amountValid || purchasing) return
    setPurchasing(true)
    try {
      const returnPath = buildCheckoutReturnPath(
        window.location.pathname,
        window.location.search,
        settingsOpen ? "settings" : "inline",
      )
      const result = await createCheckoutSession({ amountMinor, returnPath })
      if (result) {
        redirectingRef.current = true
        window.location.assign(result.checkout_url)
        return
      }
    } catch {
      // apiFetch reports network/server failures through the global toast.
    }
    setPurchasing(false)
  }

  if (loading) {
    return (
      <Loading label={t("common.loading")} className="space-y-5">
        <div className="grid grid-cols-3 gap-2.5">
          <Skeleton height={66} radius={8} />
          <Skeleton height={66} radius={8} />
          <Skeleton height={66} radius={8} />
        </div>
        <Skeleton height={66} radius={8} />
        <Skeleton height={44} radius={8} />
      </Loading>
    )
  }

  if (loadFailed || !policy) {
    return (
      <div className="flex items-center gap-3 rounded-lg bg-muted px-3.5 py-2.5">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {t("credits.packagesLoadFailed")}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setReloadKey((value) => value + 1)}
        >
          {t("credits.retry")}
        </Button>
      </div>
    )
  }

  const inputCurrency = selected?.currency ?? policy.currency
  const minFormatted = formatMoneyCompact(
    policy.min_amount_minor,
    policy.currency,
    i18n.language,
  )
  const maxFormatted = formatMoneyCompact(
    policy.max_amount_minor,
    policy.currency,
    i18n.language,
  )
  const conversion = t("credits.conversion", {
    unit: formatMoneyCompact(100, policy.currency, i18n.language),
    credits: formatCredits(policy.credits_per_major, i18n.language),
  })
  const amountRangeShort = t("credits.amountRangeShort", {
    min: minFormatted,
    max: maxFormatted,
  })
  const amountRange = t("credits.amountRange", {
    min: minFormatted,
    max: maxFormatted,
  })
  const showAmountError = !selected && amountInput.trim().length > 0 && !amountValid
  const showCustomSummary = !selected && credits !== null
  const videoEstimate = credits !== null ? estimateTopupVideos(credits) : null
  const payLabel = purchasing
    ? t("credits.buying")
    : amountValid && amountMinor !== null
      ? t("credits.payAmount", {
          amount: formatMoneyCompact(amountMinor, inputCurrency, i18n.language),
        })
      : t("credits.pay")

  return (
    <div>
      <style href="ui-credit-topup" precedence="default">
        {topupMotionCss}
      </style>

      {packages.length > 0 && (
        <div
          className="grid grid-cols-3 gap-2.5"
          role="group"
          aria-label={t("credits.amount")}
        >
          {packages.map((item) => {
            const checked = item.key === selectedKey
            const presetEstimate = estimateTopupVideos(item.credits)
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={checked}
                disabled={purchasing}
                className={cn(
                  "flex min-w-0 flex-col items-center justify-center rounded-lg border px-2 py-3 text-center",
                  "transition-[background-color,color,border-color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  "active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/75",
                  "motion-reduce:transition-none motion-reduce:active:scale-100",
                  checked
                    ? "border-foreground bg-foreground text-background"
                    : "border-subtle bg-muted text-foreground hover:bg-accent",
                )}
                onClick={() => {
                  setSelectedKey(item.key)
                  setAmountInput("")
                }}
              >
                <span className="text-base font-semibold leading-tight tabular-nums">
                  {formatMoneyCompact(item.amount_minor, item.currency, i18n.language)}
                </span>
                <span
                  className={cn(
                    "mt-1 text-xs font-medium leading-tight tabular-nums",
                    checked ? "opacity-90" : "text-foreground/80",
                  )}
                >
                  {t("credits.packageCredits", {
                    count: formatCredits(item.credits, i18n.language),
                  })}
                </span>
                <span
                  className={cn(
                    "mt-0.5 text-[11px] leading-tight tabular-nums",
                    checked ? "opacity-65" : "text-muted-foreground",
                  )}
                >
                  {t("credits.videoEstimateCompact", presetEstimate)}
                </span>
              </button>
            )
          })}
        </div>
      )}

      <div className="mt-5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={amountInputId}
            className="text-xs font-medium text-muted-foreground"
          >
            {t("credits.customAmount")}
          </label>
          <div className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            <span>{amountRangeShort}</span>
            <Tooltip
              content={
                <>
                  {conversion}
                  <br />
                  {amountRange}
                </>
              }
              side="top"
            >
              <button
                type="button"
                aria-label={t("credits.rateInfo")}
                className="inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/75"
              >
                <Info className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </div>

        <TextField
          id={amountInputId}
          prefix={formatCurrencySymbol(inputCurrency, i18n.language)}
          suffix={inputCurrency.toUpperCase()}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={amountInput}
          disabled={purchasing}
          error={showAmountError ? amountRange : undefined}
          className="ui-topup-field"
          inputClassName="text-base tabular-nums font-medium"
          onChange={(event) => {
            const nextValue = event.target.value
            setAmountInput(nextValue)
            setSelectedKey(null)
          }}
          size="lg"
          placeholder="0.00"
        />
      </div>

      {/* Revealed smoothly only for non-preset custom amounts; presets already show their credits */}
      <div
        aria-hidden={!showCustomSummary}
        className={cn(
          "grid transition-[grid-template-rows,opacity,margin] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          showCustomSummary
            ? "mt-3.5 grid-rows-[1fr] opacity-100"
            : "pointer-events-none mt-0 grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          <div className="flex items-center justify-between gap-3 rounded-lg bg-muted px-3.5 py-3">
            <span className="text-xs text-muted-foreground">
              {t("credits.receiveLabel")}
            </span>
            {credits !== null && (
              <div key={credits} className="ui-topup-val shrink-0 text-right">
                <p className="text-sm font-semibold leading-snug text-foreground tabular-nums">
                  {t("credits.receiveCredits", {
                    count: formatCredits(credits, i18n.language),
                  })}
                </p>
                {videoEstimate && (
                  <p className="text-xs leading-snug text-muted-foreground tabular-nums">
                    {t("credits.videoEstimate", videoEstimate)}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="mt-5">
        <Button
          type="button"
          variant="primary"
          size="lg"
          loading={purchasing}
          disabled={!amountValid}
          className="h-11 w-full rounded-lg text-sm tabular-nums"
          onClick={() => void buy()}
        >
          {payLabel}
        </Button>
      </div>
    </div>
  )
}
