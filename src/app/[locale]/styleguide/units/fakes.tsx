import type { ReactNode } from "react"
import type { OpenBlock } from "@/lib/luf"
import type { CriterionStatus, GradeResult } from "@/components/luf"

/** Grader behaviours the demo can simulate. */
export type GraderMode = "good" | "unsure" | "failing" | "none"

export const GRADER_DELAY_MS = 900

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The first `n` characters of the answer, cut at a word boundary: always a literal quote of the answer. */
function quote(answer: string, n = 48): string {
  const text = answer.trim().replace(/\s+/g, " ")
  if (text.length <= n) return text
  const cut = text.slice(0, n)
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))
}

/**
 * A deterministic stand-in for F13. Criteria are met by length: the first needs 12 characters, the
 * second 30, and so on in steps of 18; half of that length is "partly". Same answer, same result.
 */
export async function fakeGrade(block: OpenBlock, answer: string, mode: GraderMode, signal?: AbortSignal): Promise<GradeResult> {
  await wait(GRADER_DELAY_MS)
  if (signal?.aborted) throw new Error("Cancelled")
  if (mode === "failing") throw new Error("The demo grader is switched to failing")
  const text = answer.trim()
  const criteria = block.rubric.map((c, i) => {
    const need = 12 + i * 18
    const status: CriterionStatus = text.length >= need ? "met" : text.length >= need / 2 ? "partly" : "missing"
    const points = status === "met" ? c.points : status === "partly" ? Math.floor(c.points / 2) : 0
    return { id: c.id, status, points, evidence: status === "missing" ? null : quote(text) }
  })
  const total = block.rubric.reduce((s, c) => s + c.points, 0)
  const score = criteria.reduce((s, c) => s + c.points, 0)
  const missing = block.rubric.filter((c, i) => criteria[i]?.status !== "met").map((c) => c.text)
  return {
    block_id: block.id,
    score,
    max_score: total,
    criteria,
    feedback: {
      right: criteria.some((c) => c.status !== "missing") ? "Your answer covers part of what the criteria ask for." : null,
      missing: missing.length ? `Still open: ${missing.join("; ")}.` : null,
      wrong: null,
    },
    sources: block.sources ?? [],
    confidence: mode === "unsure" ? 0.45 : 0.86,
  }
}

/** Inline stand-in for a figure crop: a labelled scene with a few shapes, 16:9. */
export function fakeFigure(id: string, alt: string): ReactNode {
  return (
    <svg viewBox="0 0 400 225" role="img" aria-label={alt} style={{ background: "var(--surface)", color: "var(--ink)" }}>
      <rect x="1" y="1" width="398" height="223" rx="12" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="6 4" />
      <rect x="40" y="130" width="90" height="60" rx="6" fill="var(--tile-sky)" />
      <rect x="150" y="80" width="90" height="110" rx="6" fill="var(--tile-mint)" />
      <rect x="260" y="40" width="90" height="150" rx="6" fill="var(--tile-peach)" />
      <text x="200" y="22" textAnchor="middle" fontSize="13" fontWeight="700" fill="currentColor">
        {id}
      </text>
    </svg>
  )
}
