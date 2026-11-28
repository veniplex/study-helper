import type { BlindSolver } from "@/lib/checks/blind-solve"
import { isBlindFailure } from "@/lib/checks/blind-solve"
import type { EmbedTextsFn } from "@/lib/knowledge/elements"
import type { GoldenCourse } from "@/lib/knowledge/golden"
import { cosine } from "@/lib/knowledge/text"
import type { FunctionContext } from "@/lib/knowledge/types"
import type { GroundingChecker } from "@/lib/llm/functions/check-grounding"
import type { generateQuestions } from "@/lib/llm/functions/generate-questions"
import type { generateRecallCards } from "@/lib/llm/functions/generate-recall-cards"
import { addUsage, EMPTY_USAGE, type LlmUsage } from "@/lib/llm/types"
import { isClosedBlock, isScored } from "@/lib/luf"
import type { CognitiveLevel } from "@/lib/model"
import { cardCandidates, questionCandidates } from "../adapters"
import { allowedForms } from "../forms"
import { BATCH, cardTarget } from "../mix"
import { screenCandidates, type ItemCandidate, type Screened } from "../pipeline"
import { checkQuestionSchema } from "../question-checks"
import { embedText, groundingStatement, itemKey } from "../text"
import { expectedShape, goldenItemTopics, shapeProblems, type GoldenItemTopic } from "./expected"

/**
 * Evaluation of F06 and F07 on a golden course (concept 9.1), in memory: the
 * same planning, prompts, code stages, repair round, grounding check, blind solve
 * and duplicate check as the job, but nothing is written to the database. Pure
 * apart from the functions passed in, so `scripts/eval/items.mjs` runs it against
 * a real model and `eval.test.ts` against a scripted one.
 *
 * Metrics per kind (cards, questions):
 * - schemaPassRate: candidates whose first output passed the schema stage (before repair)
 * - firstTryRate: candidates that passed ALL code stages on the first output
 * - afterRepairRate: share that passed the code stages after the one repair round
 * - groundingPassRate: of the items the grounding check judged, the share `supported`
 * - blindSolveAgreement: of the closed questions the blind solve ran on, the share where the independent answer matched the key
 * - duplicatesDropped: items removed by the duplicate check (text equality; embeddings when given)
 * - tokens and latency per phase
 * and, per topic, the shape problems against `expectedShape` (counts, level mix).
 */

export type ItemsEvalDeps = {
  cards: typeof generateRecallCards
  questions: typeof generateQuestions
  checker: GroundingChecker
  solver: BlindSolver
  /** Embeddings for the similarity part of the duplicate check; null = text equality only. */
  embed?: EmbedTextsFn | null
  now?: () => number
  /** Similarity threshold of the duplicate check (default as in production). */
  similarity?: number
}

export type KindEval = {
  requested: number
  candidates: number
  schemaPassRate: number
  firstTryRate: number
  afterRepairRate: number
  groundingPassRate: number
  unverifiedRate: number
  blindChecked: number
  blindSolveAgreement: number
  promoted: number
  duplicatesDropped: number
  repairCalls: number
}

export type ItemsCourseEval = {
  course: string
  field: string
  cards: KindEval
  questions: KindEval
  /** Level mix of the promoted questions. */
  levels: Record<CognitiveLevel, number>
  shapeProblems: string[]
  tokens: { input: number; output: number }
  latencyMs: { f06: number; f07: number; grounding: number; blindSolve: number }
  errors: string[]
}

const rate = (n: number, d: number) => (d === 0 ? 1 : n / d)
const emptyKind = (): KindEval => ({
  requested: 0,
  candidates: 0,
  schemaPassRate: 1,
  firstTryRate: 1,
  afterRepairRate: 1,
  groundingPassRate: 1,
  unverifiedRate: 0,
  blindChecked: 0,
  blindSolveAgreement: 1,
  promoted: 0,
  duplicatesDropped: 0,
  repairCalls: 0,
})

type Tally = { candidates: number; schema: number; first: number; after: number; grounded: number; judged: number; unverified: number; blind: number; blindOk: number; promoted: number; dupes: number; repairs: number; requested: number }
const tally = (): Tally => ({ candidates: 0, schema: 0, first: 0, after: 0, grounded: 0, judged: 0, unverified: 0, blind: 0, blindOk: 0, promoted: 0, dupes: 0, repairs: 0, requested: 0 })
const kindEval = (t: Tally): KindEval => ({
  requested: t.requested,
  candidates: t.candidates,
  schemaPassRate: rate(t.schema, t.candidates),
  firstTryRate: rate(t.first, t.candidates),
  afterRepairRate: rate(t.first + t.after, t.candidates),
  groundingPassRate: rate(t.grounded, t.judged),
  unverifiedRate: rate(t.unverified, t.first + t.after),
  blindChecked: t.blind,
  blindSolveAgreement: rate(t.blindOk, t.blind),
  promoted: t.promoted,
  duplicatesDropped: t.dupes,
  repairCalls: t.repairs,
})

