import { blockSchema, checkAnswerKeys, isClosedBlock, isOpenBlock, type LufBlock, type LufSource, type LufUnit } from "@/lib/luf"
import type { CognitiveLevel } from "@/lib/model"
import { ITEM_BLOCK_TYPES, type ItemBlockType } from "./forms"

/**
 * Stages 1 and 2 for a question item, in code: the LUF block schema (the same
 * `blockSchema` the unit validator uses) and the answer-key checks (the same
 * `checkAnswerKeys`, applied to the block wrapped in a one-step unit), plus the
 * rules that make a block a good stand-alone question.
 */

export type QuestionIssue = { code: string; path: string; message: string }

export type FinalizeContext = {
  elementId: string
  level: CognitiveLevel
  /** The sources of the question (resolved from the chunk tags the model cited). */
  sources: LufSource[]
  /** Chunk tag (C1) -> source, to resolve `rubric[].sources[].tag`. */
  tagToSource: ReadonlyMap<string, LufSource>
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

/**
 * Fills what code decides, not the model: the block id, `scored`, the level, the
 * knowledge element and the sources; turns rubric criteria's `{tag}` sources
 * into real ones (falling back to the question's sources). Everything else is
 * left exactly as the model wrote it, so the schema check sees the model's own
 * mistakes.
 */
export function finalizeQuestionBlock(raw: unknown, ctx: FinalizeContext): unknown {
  if (!isRecord(raw)) return raw
  const block: Record<string, unknown> = { ...raw }
  block.id = "q"
  block.scored = true
  block.level = ctx.level
  block.knowledge_element_id = ctx.elementId
  block.sources = ctx.sources
  if (Array.isArray(block.rubric)) {
    block.rubric = block.rubric.map((c) => {
      if (!isRecord(c)) return c
      const out: Record<string, unknown> = { ...c }
      const wanted = Array.isArray(c.sources) ? c.sources : []
      const resolved: LufSource[] = []
      for (const s of wanted) {
        const tag = isRecord(s) ? (typeof s.tag === "string" ? s.tag : undefined) : typeof s === "string" ? s : undefined
        const src = tag ? ctx.tagToSource.get(tag.trim()) : undefined
        if (src && !resolved.some((r) => r.chunk_id === src.chunk_id)) resolved.push(src)
      }
      out.sources = resolved.length > 0 ? resolved : ctx.sources
      return out
    })
  }
  return block
}

function zodPath(path: ReadonlyArray<string | number | symbol>): string {
  let out = ""
  for (const s of path) out += typeof s === "number" ? `[${s}]` : out ? `.${String(s)}` : String(s)
  return out
}

/** Stage 1: the block schema, and that the form is one an item may use. */
export function checkQuestionSchema(
  block: unknown,
  opts: { allowedForms?: readonly ItemBlockType[] } = {}
): { ok: true; block: LufBlock } | { ok: false; issues: QuestionIssue[] } {
  const type = isRecord(block) ? block.type : undefined
  if (typeof type !== "string" || !(ITEM_BLOCK_TYPES as readonly string[]).includes(type)) {
    return { ok: false, issues: [{ code: "form_not_allowed", path: "type", message: `type must be one of: ${ITEM_BLOCK_TYPES.join(", ")}` }] }
  }
  if (opts.allowedForms && !opts.allowedForms.includes(type as ItemBlockType)) {
    return { ok: false, issues: [{ code: "form_not_allowed", path: "type", message: `this slot allows only: ${opts.allowedForms.join(", ")}` }] }
  }
  const r = blockSchema.safeParse(block)
  if (r.success) return { ok: true, block: r.data }
  const issues: QuestionIssue[] = []
  for (const i of r.error.issues) {
    if (i.code === "unrecognized_keys") {
      for (const k of i.keys) issues.push({ code: "unknown_property", path: zodPath([...i.path, k]), message: `unknown property "${k}"` })
    } else if (i.code === "invalid_union") {
      // Report the closest branch of a nested union.
      const branches = (i as unknown as { errors?: { path: (string | number)[]; message: string }[][] }).errors ?? []
      const best = branches.reduce((a, b) => (b.length < a.length ? b : a), branches[0] ?? [])
      if (best.length === 0) issues.push({ code: "schema_invalid", path: zodPath(i.path), message: i.message })
      for (const sub of best) issues.push({ code: "schema_invalid", path: zodPath([...i.path, ...sub.path]), message: sub.message })
    } else {
      issues.push({ code: i.code === "too_big" ? "limit_exceeded" : "schema_invalid", path: zodPath(i.path), message: i.message })
    }
  }
  return { ok: false, issues }
}

/** A block as a one-step unit, so the unit-level checks run on it unchanged. */
export function wrapBlockAsUnit(block: LufBlock): LufUnit {
  return {
    luf_version: "1.0",
    id: "item",
    course_id: "c",
    topic_id: "t",
    knowledge_element_ids: [],
    pattern: "predict_reveal",
    title: "item",
    goal: "item",
    estimated_minutes: 3,
    language: "en",
    variables: [],
    steps: [{ id: "s1", kind: "check", title: "item", blocks: [block] }],
    sources: [{ chunk_id: "c", material_id: "m" }],
  } as unknown as LufUnit
}

const NONE_OF_ABOVE = /\b(all|none|both|neither) of the (above|these|options)\b|\b(alle|keine) (der )?(genannten|obigen|antworten)\b|\btoutes les réponses\b|\bninguna de las anteriores\b/i

/**
 * Stage 2: answer keys. LUF's `checkAnswerKeys` for the block, plus the rules of a
 * good stand-alone question (feedback present, enough options, no "none of the
 * above", mixed verdicts in true/false, a rubric with sources).
 */
export function checkQuestionKeys(block: LufBlock): QuestionIssue[] {
  const out: QuestionIssue[] = []
  for (const i of checkAnswerKeys(wrapBlockAsUnit(block))) {
    out.push({ code: i.code, path: i.path.replace(/^steps\[0\]\.blocks\[0\]\.?/, ""), message: i.message })
  }
  const add = (code: string, path: string, message: string) => out.push({ code, path, message })
  if (isClosedBlock(block) || isOpenBlock(block)) {
    if (block.scored !== true) add("not_scored", "scored", "a question must be scored")
    if (!block.feedback) add("feedback_missing", "feedback", "closed and open questions need feedback with `correct` and `wrong`")
  }
  switch (block.type) {
    case "choice":
      if (block.options.length < 3) add("too_few_options", "options", "a choice question needs at least 3 options")
      if (block.options.some((o) => NONE_OF_ABOVE.test(o.text))) add("none_of_the_above", "options", 'no "all of the above" or "none of the above" options')
      if (new Set(block.options.map((o) => o.text.trim().toLowerCase())).size !== block.options.length) add("duplicate_options", "options", "two options have the same text")
      break
    case "true_false":
      if (block.statements.length < 2) add("too_few_statements", "statements", "use at least 2 statements")
      else if (new Set(block.statements.map((s) => s.correct)).size < 2) add("one_sided_statements", "statements", "all statements have the same verdict; include at least one true and one false")
      break
    case "order":
      if (block.items.length < 3) add("too_few_items", "items", "an ordering question needs at least 3 items")
      break
    case "short_answer":
    case "long_answer":
    case "code_answer":
      if (block.rubric.some((c) => !c.sources || c.sources.length === 0)) add("rubric_sources_missing", "rubric", "every rubric criterion needs sources")
      if (block.rubric.length < 2) add("rubric_too_short", "rubric", "a rubric needs at least 2 criteria")
      break
    default:
  }
  return out
}

/** Stages 1 and 2 together for the validation record. */
export function checkQuestion(
  block: unknown,
  opts: { allowedForms?: readonly ItemBlockType[] } = {}
): { stage: "schema" | "answer_keys"; issues: QuestionIssue[] } | { stage: null; block: LufBlock } {
  const s = checkQuestionSchema(block, opts)
  if (!s.ok) return { stage: "schema", issues: s.issues }
  const keys = checkQuestionKeys(s.block)
  if (keys.length > 0) return { stage: "answer_keys", issues: keys }
  return { stage: null, block: s.block }
}
