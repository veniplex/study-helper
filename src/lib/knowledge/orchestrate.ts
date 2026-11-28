import "server-only"
import { createAiJob, type AiJobDeps, type CreatedAiJob } from "@/lib/jobs/ai-job"
import { functionAvailability } from "@/lib/llm/gateway"
import type { GatewayError } from "@/lib/llm/types"

/**
 * Entry points that start the knowledge jobs. Explicit actions only in this
 * package: nothing here runs on upload (the upload flow hooks in later by
 * calling `startCourseKnowledgeJob`).
 */

export type StartResult =
  | ({ ok: true } & CreatedAiJob)
  | { ok: false; error: GatewayError }

/** F02 and F03 need tier L (which falls back to S in small-model mode); F04 tier S. */
async function available(userId: string): Promise<GatewayError | null> {
  for (const fn of ["F02", "F03"] as const) {
    const a = await functionAvailability(fn, userId)
    if (!a.available) return a.error
  }
  return null
}

/**
 * The whole pipeline for a course as ONE job: re-index old chunks if needed,
 * F04, F02, then F03 per topic. A second call while it runs joins it; a paused
 * one is resumed.
 */
export async function startCourseKnowledgeJob(
  input: { userId: string; moduleId: string; force?: boolean },
  deps?: AiJobDeps
): Promise<StartResult> {
  const unavailable = await available(input.userId)
  if (unavailable) return { ok: false, error: unavailable }
  const created = await createAiJob(
    {
      userId: input.userId,
      moduleId: input.moduleId,
      function: "F02",
      handler: "course-knowledge",
      inputRef: { kind: "module", ids: [input.moduleId], params: { pipeline: "course_knowledge", force: input.force === true } },
      dedupeKey: `course-knowledge:${input.moduleId}`,
    },
    deps
  )
  return { ok: true, ...created }
}

/** F03 for one topic (for example after the learner edited it). */
export async function startTopicElementsJob(
  input: { userId: string; moduleId: string; topicId: string; force?: boolean },
  deps?: AiJobDeps
): Promise<StartResult> {
  const unavailable = await available(input.userId)
  if (unavailable) return { ok: false, error: unavailable }
  const created = await createAiJob(
    {
      userId: input.userId,
      moduleId: input.moduleId,
      function: "F03",
      handler: "extract-elements",
      inputRef: { kind: "topic", ids: [input.topicId], params: { force: input.force === true } },
      dedupeKey: `F03:topic:${input.topicId}`,
    },
    deps
  )
  return { ok: true, ...created }
}

/** F04 alone: detect or refresh the course profile (call after materials of a course were processed). */
export async function startProfileJob(
  input: { userId: string; moduleId: string },
  deps?: AiJobDeps
): Promise<StartResult> {
  const a = await functionAvailability("F04", input.userId)
  if (!a.available) return { ok: false, error: a.error }
  const created = await createAiJob(
    {
      userId: input.userId,
      moduleId: input.moduleId,
      function: "F04",
      handler: "detect-profile",
      inputRef: { kind: "module", ids: [input.moduleId] },
      dedupeKey: `F04:module:${input.moduleId}`,
    },
    deps
  )
  return { ok: true, ...created }
}

/** F02 alone: rebuild the topic map without extracting elements. */
export async function startTopicMapJob(
  input: { userId: string; moduleId: string },
  deps?: AiJobDeps
): Promise<StartResult> {
  const a = await functionAvailability("F02", input.userId)
  if (!a.available) return { ok: false, error: a.error }
  const created = await createAiJob(
    {
      userId: input.userId,
      moduleId: input.moduleId,
      function: "F02",
      handler: "build-topic-map",
      inputRef: { kind: "module", ids: [input.moduleId] },
      dedupeKey: `F02:module:${input.moduleId}`,
    },
    deps
  )
  return { ok: true, ...created }
}