export async function evaluateItemsCourse(course: GoldenCourse, deps: ItemsEvalDeps, ctx: FunctionContext): Promise<ItemsCourseEval> {
  const now = deps.now ?? Date.now
  const threshold = deps.similarity ?? 0.92
  const out: ItemsCourseEval = {
    course: course.id,
    field: course.field,
    cards: emptyKind(),
    questions: emptyKind(),
    levels: { recall: 0, understand: 0, apply: 0 },
    shapeProblems: [],
    tokens: { input: 0, output: 0 },
    latencyMs: { f06: 0, f07: 0, grounding: 0, blindSolve: 0 },
    errors: [],
  }
  let usage: LlmUsage = EMPTY_USAGE
  const book = (u: Partial<LlmUsage>) => {
    usage = addUsage(usage, u)
  }
  const fctx: FunctionContext = { ...ctx, language: ctx.language ?? course.language, onUsage: (u, m) => ctx.onUsage?.(u, m) }
  const cards = tally()
  const questions = tally()
  const topics = goldenItemTopics(course)
  const expected = expectedShape(course)
  const seenKeys = new Map<string, string>()
  const seenVectors: { kind: string; v: number[] }[] = []

  /** Stages 4 to 6 on the candidates that passed the code stages. */
  async function validate(topic: GoldenItemTopic, screened: Screened, kind: "card" | "question", t: Tally) {
    t.after += screened.passed.filter((p) => p.repaired).length
    t.first += screened.passed.filter((p) => !p.repaired).length
    t.repairs += screened.repairs
    book(screened.usage)
    if (screened.passed.length === 0) return
    const chunkOf = (c: ItemCandidate) => c.sourceChunkIds.map((id) => topic.chunks.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x))
    const g0 = now()
    const ground = await deps.checker.check(
      screened.passed.map((p, i) => ({ id: String(i), statement: groundingStatement(kind, p.payload), chunks: chunkOf(p.candidate).map((c) => ({ id: c.id, text: c.text, locator: c.locator?.label })) })),
      fctx
    )
    out.latencyMs.grounding += now() - g0
    if (!ground.ok) {
      out.errors.push(`grounding: ${ground.error.message}`)
      return
    }
    book(ground.usage)
    const verdicts = new Map(ground.verdicts.map((v) => [v.id, v.verdict]))
    let live = screened.passed.filter((_, i) => {
      const v = verdicts.get(String(i)) ?? "unverified"
      if (v === "unverified") t.unverified++
      else {
        t.judged++
        if (v === "supported") t.grounded++
      }
      return v === "supported" || v === "unverified"
    })
    if (kind === "question") {
      const solveItems = live.flatMap((p) => {
        const block = (p.payload as { block: never }).block as unknown as Parameters<typeof isClosedBlock>[0] & { id: string }
        return isClosedBlock(block) && isScored(block as never) ? [{ id: p.candidate.key, block: block as never, chunks: chunkOf(p.candidate).map((c) => ({ id: c.id, text: c.text, locator: c.locator?.label })) }] : []
      })
      if (solveItems.length > 0) {
        const b0 = now()
        const solved = await deps.solver.solve(solveItems, fctx)
        out.latencyMs.blindSolve += now() - b0
        if (!solved.ok) {
          out.errors.push(`blind solve: ${solved.error.message}`)
          return
        }
        book(solved.usage)
        const failed = new Set<string>()
        for (const v of solved.verdicts) {
          if (v.status === "skipped") continue
          t.blind++
          if (v.status === "agreed") t.blindOk++
          if (isBlindFailure(v)) failed.add(v.id)
        }
        live = live.filter((p) => !failed.has(p.candidate.key))
      }
    }
    // Duplicates against what this run has already accepted.
    const vectors = deps.embed ? await deps.embed(live.map((p) => embedText(kind, p.payload))).catch(() => null) : null
    live.forEach((p, i) => {
      const key = `${kind}:${itemKey(kind, p.payload)}`
      const v = vectors?.vectors[i]
      const dup = (key.length > kind.length + 1 && seenKeys.has(key)) || (v ? seenVectors.some((s) => s.kind === kind && cosine(s.v, v) >= threshold) : false)
      if (dup) {
        t.dupes++
        return
      }
      seenKeys.set(key, p.candidate.key)
      if (v) seenVectors.push({ kind, v })
      t.promoted++
      if (kind === "question") out.levels[p.candidate.level]++
    })
  }

  for (const topic of topics) {
    const shape = expected.find((e) => e.topic === topic.key)!
    // ---- F06: one batch of cards per BATCH.cards elements ----
    const wantOf = (e: GoldenItemTopic["elements"][number]) => cardTarget(e.statement)
    const got = { cards: 0, questions: 0, levels: { recall: 0, understand: 0, apply: 0 } as Record<CognitiveLevel, number> }
    for (let i = 0; i < topic.elements.length; i += BATCH.cards) {
      const batch = topic.elements.slice(i, i + BATCH.cards)
      const t0 = now()
      const res = await deps.cards(
        {
          topic: { title: topic.title },
          elements: batch.map((e) => ({ id: e.id, type: e.type, title: e.title, statement: e.statement, wanted: wantOf(e), chunkIds: e.chunkIds })),
          chunks: [...new Map(batch.flatMap((e) => e.chunkIds).map((id) => [id, topic.chunks.get(id)!])).values()],
        },
        fctx
      )
      out.latencyMs.f06 += now() - t0
      cards.requested += batch.reduce((n, e) => n + wantOf(e), 0)
      if (!res.ok) {
        out.errors.push(`F06 ${topic.title}: ${res.error.message}`)
        book(res.usage)
        continue
      }
      book(res.usage)
      const { candidates, repair } = cardCandidates(res.run)
      cards.candidates += candidates.length
      got.cards += candidates.length
      cards.schema += candidates.filter((c) => {
        const p = c.payload as { front?: unknown; back?: unknown; cardType?: unknown }
        return typeof p.front === "string" && p.front.length >= 3 && typeof p.back === "string" && p.back.length > 0 && typeof p.cardType === "string"
      }).length
      await validate(topic, await screenCandidates(candidates, { notations: [], repair }), "card", cards)
    }

    // ---- F07: slots in batches of BATCH.questions, clustered by element ----
    const slots = [...shape.slots].sort((a, b) => (a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0))
    questions.requested += slots.length
    for (let i = 0; i < slots.length; i += BATCH.questions) {
      const batch = slots.slice(i, i + BATCH.questions)
      const involved = [...new Set(batch.map((s) => s.elementId))].map((id) => topic.elements.find((e) => e.id === id)!)
      const t0 = now()
      const res = await deps.questions(
        {
          topic: { title: topic.title },
          slots: batch.map((s) => ({ key: s.key, elementId: s.elementId, level: s.level, forms: allowedForms(topic.elements.find((e) => e.id === s.elementId)!.type, s.level) })),
          elements: involved.map((e) => ({ id: e.id, type: e.type, title: e.title, statement: e.statement, chunkIds: e.chunkIds.slice(0, BATCH.chunksPerElement) })),
          siblings: topic.elements.filter((e) => !involved.includes(e)).map((e) => ({ title: e.title, statement: e.statement })),
          chunks: [...new Map(involved.flatMap((e) => e.chunkIds.slice(0, BATCH.chunksPerElement)).map((id) => [id, topic.chunks.get(id)!])).values()].slice(0, BATCH.chunksPerCall),
        },
        fctx
      )
      out.latencyMs.f07 += now() - t0
      if (!res.ok) {
        out.errors.push(`F07 ${topic.title}: ${res.error.message}`)
        book(res.usage)
        continue
      }
      book(res.usage)
      const { candidates, repair } = questionCandidates(res.run)
      questions.candidates += candidates.length
      got.questions += candidates.length
      for (const c of candidates) got.levels[c.level]++
      questions.schema += candidates.filter((c) => checkQuestionSchema(c.payload, { allowedForms: c.allowedForms }).ok).length
      await validate(topic, await screenCandidates(candidates, { notations: [], repair }), "question", questions)
    }
    out.shapeProblems.push(...shapeProblems(shape, got))
  }

  out.cards = kindEval(cards)
  out.questions = kindEval(questions)
  out.tokens = { input: usage.inputTokens, output: usage.outputTokens }
  return out
}

