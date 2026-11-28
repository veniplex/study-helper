import "server-only"
import { and, asc, eq, isNull } from "drizzle-orm"
import { db } from "@/db"
import { aiJob, outlineTopic } from "@/db/schema"
import { isOverLimit } from "@/lib/ai/usage"
import { enqueueReingest, findPendingMaterialIds } from "@/lib/ingest/reingest"
import {
  JOB_STAGES,
  JobPausedError,
  registerJobHandler,
  type JobContext,
  type JobOutcome,
} from "@/lib/jobs/ai-job"
import type { GatewayError } from "@/lib/llm/types"
import { countCourseChunks } from "@/lib/retrieval"
import { runExtractElements, type ExtractDeps } from "./extract"
import { runDetectProfile } from "./profile"
import { runBuildTopicMap } from "./topic-map"

/**
 * The AI job handlers of the knowledge package (registered with the runner in
 * `src/lib/jobs/ai-job.ts`):
 *
 *   detect-profile     F04 alone
 *   build-topic-map    F02 alone
 *   extract-elements   F03 for one topic (`input_ref.ids[0]`)
 *   course-knowledge   the pipeline: re-index old chunks -> F04 -> F02 -> F03 per topic
 *
 * The pipeline is ONE resumable job: its progress counts steps (F04, F02, then
 * one per topic) and `input_ref.params.topics` lists every topic with its state,
 * which is the per-topic progress the UI shows. Resuming (after a crash, a pause
 * or a deferral) skips what the params mark as done; F03 additionally skips
 * topics whose input did not change, so nothing is paid for twice.
 */

/** Seams for tests: the re-ingestion starter and F03's own dependencies. */
export const knowledgeDeps: {
  reingest: typeof enqueueReingest
  extract: ExtractDeps
} = { reingest: enqueueReingest, extract: {} }

export type TopicState = "pending" | "done" | "skipped" | "failed"
export type TopicProgress = { id: string; title: string; state: TopicState; ready?: number; error?: string }

/** Turns a failed step into the runner's reaction: pause on a budget stop, fail otherwise. */
function failure(error: GatewayError): JobOutcome {
  if (error.kind === "budget_exceeded") throw new JobPausedError(error)
  return { status: "failed", error: error.message }
}

const REINDEX_POLL_SECONDS = 20

async function profileHandler(ctx: JobContext): Promise<JobOutcome> {
  const moduleId = ctx.moduleId
  if (!moduleId) return { status: "failed", error: "No course." }
  await ctx.progress({ done: 0, total: 1, stage: JOB_STAGES.detectingProfile })
  const res = await runDetectProfile({ userId: ctx.userId, moduleId }, ctx.fn)
  if (!res.ok) return failure(res.error)
  await ctx.setParams({ language: res.value.language })
  return { status: "completed" }
}

async function topicMapHandler(ctx: JobContext): Promise<JobOutcome> {
  const moduleId = ctx.moduleId
  if (!moduleId) return { status: "failed", error: "No course." }
  await ctx.progress({ done: 0, total: 1, stage: JOB_STAGES.buildingTopicMap })
  const res = await runBuildTopicMap({ userId: ctx.userId, moduleId }, ctx.fn)
  if (!res.ok) return failure(res.error)
  await ctx.setPromptVersion(`F02@${res.value.promptVersion}`)
  await ctx.setParams({
    warnings: res.value.warnings,
    stats: { topics: res.value.save.topics.length, windows: res.value.windows },
  })
  return { status: "completed" }
}

async function extractHandler(ctx: JobContext): Promise<JobOutcome> {
  const moduleId = ctx.moduleId
  const topicId = ctx.job.inputRef.ids[0]
  if (!moduleId || !topicId) return { status: "failed", error: "No topic." }
  await ctx.progress({ done: 0, total: 1, stage: JOB_STAGES.extractingElements })
  const res = await runExtractElements(
    { userId: ctx.userId, moduleId, topicId, force: ctx.params.force === true },
    ctx.fn,
    knowledgeDeps.extract
  )
  if (!res.ok) return failure(res.error)
  if (res.value.state === "done") {
    await ctx.setParams({ report: { ...res.value.report, readyIds: undefined, ready: res.value.report.readyIds.length } })
  }
  return { status: "completed" }
}

