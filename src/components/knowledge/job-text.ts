import type { AiFunctionId } from "@/lib/model"
import type { JobDto } from "@/lib/jobs/ai-job-dto"

/** `useTranslations("jobs")` or `createTranslator({ namespace: "jobs" })`. */
export type JobTranslate = (key: string, values?: Record<string, string | number>) => string

const KNOWN_STAGES = new Set([
  "queued",
  "reindexing",
  "waiting_for_reindex",
  "detecting_profile",
  "building_topic_map",
  "extracting_elements",
  "checking_sources",
  "paused_budget",
  "done",
])

/**
 * The one readable line of a job ("Mapping topics", "Extracting knowledge elements for
 * Elasticity: 3 of 12"). Unknown stages fall back to the job's own label, then to a
 * line per function, so a new job type never shows a raw key.
 */
export function jobStageLine(job: JobDto, t: JobTranslate): string {
  const { stage, label, detail, done, total } = job.progress
  if (job.status === "paused") return t("stage.paused_budget")
  if (job.status === "completed") return t("stage.done")
  if (job.status === "queued") return t("stage.queued")
  if (stage === "extracting_elements" && detail && typeof detail.topic === "string") {
    return t("stage.extracting_elements_topic", {
      topic: detail.topic,
      index: Number(detail.index ?? done),
      of: Number(detail.of ?? total),
    })
  }
  if (stage === "waiting_for_reindex") {
    return t("stage.waiting_for_reindex", { materials: Number(detail?.materials ?? 0) })
  }
  if (KNOWN_STAGES.has(stage)) return t(`stage.${stage}`)
  if (label) return label
  if (job.function === "F01") return t("stage.reindex_materials")
  return t("stage.working")
}

/** 0 to 100 for the bar; null while the total is unknown (shows an indeterminate state). */
export function jobPercent(job: JobDto): number | null {
  if (job.status === "completed") return 100
  const { done, total } = job.progress
  if (!total || total <= 0) return null
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)))
}

export type JobTopicRow = {
  id: string
  title: string
  state: "pending" | "done" | "skipped" | "failed"
  ready?: number
}

/** Per-topic rows of a course knowledge job; empty for other jobs. */
export function jobTopicRows(job: JobDto): JobTopicRow[] {
  return (job.topics ?? []).map((t) => ({
    id: t.id,
    title: t.title,
    state:
      t.state === "done" || t.state === "skipped" || t.state === "failed" ? t.state : "pending",
    ready: t.ready,
  }))
}

export const ACTIVE_JOB_STATUSES = ["queued", "running", "paused"] as const

export function isActiveJob(job: JobDto | null): boolean {
  return job != null && (ACTIVE_JOB_STATUSES as readonly string[]).includes(job.status)
}

const ACTIVE = new Set(["queued", "running", "paused"])

/**
 * The job a screen should show: the one asked for by id, otherwise the newest active
 * job of the allowed functions, otherwise the most recently changed one.
 */
export function pickJob(
  jobs: Iterable<JobDto>,
  filter: { jobId?: string | null; functions?: readonly AiFunctionId[] } = {}
): JobDto | null {
  let best: JobDto | null = null
  for (const job of jobs) {
    if (filter.jobId) {
      if (job.id === filter.jobId) return job
      continue
    }
    if (filter.functions && !filter.functions.includes(job.function)) continue
    if (!best) {
      best = job
      continue
    }
    const a = ACTIVE.has(job.status)
    const b = ACTIVE.has(best.status)
    if (a !== b ? a : job.updatedAt > best.updatedAt) best = job
  }
  return best
}
