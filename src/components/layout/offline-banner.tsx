"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Banner } from "@/components/bento"
import { pendingCount } from "@/lib/offline/outbox"

function subscribeOnline(notify: () => void) {
  window.addEventListener("online", notify)
  window.addEventListener("offline", notify)
  return () => {
    window.removeEventListener("online", notify)
    window.removeEventListener("offline", notify)
  }
}

/** Fires whenever the outbox may have changed (queued entries are written by actions elsewhere). */
const OUTBOX_POLL_MS = 3000

/**
 * Shown under the TopBar while the browser is offline: how many changes wait in the
 * outbox and that they sync by themselves. The after-sync toast lives in OfflineSync.
 */
export function OfflineBanner() {
  const t = useTranslations("offline")
  const online = React.useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true
  )
  const [queued, setQueued] = React.useState(0)

  React.useEffect(() => {
    if (online) return
    let cancelled = false
    const read = () =>
      pendingCount()
        .then((n) => {
          if (!cancelled) setQueued(n)
        })
        .catch(() => {})
    void read()
    const id = window.setInterval(read, OUTBOX_POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [online])

  if (online) return null
  return (
    <Banner tone="warning" title={t("bannerTitle")} className="mb-3">
      {t("bannerText", { count: queued })}
    </Banner>
  )
}
