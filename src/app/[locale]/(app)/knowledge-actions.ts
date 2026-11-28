"use server"

import { revalidatePath } from "next/cache"
import { requireSession } from "@/lib/auth/session"
import { cancelAiJob, resumeAiJob } from "@/lib/jobs/ai-job"
import { getJobDto } from "@/lib/jobs/ai-job-queries"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import { patchTopic, reorderTopics, type TopicEditResult, type TopicPatch } from "@/lib/knowledge/topic-edits"
import { startCourseKnowledgeJob, startTopicElementsJob } from "@/lib/knowledge/orchestrate"
import { getTopicDetail, getTopicMap, type TopicDetail, type TopicMap } from "@/lib/knowledge/queries"
import { checkRateLimit } from "@/lib/rate-limit"
import { ownModule } from "@/lib/studies/access"

/**
 * Server actions of the knowledge package (concept 8.2). They return plain
 * result objects instead of throwing for expected failures, so the UI can show
 * "no AI model configured" or "AI budget reached" as a state.
 */

export type KnowledgeActionError = {
  kind: "unavailable" | "rate_limited" | "budget_exceeded" | "invalid_output" | "refused" | "not_found"
  reason?: string
  message: string
}

export type StartJobResult =
  | { ok: true; jobId: string; /** A job for this course was already running (or paused) and is used instead. */ joined: boolean }
  | { ok: false; error: KnowledgeActionError }

const START_LIMIT = { max: 6, windowMs: 60_000 }

/**
 * "Rebuild topic map and knowledge elements": F04, F02 and F03 per topic as one
 * resumable job. The explicit trigger of this package.
 */
export async function rebuildCourseKnowledge(
  moduleId: string,
  opts: { force?: boolean } = {}
): Promise<StartJobResult> {
  const session = await requireSession()
  await ownModule(moduleId, session.user.id)
  if (!checkRateLimit(`knowledge-start:${session.user.id}`, START_LIMIT.max, START_LIMIT.windowMs)) {
    return { ok: false, error: { kind: "rate_limited", message: "Too many requests." } }
  }
  const res = await startCourseKnowledgeJob({ userId: session.user.id, moduleId, force: opts.force === true })
  if (!res.ok) return { ok: false, error: res.error }
  revalidatePath("/", "layout")
  return { ok: true, jobId: res.jobId, joined: res.joined }
}

/** Re-extracts the knowledge elements of one topic (for example after editing the topic). */
export async function rebuildTopicElements(
  moduleId: string,
  topicId: string,
  opts: { force?: boolean } = {}
): Promise<StartJobResult> {
  const session = await requireSession()
  await ownModule(moduleId, session.user.id)
  if (!checkRateLimit(`knowledge-start:${session.user.id}`, START_LIMIT.max, START_LIMIT.windowMs)) {
    return { ok: false, error: { kind: "rate_limited", message: "Too many requests." } }
  }
  const res = await startTopicElementsJob({ userId: session.user.id, moduleId, topicId, force: opts.force === true })
  if (!res.ok) return { ok: false, error: res.error }
  return { ok: true, jobId: res.jobId, joined: res.joined }
}

/** Continues a job that paused on the AI budget. */
export async function resumeJob(jobId: string): Promise<{ ok: boolean }> {
  const session = await requireSession()
  return { ok: await resumeAiJob(session.user.id, jobId) }
}

export async function cancelJob(jobId: string): Promise<{ ok: boolean }> {
  const session = await requireSession()
  return { ok: await cancelAiJob(session.user.id, jobId) }
}

export async function getJob(jobId: string): Promise<JobDto | null> {
  const session = await requireSession()
  return getJobDto(session.user.id, jobId)
}

/** `PATCH /topics/{id}`: rename, summary, parent, position, relevance, delete/restore or merge. */
export async function updateTopic(topicId: string, patch: TopicPatch): Promise<TopicEditResult> {
  const session = await requireSession()
  const res = await patchTopic(session.user.id, topicId, patch)
  if (res.ok) revalidatePath("/", "layout")
  return res
}

/** Sets the whole order of a course's topics. */
export async function reorderCourseTopics(moduleId: string, orderedTopicIds: string[]): Promise<TopicEditResult> {
  const session = await requireSession()
  await ownModule(moduleId, session.user.id)
  const res = await reorderTopics(session.user.id, moduleId, orderedTopicIds)
  if (res.ok) revalidatePath("/", "layout")
  return res
}

/** `GET /courses/{id}/topics`: topic map with status, element counts, thin flags and sources. */
export async function loadTopicMap(moduleId: string): Promise<TopicMap> {
  const session = await requireSession()
  await ownModule(moduleId, session.user.id)
  return getTopicMap(session.user.id, moduleId)
}

export async function loadTopicDetail(topicId: string): Promise<TopicDetail | null> {
  const session = await requireSession()
  return getTopicDetail(session.user.id, topicId)
}
