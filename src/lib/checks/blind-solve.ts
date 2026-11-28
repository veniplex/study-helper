import { z } from "zod"
import {
  collectIdentifiers,
  isClosedBlock,
  parseExpression,
  isScored,
  scoreBlock,
  walkBlocks,
  type ClosedBlock,
  type LufBlock,
  type LufSource,
  type LufUnit,
  type ModelCheck,
  type ValidationIssue,
} from "@/lib/luf"
import { estimateTokens } from "@/lib/ai/generation/budget"
import * as gateway from "@/lib/llm/gateway"
import { composePrompt } from "@/lib/llm/prompts"
import { createDataWrapper } from "@/lib/llm/untrusted"
import { addUsage, EMPTY_USAGE, type GatewayError, type LlmUsage } from "@/lib/llm/types"
import type { AiFunctionId } from "@/lib/model"
import type { FunctionContext } from "@/lib/knowledge/types"

/**
 * The blind-solve check (concept 7.2: "the most important check"). A second
 * model call answers each scored CLOSED block seeing only what the learner sees
 * plus the cited chunks, and returns its answer in the block's `AnswerOf` shape
 * with an `ambiguous` flag. Code compares the answer with the key through
 * `scoreBlock`; a mismatch or an ambiguity fails the block.
 *
 * Shared on purpose: the item generator (F06/F07) calls `blindSolveBlocks`
 * directly, the unit generator (F08) plugs `createBlindSolveCheck(...)` into
 * `validateUnitFull` as its `solvability` model check. Tier L (the gateway falls
 * back to tier S in small-model mode, where the check stays mandatory, 8.3).
 * Prompt files: `prompts/_checks/blind-solve/`.
 */

export const CHECK_ID = "_checks/blind-solve" as const

export type SolveChunk = { id: string; text: string; locator?: string }

export type BlindSolveItem = {
  /** Unique within one call (an item id, or a block path in a unit). */
  id: string
  block: ClosedBlock
  /** The chunks the block cites. Without any, the block cannot be checked. */
  chunks: SolveChunk[]
}

export type BlindVerdictStatus =
  /** The solver's answer scores full marks against the key. */
  | "agreed"
  /** The solver's answer differs from the key. */
  | "mismatch"
  | "ambiguous"
  /** The question needs information the learner is not shown. */
  | "needs_information"
  /** The block cannot be solved without something a model cannot see (a figure). Not a failure. */
  | "skipped"
  /** The check did not run for this block (a failed call, no chunks): the block is not validated. */
  | "unchecked"

export type BlindVerdict = { id: string; status: BlindVerdictStatus; reason?: string; answer?: unknown }

export type BlindSolveOutcome =
  | { ok: true; verdicts: BlindVerdict[]; usage: LlmUsage; version: string | null }
  | { ok: false; error: GatewayError; usage: LlmUsage }

export interface BlindSolver {
  solve(items: BlindSolveItem[], ctx: FunctionContext): Promise<BlindSolveOutcome>
}

// ---- What the learner sees --------------------------------------------------------------

/** FNV-1a, for a stable shuffle that does not depend on the platform. */
function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Shuffles by a hash of the ids, so the listed order of `items` cannot leak the
 * key. Never returns the correct order itself (rotated by one in that case).
 */
function shuffled<T extends { id: string }>(seed: string, list: T[], correct?: readonly string[]): T[] {
  const out = [...list].sort((a, b) => hash(seed + a.id) - hash(seed + b.id) || (a.id < b.id ? -1 : 1))
  if (correct && out.length > 1 && out.every((x, i) => x.id === correct[i])) out.push(out.shift() as T)
  return out
}

/**
 * The block as the learner sees it: the prompt and the material of the answer,
 * never the key. Option lists whose order could reveal the key are shuffled.
 * Returns null for blocks a model cannot solve blind (a `label` needs the
 * figure image).
 */
