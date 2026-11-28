"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { flush, reviewCardReplayArgs } from "@/lib/offline/outbox"
import { reviewCard } from "@/app/[locale]/(app)/deck-actions"
import { toggleSession } from "@/app/[locale]/(app)/plan/schedule-actions"
import type { ReviewRating } from "@/lib/learning/fsrs"

/** Replays queued offline writes on app start and whenever we come back online. */
export function OfflineSync() {
  const t = useTranslations("offline")

  React.useEffect(() => {
    async function sync() {
      const { replayed, dropped } = await flush({
        "review-card": (p) => {
          // v1 entries carry no ids and replay as before; v2 ones keep their client id and review time.
          const [cardId, rating, opts] = reviewCardReplayArgs(p)
          return reviewCard(cardId, rating as ReviewRating, opts)
        },
        "toggle-session": (p) => toggleSession(String(p.sessionId), Boolean(p.done)),
      })
      if (replayed > 0) toast.success(t("synced", { count: replayed }))
      if (dropped > 0) toast.error(t("syncFailed", { count: dropped }))
    }
    void sync()
    window.addEventListener("online", sync)
    return () => window.removeEventListener("online", sync)
  }, [t])

  return null
}
