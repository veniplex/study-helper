import { describeCorrectAnswer, blockPrompt } from "@/lib/items/forms"
import type { LufBlock } from "@/lib/luf"
import type { ItemKind } from "@/lib/model"

/** Renders an item as plain text for the F10/F11/F12 prompts (inside a data block). */
export function itemText(kind: ItemKind, payload: unknown, opts: { withAnswer?: boolean } = {}): string {
  const withAnswer = opts.withAnswer ?? true
  const p = (payload ?? {}) as Record<string, unknown>
  if (kind === "card") {
    const front = String(p.front ?? "")
    const back = String(p.back ?? "")
    return withAnswer ? `Card front: ${front}\nCard back: ${back}` : `Card front: ${front}`
  }
  const block = (p.block ?? {}) as LufBlock
  const lines = [`Question (${String(block.type ?? "?")}): ${blockPrompt(block)}`]
  const answer = describeCorrectAnswer(block)
  if (withAnswer && answer) lines.push(`Answer: ${answer}`)
  if (typeof p.explanation === "string" && p.explanation) lines.push(`Explanation: ${p.explanation}`)
  return lines.join("\n")
}

/** A question's block as JSON without sources and ids the model need not copy (for F12 originals). */
export function blockJsonForPrompt(block: unknown): string {
  if (typeof block !== "object" || block === null) return "{}"
  const rest: Record<string, unknown> = { ...(block as Record<string, unknown>) }
  for (const k of ["id", "sources", "knowledge_element_id", "level", "scored"]) delete rest[k]
  return JSON.stringify(rest)
}
