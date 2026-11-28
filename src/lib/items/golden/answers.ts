import { numericExpected, type ClosedBlock } from "@/lib/luf"

/**
 * The answer key of a closed block in the `AnswerOf` shape of its type: what a
 * perfect solver answers. Test and eval helper (the scripted blind solver uses
 * it); production code never needs the key as an answer.
 */
export function answerFromKey(block: ClosedBlock): unknown {
  switch (block.type) {
    case "choice":
      return [...block.correct]
    case "true_false":
      return Object.fromEntries(block.statements.map((s) => [s.id, s.correct]))
    case "cloze":
      return Object.fromEntries(Object.entries(block.gaps).map(([id, g]) => [id, g.accept[0] ?? ""]))
    case "numeric":
      try {
        return block.answer ?? numericExpected(block, {})
      } catch {
        return 0
      }
    case "order":
    case "timeline":
      return [...block.correct_order]
    case "match":
      return Object.fromEntries(block.pairs.map((p) => [p.left, p.right]))
    case "categorize":
      return Object.fromEntries(block.items.map((i) => [i.id, i.bucket]))
    case "label":
      return Object.fromEntries(block.regions.map((r) => [r.id, r.accept[0] ?? ""]))
    case "table_fill":
      return Object.fromEntries(block.blanks.map((b) => [b.id, b.accept[0] ?? ""]))
    case "highlight":
      return block.targets.map((t) => ({ start: t.start, end: t.end }))
    case "stepper":
      return Object.fromEntries(
        block.steps.flatMap((s) => ("input" in s ? [[s.input.id, answerFromKey({ ...s.input, scored: true } as unknown as ClosedBlock)] as const] : []))
      )
  }
}

/** A wrong but well-formed answer for the block (the scripted solver disagrees with the key). */
export function wrongAnswer(block: ClosedBlock): unknown {
  switch (block.type) {
    case "choice": {
      const other = block.options.find((o) => !block.correct.includes(o.id))
      return other ? [other.id] : []
    }
    case "true_false":
      return Object.fromEntries(block.statements.map((s) => [s.id, !s.correct]))
    case "cloze":
      return Object.fromEntries(Object.keys(block.gaps).map((id) => [id, "zzz"]))
    case "numeric":
      return (block.answer ?? 0) + 1000
    case "order":
    case "timeline":
      return [...block.correct_order].reverse()
    case "match":
      return Object.fromEntries(block.pairs.map((p, i) => [p.left, block.pairs[(i + 1) % block.pairs.length]!.right]))
    case "categorize": {
      const ids = block.buckets.map((b) => b.id)
      return Object.fromEntries(block.items.map((i) => [i.id, ids.find((b) => b !== i.bucket) ?? i.bucket]))
    }
    case "label":
      return Object.fromEntries(block.regions.map((r) => [r.id, "zzz"]))
    case "table_fill":
      return Object.fromEntries(block.blanks.map((b) => [b.id, "zzz"]))
    case "highlight":
      return []
    case "stepper":
      return Object.fromEntries(
        block.steps.flatMap((s) => ("input" in s ? [[s.input.id, wrongAnswer({ ...s.input, scored: true } as unknown as ClosedBlock)] as const] : []))
      )
  }
}