async function courseKnowledgeHandler(ctx: JobContext): Promise<JobOutcome> {
  const { userId } = ctx
  const moduleId = ctx.moduleId
  if (!moduleId) return { status: "failed", error: "No course." }
  const warnings: string[] = Array.isArray(ctx.params.warnings) ? [...(ctx.params.warnings as string[])] : []
  const force = ctx.params.force === true

  // ---- 0. Old chunks have no locators: re-index them first ---------------------------
  if (ctx.params.reindexDone !== true) {
    const pending = await findPendingMaterialIds({ userId, moduleId })
    if (pending.length > 0) {
      let reindexJobId = ctx.params.reindexJobId as string | undefined
      if (!reindexJobId) {
        reindexJobId = (await knowledgeDeps.reingest({ userId, moduleId })).jobId
        await ctx.setParams({ reindexJobId })
      }
      const rj = await db.query.aiJob.findFirst({ where: eq(aiJob.id, reindexJobId) })
      if (!rj || rj.status === "queued" || rj.status === "running") {
        await ctx.progress({
          done: 0,
          total: 3,
          stage: JOB_STAGES.waitingForReindex,
          detail: { materials: pending.length },
        })
        return { status: "deferred", delaySeconds: REINDEX_POLL_SECONDS }
      }
      if (rj.status === "failed") {
        if (await isOverLimit(userId)) {
          // The re-indexing stopped on the monthly cap: pause this job too (not fail it).
          throw new JobPausedError({
            kind: "budget_exceeded",
            scope: "monthly",
            reason: "budget:monthly",
            message: rj.error ?? "The monthly AI token budget is used up.",
          })
        }
        if (ctx.params.reindexRetried !== true) {
          // The cap was lifted since: start the re-indexing once more.
          await ctx.setParams({ reindexJobId: undefined, reindexRetried: true })
          return { status: "deferred", delaySeconds: 1 }
        }
        warnings.push(`Re-indexing: ${rj.error ?? "failed"}`)
      }
    }
    await ctx.setParams({ reindexDone: true, warnings })
  }
  const chunks = await countCourseChunks(userId, moduleId)
  if (chunks.v2 === 0) {
    return { status: "failed", error: "The course has no indexed material with source locations yet." }
  }
  if (chunks.total > chunks.v2 && !warnings.some((w) => w.startsWith("Unused chunks"))) {
    warnings.push(`Unused chunks: ${chunks.total - chunks.v2} chunk(s) of materials that could not be re-indexed are not used.`)
  }

  // ---- 1. F04 --------------------------------------------------------------------------
  const baseTotal = 2
  if (ctx.params.profileDone !== true) {
    await ctx.checkpoint()
    await ctx.progress({ done: 0, total: baseTotal + 1, stage: JOB_STAGES.detectingProfile })
    const res = await runDetectProfile({ userId, moduleId }, ctx.fn)
    if (!res.ok) {
      if (res.error.kind === "budget_exceeded") return failure(res.error)
      // The profile only tunes prompts; the map and the elements do not depend on it.
      warnings.push(`Course profile: ${res.error.message}`)
    }
    await ctx.setParams({ profileDone: true, warnings })
  }

  // ---- 2. F02 --------------------------------------------------------------------------
  if (ctx.params.mapDone !== true) {
    await ctx.checkpoint()
    await ctx.progress({ done: 1, total: baseTotal + 1, stage: JOB_STAGES.buildingTopicMap })
    const res = await runBuildTopicMap({ userId, moduleId }, ctx.fn)
    if (!res.ok) return failure(res.error)
    await ctx.setPromptVersion(`F02@${res.value.promptVersion}`)
    warnings.push(...res.value.warnings)
    await ctx.setParams({
      mapDone: true,
      warnings,
      stats: { topics: res.value.save.topics.length, windows: res.value.windows, chunks: res.value.chunkCount },
      topics: undefined,
    })
  }

  // ---- 3. F03 per topic ------------------------------------------------------------------
  const topics = await db
    .select({ id: outlineTopic.id, title: outlineTopic.title })
    .from(outlineTopic)
    .where(
      and(
        eq(outlineTopic.moduleId, moduleId),
        eq(outlineTopic.userId, userId),
        eq(outlineTopic.learnerState, "active"),
        isNull(outlineTopic.mergedIntoId)
      )
    )
    .orderBy(asc(outlineTopic.sortOrder))
  const total = baseTotal + topics.length
  const known = new Map(
    ((ctx.params.topics as TopicProgress[] | undefined) ?? []).map((t) => [t.id, t])
  )
  const state: TopicProgress[] = topics.map((t) => known.get(t.id) ?? { id: t.id, title: t.title, state: "pending" })
  await ctx.setParams({ topics: state })

  let failed = 0
  for (let i = 0; i < state.length; i++) {
    const entry = state[i]!
    if (entry.state === "done" || entry.state === "skipped") continue
    await ctx.checkpoint()
    await ctx.progress({
      done: baseTotal + i,
      total,
      stage: JOB_STAGES.extractingElements,
      detail: { topic: entry.title, index: i + 1, of: state.length },
    })
    const res = await runExtractElements({ userId, moduleId, topicId: entry.id, force }, ctx.fn, knowledgeDeps.extract)
    if (!res.ok) {
      if (res.error.kind === "budget_exceeded") return failure(res.error)
      failed++
      state[i] = { ...entry, state: "failed", error: res.error.message.slice(0, 200) }
    } else if (res.value.state === "skipped") {
      state[i] = { ...entry, state: "skipped" }
    } else {
      state[i] = { ...entry, state: "done", ready: res.value.report.readyIds.length }
    }
    await ctx.setParams({ topics: state })
  }

  await ctx.progress({ done: total, total, stage: JOB_STAGES.done })
  if (failed > 0) {
    return {
      status: "failed",
      error: `${failed} of ${state.length} topics could not be processed. Start it again to continue with those.`,
    }
  }
  return { status: "completed" }
}

registerJobHandler("detect-profile", profileHandler)
registerJobHandler("build-topic-map", topicMapHandler)
registerJobHandler("extract-elements", extractHandler)
registerJobHandler("course-knowledge", courseKnowledgeHandler)
