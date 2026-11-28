import "server-only"
import { and, eq } from "drizzle-orm"
import { db } from "@/db"
import { outlineTopic } from "@/db/schema"
import { createAiJob, type AiJobDeps, type CreatedAiJob } from "@/lib/jobs/ai-job"
import { functionAvailability } from "@/lib/llm/gateway"
import type { AiFunctionId } from "@/lib/model"
import type { ItemKinds } from "./generate"

/**
 * Entry points that start the item jobs (concept 8.2 `POST /topics/{id}/generate`).
 * The "unit" kind of that request belongs to the unit generator (F08, next
 * package): `UNIT_GENERATORS` is the one place it registers itself; until then a
 * request for it is answered with the typed `not_available` error.
 */

export type GenerateKind = "cards" | "questions" | "unit"

export type ItemsStartError = {
  kind: "unavailable" | "not_found" | "not_available" | "invalid_request"
  reason?: string
  message: string
}

export type UnitOutcome = { ok: true; jobId: string } | { ok: false; error: ItemsStartError }

export type ItemsStartResult =
  | ({ ok: true; kinds: ItemKinds } & CreatedAiJob & { unit?: UnitOutcome })
  | { ok: false; error: ItemsStartError }

/** A unit generator, registered by the unit package: starts its own job and returns the job id. */
export type UnitGenerator = (input: { userId: string; moduleId: string; topicId: string; pattern: string | null }) => Promise<UnitOutcome>
export const UNIT_GENERATORS: { generate: UnitGenerator | null } = { generate: null }

function functionsFor(kinds: ItemKinds): AiFunctionId[] {
  return [...(kinds.includes("cards") ? (["F06"] as const) : []), ...(kinds.includes("questions") ? (["F07"] as const) : [])]
}

async function available(userId: string, kinds: ItemKinds): Promise<ItemsStartError | null> {
  // The blind solve and the grounding check are part of generating questions and cards; they need tiers L and S.
  for (const fn of functionsFor(kinds)) {
    const a = await functionAvailability(fn, userId)
    if (!a.available) return { kind: "unavailable", reason: a.error.reason, message: a.error.message }
  }
  return null
}

/** Starts F06/F07 for one topic as an AI job (a second call while it runs joins it; a paused one is resumed). */
export async function startTopicItemsJob(
  input: { userId: string; topicId: string; kinds: ItemKinds; regenerate?: boolean },
  deps?: AiJobDeps
): Promise<ItemsStartResult> {
  const kinds = [...new Set(input.kinds)].sort() as ItemKinds
  if (kinds.length === 0) return { ok: false, error: { kind: "invalid_request", message: "Nothing to generate." } }
  const topic = await db.query.outlineTopic.findFirst({
    where: and(eq(outlineTopic.id, input.topicId), eq(outlineTopic.userId, input.userId)),
    columns: { id: true, moduleId: true, learnerState: true, mergedIntoId: true },
  })
  // Another user's topic reads exactly like a missing one.
  if (!topic || topic.learnerState !== "active" || topic.mergedIntoId) {
    return { ok: false, error: { kind: "not_found", message: "Topic not found." } }
  }
  const unavailable = await available(input.userId, kinds)
  if (unavailable) return { ok: false, error: unavailable }
  const created = await createAiJob(
    {
      userId: input.userId,
      moduleId: topic.moduleId,
      function: kinds.includes("questions") ? "F07" : "F06",
      handler: "generate-items",
      inputRef: { kind: "topic", ids: [topic.id], params: { kinds, regenerate: input.regenerate === true } },
      dedupeKey: `items:topic:${topic.id}:${kinds.join("+")}`,
    },
    deps
  )
  return { ok: true, kinds, ...created }
}

/** The same for every active topic of a course, as one resumable job with per-topic state. */
export async function startCourseItemsJob(
  input: { userId: string; moduleId: string; kinds: ItemKinds; regenerate?: boolean },
  deps?: AiJobDeps
): Promise<ItemsStartResult> {
  const kinds = [...new Set(input.kinds)].sort() as ItemKinds
  if (kinds.length === 0) return { ok: false, error: { kind: "invalid_request", message: "Nothing to generate." } }
  const unavailable = await available(input.userId, kinds)
  if (unavailable) return { ok: false, error: unavailable }
  const created = await createAiJob(
    {
      userId: input.userId,
      moduleId: input.moduleId,
      function: kinds.includes("questions") ? "F07" : "F06",
      handler: "generate-course-items",
      inputRef: { kind: "module", ids: [input.moduleId], params: { kinds, regenerate: input.regenerate === true } },
      dedupeKey: `items:course:${input.moduleId}:${kinds.join("+")}`,
    },
    deps
  )
  return { ok: true, kinds, ...created }
}

/**
 * `POST /topics/{id}/generate` for any mix of kinds. `cards` and `questions`
 * share ONE job; `unit` is delegated to the registered unit generator (its own
 * job). While no unit generator is registered, `unit` is answered with the typed
 * `not_available` error in `result.unit`; the other kinds still start. A
 * request for `unit` alone fails with that error.
 */
export async function startTopicGeneration(
  input: { userId: string; topicId: string; kinds: GenerateKind[]; pattern?: string | null; regenerate?: boolean },
  deps?: AiJobDeps
): Promise<ItemsStartResult> {
  const wantsUnit = input.kinds.includes("unit")
  const itemKinds = input.kinds.filter((k): k is "cards" | "questions" => k === "cards" || k === "questions")
  if (itemKinds.length === 0 && !wantsUnit) return { ok: false, error: { kind: "invalid_request", message: "Nothing to generate." } }
  const topic = await db.query.outlineTopic.findFirst({
    where: and(eq(outlineTopic.id, input.topicId), eq(outlineTopic.userId, input.userId)),
    columns: { id: true, moduleId: true, learnerState: true, mergedIntoId: true },
  })
  if (!topic || topic.learnerState !== "active" || topic.mergedIntoId) return { ok: false, error: { kind: "not_found", message: "Topic not found." } }
  let unit: UnitOutcome | undefined
  if (wantsUnit) {
    unit = UNIT_GENERATORS.generate
      ? await UNIT_GENERATORS.generate({ userId: input.userId, moduleId: topic.moduleId, topicId: topic.id, pattern: input.pattern ?? null })
      : { ok: false, error: { kind: "not_available", reason: "unit_generator", message: "Unit generation is not available yet." } }
    if (itemKinds.length === 0) {
      return unit.ok ? { ok: true, kinds: [], jobId: unit.jobId, joined: false, resumed: false, unit } : { ok: false, error: unit.error }
    }
  }
  const started = await startTopicItemsJob({ userId: input.userId, topicId: input.topicId, kinds: itemKinds, regenerate: input.regenerate }, deps)
  return started.ok && unit ? { ...started, unit } : started
}