export function learnerView(block: LufBlock | ClosedBlock): Record<string, unknown> | null {
  if (dependsOnVariables(block)) return null
  switch (block.type) {
    case "choice":
      return {
        form: "choice",
        prompt: block.prompt,
        multiple: block.multiple ?? block.correct.length > 1,
        options: block.options.map((o) => ({ id: o.id, text: o.text })),
      }
    case "true_false":
      return { form: "true_false", prompt: block.prompt ?? "Judge each statement.", statements: block.statements.map((s) => ({ id: s.id, text: s.text })) }
    case "cloze":
      return {
        form: "cloze",
        prompt: block.prompt,
        template: block.template,
        gaps: Object.fromEntries(Object.entries(block.gaps).map(([id, g]) => [id, g.options ? { options: g.options } : {}])),
      }
    case "numeric":
      return { form: "numeric", prompt: block.prompt, ...(block.unit ? { unit: block.unit } : {}) }
    case "order":
      return { form: "order", prompt: block.prompt, items: shuffled(block.id, block.items, block.correct_order) }
    case "timeline":
      return { form: "timeline", prompt: block.prompt, events: shuffled(block.id, block.events, block.correct_order) }
    case "match":
      return {
        form: "match",
        prompt: block.prompt,
        left: block.left,
        right: shuffled(block.id, block.right, block.pairs.map((p) => p.right)),
      }
    case "categorize":
      return { form: "categorize", prompt: block.prompt, buckets: block.buckets, items: shuffled(block.id, block.items).map((i) => ({ id: i.id, text: i.text })) }
    case "table_fill":
      return {
        form: "table_fill",
        prompt: block.prompt,
        columns: block.columns,
        rows: block.rows,
        blanks: block.blanks.map((b) => ({ id: b.id, row: b.row, col: b.col, ...(b.options ? { options: b.options } : {}) })),
      }
    case "highlight":
      return {
        form: "highlight",
        prompt: block.prompt,
        ...(block.text !== undefined ? { text: block.text } : { code: block.code }),
        max_selections: block.max_selections ?? block.targets.length,
      }
    case "stepper": {
      const steps = block.steps.map((s) => {
        if ("shown" in s) return { shown: s.shown }
        const inner = learnerView({ ...s.input, scored: true } as unknown as LufBlock)
        return { ...(s.md ? { md: s.md } : {}), input: { id: s.input.id, ...(inner ?? {}) } }
      })
      return { form: "stepper", prompt: block.prompt, steps }
    }
    case "label":
      return null
    default:
      return null
  }
}

/**
 * A numeric block whose key is an expression over unit variables has no single
 * right answer without the learner's slider state; it cannot be solved blind.
 */
function dependsOnVariables(block: LufBlock | ClosedBlock): boolean {
  if (block.type !== "numeric" || block.answer_expr === undefined) return false
  try {
    return collectIdentifiers(parseExpression(block.answer_expr)).length > 0
  } catch {
    return false
  }
}

/** The answer shape per form, as shown to the solver (only the forms present in a call). */
export const ANSWER_SHAPES: Record<string, string> = {
  choice: '`["optionId", ...]` (the ids of the options you select; one id for single choice)',
  true_false: '`{"statementId": true | false, ...}` (one entry per statement)',
  cloze: '`{"gapId": "text", ...}` (one entry per gap)',
  numeric: "`12.5` or `\"12,5 kg\"` (a number, with the unit when the question names one)",
  order: '`["itemId", ...]` (all item ids in your order, first to last)',
  timeline: '`["eventId", ...]` (all event ids, earliest first)',
  match: '`{"leftId": "rightId", ...}` (one entry per left item)',
  categorize: '`{"itemId": "bucketId", ...}` (one entry per item)',
  table_fill: '`{"blankId": "text", ...}` (one entry per blank)',
  highlight: '`[{"start": 0, "end": 5}, ...]` (character ranges of the passages you select, end exclusive)',
  stepper: '`{"inputId": <the answer of that step input in the shape of its form>, ...}`',
}

// ---- Comparison ---------------------------------------------------------------------------

/** True when `answer` scores full marks against the block's key. Never throws. */
export function answerAgrees(block: ClosedBlock, answer: unknown): { agrees: boolean; error?: string } {
  try {
    return { agrees: scoreBlock(block, answer).correct }
  } catch (e) {
    return { agrees: false, error: (e as Error).message }
  }
}

// ---- The gateway solver ---------------------------------------------------------------------

const resultSchema = z.object({
  results: z
    .array(
      z.object({
        id: z.string().max(80),
        answer: z.unknown(),
        ambiguous: z.boolean(),
        missingInformation: z.boolean().optional(),
        reason: z.string().max(500).optional(),
      })
    )
    .max(40),
})

const MAX_ITEMS_PER_CALL = 5
const MAX_CHUNK_CHARS = 1_400
const MAX_CALL_TOKENS = 6_000

