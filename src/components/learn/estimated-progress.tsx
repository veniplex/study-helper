"use client"

import * as React from "react"
import { ProgressBar } from "@/components/bento"

/**
 * Determinate-ish progress for a blocking single-shot generation (E14). A
 * synchronous server action can't stream real progress, so the bar eases toward
 * ~90% over an estimate proportional to the item count, then holds until the call
 * resolves and the dialog navigates or closes.
 */
export function EstimatedProgress({ count, label }: { count: number; label: string }) {
  const [pct, setPct] = React.useState(5)
  React.useEffect(() => {
    // A few seconds of overhead plus ~1.2s per generated item, capped at a minute.
    const estMs = Math.min(3000 + Math.max(count, 1) * 1200, 60_000)
    const start = Date.now()
    const id = setInterval(() => {
      setPct(Math.min(90, Math.round(((Date.now() - start) / estMs) * 90)))
    }, 300)
    return () => clearInterval(id)
  }, [count])

  return (
    <div className="bp-itemcard" role="status">
      <p className="bp-text-md m-0 font-bold">{label}</p>
      <ProgressBar value={pct} label={label} />
    </div>
  )
}
