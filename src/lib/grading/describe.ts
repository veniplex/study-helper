import type { LufBlock } from "@/lib/luf"

/**
 * Plain-text views of a LUF block, its key and a stored answer, for the
 * diagnosis prompt (F18) and the mistake list. Pure; never throws on odd data.
 */

type Loose = Record<string, unknown>
const asRec = (b: unknown): Loose => (b && typeof b === "object" ? (b as Loose) : {})
const str = (v: unknown): string => (typeof v === "string" ? v : "")
const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n)

export function blockPrompt(block: LufBlock | Loose): string {
  const b = asRec(block)
  return clip(str(b.prompt) || str(b.template) || str(b.text) || str(b.caption) || "", 500)
}

export function describeAnswer(answer: unknown, max = 600): string {
  if (answer == null) return ""
  if (typeof answer === "string") return clip(answer, max)
  const text = asRec(answer).text
  if (typeof text === "string") return clip(text, max)
  try {
    return clip(JSON.stringify(answer), max)
  } catch {
    return ""
  }
}

/** What a correct answer looks like (closed key) or what the rubric asks (open blocks). */
export function describeKey(block: LufBlock | Loose, max = 400): string {
  const b = asRec(block)
  if (Array.isArray(b.rubric)) {
    return clip(
      (b.rubric as Loose[]).map((c) => `${str(c.text)} (${typeof c.points === "number" ? c.points : 1})`).join("; "),
      max
    )
  }
  switch (b.type) {
    case "choice": {
      const correct = new Set(Array.isArray(b.correct) ? (b.correct as string[]) : [])
      const options = Array.isArray(b.options) ? (b.options as Loose[]) : []
      return clip(options.filter((o) => correct.has(str(o.id))).map((o) => str(o.text) || str(o.id)).join("; "), max)
    }
    case "true_false": {
      const st = Array.isArray(b.statements) ? (b.statements as Loose[]) : []
      return clip(st.map((s) => `${str(s.text)}: ${s.correct === true ? "true" : "false"}`).join("; "), max)
    }
    case "cloze": {
      const gaps = asRec(b.gaps)
      return clip(
        Object.entries(gaps)
          .map(([id, g]) => `${id}=${Array.isArray(asRec(g).accept) ? (asRec(g).accept as string[])[0] : ""}`)
          .join("; "),
        max
      )
    }
    case "numeric":
      return clip(`${b.answer ?? b.answer_expr ?? ""}${b.unit ? ` ${str(b.unit)}` : ""}`, max)
    case "order":
    case "timeline":
      return clip(JSON.stringify(b.correct_order ?? []), max)
    default:
      try {
        const rest: Loose = { ...b }
        for (const k of ["id", "type", "feedback", "sources"]) delete rest[k]
        return clip(JSON.stringify(rest), max)
      } catch {
        return ""
      }
  }
}