const pct = (n: number) => `${(n * 100).toFixed(0)}%`

export function formatItemsEval(results: ItemsCourseEval[]): string {
  const lines: string[] = []
  for (const r of results) {
    lines.push(`${r.field} (${r.course})`)
    lines.push(`  F06 cards      asked ${r.cards.requested}, returned ${r.cards.candidates}, schema ${pct(r.cards.schemaPassRate)}, first try ${pct(r.cards.firstTryRate)}, after repair ${pct(r.cards.afterRepairRate)}, grounded ${pct(r.cards.groundingPassRate)}, duplicates dropped ${r.cards.duplicatesDropped}, ready ${r.cards.promoted}`)
    lines.push(`  F07 questions  asked ${r.questions.requested}, returned ${r.questions.candidates}, schema ${pct(r.questions.schemaPassRate)}, first try ${pct(r.questions.firstTryRate)}, after repair ${pct(r.questions.afterRepairRate)}, grounded ${pct(r.questions.groundingPassRate)}, blind-solve agreement ${pct(r.questions.blindSolveAgreement)} of ${r.questions.blindChecked}, duplicates dropped ${r.questions.duplicatesDropped}, ready ${r.questions.promoted}`)
    lines.push(`  level mix of ready questions: recall ${r.levels.recall}, understand ${r.levels.understand}, apply ${r.levels.apply}`)
    lines.push(`  tokens ${r.tokens.input} in / ${r.tokens.output} out, latency F06 ${r.latencyMs.f06} ms, F07 ${r.latencyMs.f07} ms, grounding ${r.latencyMs.grounding} ms, blind solve ${r.latencyMs.blindSolve} ms`)
    for (const e of r.errors) lines.push(`  ERROR ${e}`)
    for (const p of r.shapeProblems) lines.push(`  SHAPE ${p}`)
  }
  return lines.join("\n")
}