function itemText(item: BlindSolveItem, view: Record<string, unknown>): string {
  const excerpts = item.chunks
    .map((c) => `Excerpt${c.locator ? ` (${c.locator})` : ""}: ${c.text.replace(/\s+/g, " ").trim().slice(0, MAX_CHUNK_CHARS)}`)
    .join("\n")
  return `Question ${item.id}:\n${JSON.stringify(view)}\n${excerpts}`
}

export type GatewaySolverOptions = {
  /** Function id the calls are booked under (F07 for items, F08 for units). */
  functionId?: AiFunctionId
  /** Skip the gateway cache (regeneration). */
  bypassCache?: boolean
}

/**
 * The default solver: tier L through the gateway. A budget stop is returned as an
 * error (the job pauses); any other failure of one batch leaves its blocks
 * `unchecked`, which keeps them from being validated (the check is mandatory).
 */
export function gatewayBlindSolver(opts: GatewaySolverOptions = {}): BlindSolver {
  const functionId = opts.functionId ?? "F07"
  return {
    async solve(items, ctx) {
      let usage = EMPTY_USAGE
      let version: string | null = null
      const verdicts = new Map<string, BlindVerdict>()
      const queue: { item: BlindSolveItem; view: Record<string, unknown> }[] = []
      for (const item of items) {
        const view = learnerView(item.block)
        if (!view) {
          verdicts.set(item.id, { id: item.id, status: "skipped", reason: "needs a figure or variable state the checker cannot see" })
        } else if (item.chunks.length === 0) {
          verdicts.set(item.id, { id: item.id, status: "unchecked", reason: "no cited chunks" })
        } else queue.push({ item, view })
      }

      const batches: (typeof queue)[] = []
      let cur: typeof queue = []
      let tokens = 0
      for (const q of queue) {
        const t = estimateTokens(itemText(q.item, q.view))
        if (cur.length > 0 && (cur.length >= MAX_ITEMS_PER_CALL || tokens + t > MAX_CALL_TOKENS)) {
          batches.push(cur)
          cur = []
          tokens = 0
        }
        cur.push(q)
        tokens += t
      }
      if (cur.length > 0) batches.push(cur)

      for (const batch of batches) {
        await ctx.checkpoint?.()
        const text = batch.map((q) => itemText(q.item, q.view)).join("\n\n")
        const forms = [...new Set(batch.map((q) => q.item.block.type))]
        const wrapper = createDataWrapper([text])
        const composed = await composePrompt(CHECK_ID, {
          nonce: wrapper.nonce,
          language: ctx.language,
          vars: {
            shapes_block: forms.map((f) => `- ${f}: ${ANSWER_SHAPES[f] ?? "see the question"}`).join("\n"),
            questions_block: wrapper.wrap("other", text, { label: "questions" }),
          },
        })
        version = composed.version
        const result = await gateway.generate({
          functionId,
          tier: "L",
          system: composed.system,
          messages: [{ role: "user", content: composed.task }],
          schema: resultSchema,
          temperature: 0,
          maxOutputTokens: 2_000,
          userId: ctx.userId,
          moduleId: ctx.moduleId,
          jobId: ctx.jobId,
          promptVersion: `${CHECK_ID}@${composed.version}`,
          dataNonce: wrapper.nonce,
          ...(opts.bypassCache ? { cache: "bypass" as const } : {}),
        })
        usage = addUsage(usage, result.usage)
        await ctx.onUsage?.(result.usage, result.model)
        if (!result.ok) {
          if (result.error.kind === "budget_exceeded") return { ok: false, error: result.error, usage }
          for (const q of batch) verdicts.set(q.item.id, { id: q.item.id, status: "unchecked", reason: result.error.kind })
          continue
        }
        const byId = new Map((result.json?.results ?? []).map((r) => [r.id, r]))
        for (const q of batch) {
          const r = byId.get(q.item.id)
          if (!r) {
            verdicts.set(q.item.id, { id: q.item.id, status: "unchecked", reason: "no answer returned" })
          } else if (r.ambiguous) {
            verdicts.set(q.item.id, { id: q.item.id, status: "ambiguous", reason: r.reason || "more than one answer is defensible", answer: r.answer })
          } else if (r.missingInformation) {
            verdicts.set(q.item.id, { id: q.item.id, status: "needs_information", reason: r.reason || "needs information the learner is not shown", answer: r.answer })
          } else {
            const cmp = answerAgrees(q.item.block, r.answer)
            verdicts.set(
              q.item.id,
              cmp.agrees
                ? { id: q.item.id, status: "agreed", answer: r.answer }
                : { id: q.item.id, status: "mismatch", reason: cmp.error ?? "the independent answer differs from the key", answer: r.answer }
            )
          }
        }
      }
      return { ok: true, verdicts: items.map((i) => verdicts.get(i.id) as BlindVerdict), usage, version }
    },
  }
}

