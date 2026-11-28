"use client"

import * as React from "react"
import { useRouter } from "@/i18n/navigation"
import { saveTimeZoneOnce } from "@/app/[locale]/(app)/dashboard-actions"

/**
 * Reports the browser's time zone once, while `user_prefs.time_zone` is still empty, so
 * "today" follows the student and not the server. Renders nothing.
 */
export function TimeZoneSync({ known }: { known: boolean }) {
  const router = useRouter()
  const sent = React.useRef(false)
  React.useEffect(() => {
    if (known || sent.current) return
    sent.current = true
    let zone: string | undefined
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    } catch {
      return
    }
    if (!zone) return
    void saveTimeZoneOnce(zone)
      .then((result) => {
        // The first render used the server's zone; redo it with the student's.
        if (result.saved) router.refresh()
      })
      .catch(() => {
        // Not critical: the next visit tries again.
        sent.current = false
      })
  }, [known, router])
  return null
}
