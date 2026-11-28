import type { ItemKind } from "@/lib/model"
import type { LufBlock } from "@/lib/luf"
import { blockPrompt, describeCorrectAnswer } from "./forms"

/**
 * Text views of an item payload, used by the grounding check, the duplicate check
 * and the queries. Tolerant on purpose: legacy items and drafts that failed the
 * schema have payloads of other shapes, and these functions must not throw on them.
 */

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string => (typeof v === "string" ? v : "")

export function questionBlockOf(payload: unknown): LufBlock | null {
  const b = rec(payload).block
  return typeof b === "object" && b !== null && typeof (b as { type?: unknown }).type === "string" ? (b as LufBlock) : null
}

/** What the learner is asked: a card's front, a question block's prompt (or its template/first statement). */
export function itemPromptText(kind: ItemKind, payload: unknown): string {
  if (kind === "card") return str(rec(payload).front)
  const block = questionBlockOf(payload)
  if (!block) return ""
  const p = blockPrompt(block)
  if (p) return p
  if (block.type === "cloze") return block.template
  if (block.type === "true_false") return block.statements.map((s) => s.text).join(" ")
  return ""
}

/** The answer as plain text (card back, key of a question, rubric of an open question). */
export function itemAnswerText(kind: ItemKind, payload: unknown): string {
  if (kind === "card") return str(rec(payload).back)
  const block = questionBlockOf(payload)
  return block ? describeCorrectAnswer(block) : ""
}

/**
 * The statement the grounding check judges ("the back of a card, the correct
 * answer and feedback of a question"), phrased so that it can be checked against
 * the cited chunks without the learner's view.
 */
export function groundingStatement(kind: ItemKind, payload: unknown): string {
  const prompt = itemPromptText(kind, payload).replace(/\s+/g, " ").trim()
  const answer = itemAnswerText(kind, payload).replace(/\s+/g, " ").trim()
  if (kind === "card") return `The answer to "${prompt}" is: ${answer}`
  const block = questionBlockOf(payload)
  const open = block ? ["short_answer", "long_answer", "code_answer", "self_explain"].includes(block.type) : false
  const feedback = block && "feedback" in block && block.feedback ? ` ${block.feedback.correct}` : ""
  const explanation = str(rec(payload).explanation)
  const extra = [feedback.trim(), explanation.trim()].filter((s) => s && !answer.includes(s)).join(" ")
  return `${open ? `A good answer to "${prompt}" states:` : `The correct answer to "${prompt}" is:`} ${answer}.${extra ? ` ${extra}` : ""}`.replace(/\s+/g, " ").trim()
}

/** Text that is embedded for the duplicate check: the question and its answer. */
export function embedText(kind: ItemKind, payload: unknown): string {
  return `${itemPromptText(kind, payload)}\n${itemAnswerText(kind, payload)}`.trim().slice(0, 1500)
}

/** Normalised question text for "same text" duplicates (case, punctuation and spacing do not matter). */
export function itemKey(kind: ItemKind, payload: unknown): string {
  return itemPromptText(kind, payload)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 300)
}