// ---- Verdicts -> issues, and the ModelCheck for units -----------------------------------------

export const BLIND_SOLVE_FAILURES: ReadonlySet<BlindVerdictStatus> = new Set(["mismatch", "ambiguous", "needs_information", "unchecked"])

/** A verdict that keeps a block from being validated. `skipped` and `agreed` pass. */
export function isBlindFailure(v: BlindVerdict): boolean {
  return BLIND_SOLVE_FAILURES.has(v.status)
}

const CODES: Record<Exclude<BlindVerdictStatus, "agreed" | "skipped">, string> = {
  mismatch: "blind_solve_mismatch",
  ambiguous: "ambiguous_question",
  needs_information: "needs_unseen_information",
  unchecked: "blind_solve_unavailable",
}

export function verdictIssue(v: BlindVerdict, path: string): ValidationIssue | null {
  if (v.status === "agreed" || v.status === "skipped") return null
  const text: Record<typeof v.status, string> = {
    mismatch: "an independent solver with only the learner's view and the cited chunks answered differently from the key",
    ambiguous: "the question is ambiguous",
    needs_information: "the question needs information the learner is not shown",
    unchecked: "the blind solve did not run, so the answer key is unverified",
  }
  return {
    check: "solvability",
    path,
    code: CODES[v.status],
    message: `${text[v.status]}${v.reason ? ` (${v.reason})` : ""}`,
  }
}

/** Thrown by the unit-level check when the budget is used up: lets the caller pause instead of failing the unit. */
export class BlindSolveBudgetError extends Error {
  constructor(public readonly gatewayError: GatewayError) {
    super(gatewayError.message)
    this.name = "BlindSolveBudgetError"
  }
}

export type BlindSolveCheckOptions = {
  ctx: FunctionContext
  solver?: BlindSolver
  /** The chunk text for a chunk id (the cited chunks of a block are looked up here). */
  chunkText: (chunkId: string) => SolveChunk | undefined
  /** Override which sources a block relies on; default: the block's own `sources`, else the unit's. */
  sourcesFor?: (block: ClosedBlock, unit: LufUnit) => readonly LufSource[]
  /** Called with every outcome (usage booking, metrics). */
  onVerdicts?: (verdicts: BlindVerdict[], paths: Map<string, string>) => void
}

/**
 * The `solvability` model check for `validateUnitFull` (LUF `ModelCheck`):
 * blind-solves every scored closed block of the unit (nested steppers count as
 * one block) and returns one issue per block that fails, with `check:
 * "solvability"` and the codes of `MODEL_CHECK_CODES`. A block the check could
 * not run on yields `blind_solve_unavailable`; the unit is then not validated.
 */
export function createBlindSolveCheck(opts: BlindSolveCheckOptions): ModelCheck {
  const solver = opts.solver ?? gatewayBlindSolver({ functionId: "F08" })
  return async (unit) => {
    const items: BlindSolveItem[] = []
    const paths = new Map<string, string>()
    for (const { block, path, nested } of walkBlocks(unit)) {
      if (nested || !isClosedBlock(block) || !isScored(block)) continue
      const sources = opts.sourcesFor ? opts.sourcesFor(block, unit) : (block.sources ?? unit.sources)
      const chunks = sources.map((s) => opts.chunkText(s.chunk_id)).filter((c): c is SolveChunk => Boolean(c))
      items.push({ id: block.id, block, chunks })
      paths.set(block.id, path)
    }
    if (items.length === 0) return []
    const out = await solver.solve(items, opts.ctx)
    if (!out.ok) {
      if (out.error.kind === "budget_exceeded") throw new BlindSolveBudgetError(out.error)
      return items.map((i) => ({
        check: "solvability" as const,
        path: paths.get(i.id) as string,
        code: "blind_solve_unavailable",
        message: `the blind solve did not run (${out.error.kind})`,
      }))
    }
    opts.onVerdicts?.(out.verdicts, paths)
    return out.verdicts.flatMap((v) => {
      const i = verdictIssue(v, paths.get(v.id) ?? "")
      return i ? [i] : []
    })
  }
}
