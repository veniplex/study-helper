import "server-only"
import { and, asc, eq, isNull } from "drizzle-orm"
import { db } from "@/db"
import { outlineTopic } from "@/db/schema"
import { JobPausedError, registerJobHandler, type JobContext, type JobOutcome } from "@/lib/jobs/ai-job"
import type { GatewayError } from "@/lib/llm/types"
import { generateItemsForTopic, type GenerateDeps, type ItemKinds, type TopicItemsReport } from "./generate"

/**
 * AI job handlers of the item package (registered with the runner in
 * `src/lib/jobs/ai-job.ts`):
 *
 *   generate-items          F06/F07 for one topic (`input_ref.ids[0]`)
 *   generate-course-items   the same for every active topic of a course, with the
 *                           per-topic state in `input_ref.params.topics` (the
 *                           coverage the UI shows); resuming skips finished topics
 *
 * Both are idempotent: running again asks only for what is still missing.
 */

/** Stage keys of these jobs (`progress.stage`); the UI translates them. */
export const ITEM_JOB_STAGES = {
  cards: "generating_cards",
  questions: "generating_questions",
  done: "done",
} as const

/** Seam for tests: dependencies of the generator. */
export const itemDeps: { generate: GenerateDeps } = { generate: {} }

function failure(error: GatewayError): JobOutcome {
  if (error.kind === "budget_exceeded") throw new JobPausedError(error)
  return { status: "failed", error: error.message }
}

function kindsOf(params: Record<string, unknown>): ItemKinds {
  const raw = Array.isArray(params.kinds) ? params.kinds : ["cards", "questions"]
  const kinds = raw.filter((k): k is "cards" | "questions" => k === "cards" || k === "questions")
  return kinds.length > 0 ? kinds : ["cards", "questions"]
}

/** The numbers the UI and the metrics need, without the per-item detail. */
export function summarize(report: TopicItemsReport) {
  if (report.state === "skipped") return { state: "skipped" as const, reason: report.reason }
  const kind = (k: NonNullable<typeof report.cards>) => ({
    requested: k.requested,
    candidates: k.candidates,
    repairCalls: k.repairCalls,
    codeFirstTry: k.codeFirstTry,
    codeAfterRepair: k.codeAfterRepair,
    codeFailed: k.codeFailed.length,
    promoted: k.validation.promoted.length,
    failed: k.validation.failed.length,
    duplicatesDropped: k.validation.duplicatesDropped.length,
    unverified: k.validation.unverified,
    grounding: k.validation.grounding,
    blindSolve: k.validation.blindSolve,
  })
  return {
    state: "done" as const,
    elements: report.elements,
    cleanup: report.cleanup,
    cards: report.cards ? kind(report.cards) : null,
    questions: report.questions ? kind(report.questions) : null,
    ready: report.ready,
  }
}

async function topicHandler(ctx: JobContext): Promise<JobOutcome> {
  const topicId = ctx.job.inputRef.ids[0]
  if (!topicId) return { status: "failed", error: "No topic." }
  const kinds = kindsOf(ctx.params)
  await ctx.progress({ done: 0, total: kinds.length, stage: ITEM_JOB_STAGES.cards })
  let done = 0
  const res = await generateItemsForTopic({ userId: ctx.userId, topicId, kinds, regenerate: ctx.params.regenerate === true }, ctx.fn, {
    ...itemDeps.generate,
    onStage: async (stage) => {
      await ctx.progress({ done, total: kinds.length, stage: stage === "cards" ? ITEM_JOB_STAGES.cards : ITEM_JOB_STAGES.questions })
      done++
    },
  })
  if (!res.ok) return failure(res.error)
  await ctx.setParams({ report: summarize(res.value) })
  await ctx.progress({ done: kinds.length, total: kinds.length, stage: ITEM_JOB_STAGES.done })
  return { status: "completed" }
}

type TopicState = { id: string; title: string; state: "pending" | "done" | "skipped" | "failed"; ready?: number; error?: string }

async function courseHandler(ctx: JobContext): Promise<JobOutcome> {
  const moduleId = ctx.moduleId
  if (!moduleId) return { status: "failed", error: "No course." }
  const kinds = kindsOf(ctx.params)
  const regenerate = ctx.params.regenerate === true
  const topics = await db
    .select({ id: outlineTopic.id, title: outlineTopic.title })
    .from(outlineTopic)
    .where(and(eq(outlineTopic.moduleId, moduleId), eq(outlineTopic.userId, ctx.userId), eq(outlineTopic.learnerState, "active"), isNull(outlineTopic.mergedIntoId)))
    .orderBy(asc(outlineTopic.sortOrder))
  const known = new Map(((ctx.params.topics as TopicState[] | undefined) ?? []).map((t) => [t.id, t]))
  const state: TopicState[] = topics.map((t) => known.get(t.id) ?? { id: t.id, title: t.title, state: "pending" })
  await ctx.setParams({ topics: state })
  let failed = 0
  for (let i = 0; i < state.length; i++) {
    const entry = state[i]!
    if (entry.state === "done" || entry.state === "skipped") continue
    await ctx.checkpoint()
    await ctx.progress({ done: i, total: state.length, stage: ITEM_JOB_STAGES.questions, detail: { topic: entry.title, index: i + 1, of: state.length } })
    const res = await generateItemsForTopic({ userId: ctx.userId, topicId: entry.id, kinds, regenerate }, ctx.fn, itemDeps.generate)
    if (!res.ok) {
      if (res.error.kind === "budget_exceeded") return failure(res.error)
      failed++
      state[i] = { ...entry, state: "failed", error: res.error.message.slice(0, 200) }
    } else if (res.value.state === "skipped") {
      state[i] = { ...entry, state: "skipped" }
    } else {
      state[i] = { ...entry, state: "done", ready: res.value.ready.cards + res.value.ready.questions }
    }
    await ctx.setParams({ topics: state })
  }
  await ctx.progress({ done: state.length, total: state.length, stage: ITEM_JOB_STAGES.done })
  return failed > 0
    ? { status: "failed", error: `${failed} of ${state.length} topics could not be processed. Start it again to continue with those.` }
    : { status: "completed" }
}

registerJobHandler("generate-items", topicHandler)
registerJobHandler("generate-course-items", courseHandler)
