"use client"

import { Trans, useTranslation } from "react-i18next"

import { CreditPackagePicker } from "@/components/credits/CreditPackagePicker"
import { formatCredits } from "@/components/credits/tx-row"
import { LEGAL_LINKS } from "@/components/landing/content"
import { Dialog } from "@/components/ui/dialog-clean"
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

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={t("credits.buyTitle")}
      closeLabel={t("common.close")}
      description={
        shortfall &&
        t("credits.insufficient", {
          balance: formatCredits(shortfall.balance, i18n.language),
          required: formatCredits(shortfall.required, i18n.language),
        })
      }
    >
      {open && (
        <>
          <CreditPackagePicker shortfall={shortfall} onCancel={onClose} />
          <p className="mt-3 text-center text-xs leading-relaxed text-muted-foreground">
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
        </>
      )}
    </Dialog>
  )
}
