import { formatNumber, numericExpected, type ClosedBlock, type EvalContext, type StepperInputBlock } from "@/lib/luf"

export type T = (key: string, values?: Record<string, string | number>) => string

const byId = <X extends { id: string; text: string }>(list: readonly X[], id: string): string => list.find((x) => x.id === id)?.text ?? id

/** Template order of the gap ids (declared gaps that the template does not mention come last). */
export function gapOrder(template: string, gaps: Record<string, unknown>): string[] {
  const seen: string[] = []
  for (const m of template.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)) {
    const id = m[1] as string
    if (Object.prototype.hasOwnProperty.call(gaps, id) && !seen.includes(id)) seen.push(id)
  }
  for (const id of Object.keys(gaps)) if (!seen.includes(id)) seen.push(id)
  return seen
}

/**
 * The right answer of a closed block as short lines, shown once the block is resolved wrong.
 * Display only: the key is taken from the block, scoring stays in `@/lib/luf`.
 */
export function solutionLines(block: ClosedBlock | StepperInputBlock, t: T, locale: string, ctx: EvalContext): string[] {
  switch (block.type) {
    case "choice":
      return [block.correct.map((id) => byId(block.options, id)).join(" · ")]
    case "true_false":
      return block.statements.map((s) => `${s.text}: ${t(s.correct ? "trueFalse.true" : "trueFalse.false")}`)
    case "cloze": {
      const ids = gapOrder(block.template, block.gaps)
      return [ids.map((id, i) => `${t("cloze.gap", { n: i + 1 })}: ${block.gaps[id]?.accept[0] ?? ""}`).join(" · ")]
    }
    case "numeric": {
      try {
        const v = numericExpected(block, ctx)
        return [`${formatNumber(v, { locale })}${block.unit ? ` ${block.unit}` : ""}`]
      } catch {
        return []
      }
    }
    case "order":
      return [block.correct_order.map((id) => byId(block.items, id)).join(" → ")]
    case "timeline":
      return [
        block.correct_order
          .map((id) => {
            const date = block.dates?.[id]
            return date ? `${byId(block.events, id)} (${date})` : byId(block.events, id)
          })
          .join(" → "),
      ]
    case "match":
      return block.pairs.map((p) => `${byId(block.left, p.left)} → ${byId(block.right, p.right)}`)
    case "categorize":
      return block.buckets.map((b) => `${b.text}: ${block.items.filter((i) => i.bucket === b.id).map((i) => i.text).join(", ")}`)
    case "label":
      return block.regions.map((r, i) => `${t("label.marker", { n: i + 1 })}: ${r.accept[0] ?? ""}`)
    case "table_fill":
      return block.blanks.map((b) => `${block.columns[b.col] ?? ""}, ${block.rows[b.row]?.[0] ?? ""}: ${b.accept[0] ?? ""}`)
    case "highlight": {
      const src = block.text ?? block.code ?? ""
      return block.targets.map((r) => src.slice(r.start, r.end))
    }
    case "stepper":
      return block.steps.flatMap((s, i) => ("input" in s ? solutionLines(s.input, t, locale, ctx).map((l) => `${t("stepper.step", { n: i + 1 })}: ${l}`) : []))
  }
}
