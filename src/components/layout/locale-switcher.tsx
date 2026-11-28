"use client"

import { useLocale, useTranslations } from "next-intl"
import { useParams } from "next/navigation"
import { routing } from "@/i18n/routing"
import { usePathname, useRouter } from "@/i18n/navigation"
import { updateLocalePref } from "@/app/[locale]/(app)/settings/actions"
import { SegmentedControl } from "@/components/bento"

/** Language switch for the More menu: one segment per locale. */
export function LocaleSwitcher() {
  const t = useTranslations("locale")
  const locale = useLocale()
  const router = useRouter()
  const pathname = usePathname()
  const params = useParams()

  function switchTo(nextLocale: string) {
    if (nextLocale === locale) return
    // Remember the choice for background reminders (push/email). Fire-and-forget
    // — a failure here must not block the UI language switch.
    void updateLocalePref(nextLocale).catch(() => {})
    router.replace(
      // @ts-expect-error — params are compatible with the current pathname
      { pathname, params },
      { locale: nextLocale }
    )
  }

  return (
    <SegmentedControl
      label={t("switch")}
      value={locale}
      onValueChange={switchTo}
      items={routing.locales.map((l) => ({ value: l, label: t(l) }))}
    />
  )
}
