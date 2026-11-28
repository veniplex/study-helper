import type { AiFunctionId, AiJobProgress, AiJobStatus, AiJobUsage } from "@/lib/model"

/**
 * What the job API (`GET /api/jobs/[id]`, `GET /api/jobs/stream`) sends to the
 * client. Pure and free of server imports so client components can import the
 * type. The UI renders `status` + `progress.stage` (translated), `done`/`total`
 * as a bar, `progress.detail` in the line ("topic 3 of 12: Elasticity") and,
 * for `paused`, "paused, AI budget reached" with a resume button.
 */
export type JobDto = {
  id: string
  function: AiFunctionId
  moduleId: string | null
  status: AiJobStatus
  /** True when the job stopped on the AI budget and `resume` continues it. */
  paused: boolean
  progress: { done: number; total: number; stage: string; label: string | null; detail: Record<string, string | number> | null }
  error: string | null
  usage: AiJobUsage | null
  /** Per-topic state of a course knowledge job (`course_knowledge`), else null. */
  topics: { id: string; title: string; state: string; ready?: number }[] | null
  warnings: string[] | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  updatedAt: string
}

export type JobRowLike = {
  id: string
  function: AiFunctionId
  moduleId: string | null
  status: AiJobStatus
  progress: AiJobProgress | null
  error: string | null
  usage: AiJobUsage | null
  inputRef: { params?: Record<string, unknown> }
  createdAt: Date
  startedAt: Date | null
  finishedAt: Date | null
  updatedAt: Date
}

export function toJobDto(row: JobRowLike): JobDto {
  const params = row.inputRef.params ?? {}
  const topics = Array.isArray(params.topics) ? (params.topics as JobDto["topics"]) : null
  const warnings = Array.isArray(params.warnings) ? (params.warnings as string[]) : null
  return {
    id: row.id,
    function: row.function,
    moduleId: row.moduleId,
    status: row.status,
    paused: row.status === "paused",
    progress: {
      done: row.progress?.done ?? 0,
      total: row.progress?.total ?? 0,
      stage: row.progress?.stage ?? (row.status === "queued" ? "queued" : row.status),
      label: row.progress?.label ?? null,
      detail: row.progress?.detail ?? null,
    },
    error: row.error,
    usage: row.usage,
    topics,
    warnings,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  }
}
