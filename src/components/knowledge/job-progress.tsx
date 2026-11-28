"use client"

import * as React from "react"
import { Check, Loader2, TriangleAlert } from "lucide-react"
import { useTranslations } from "next-intl"
import { Banner, Button, ProgressBar, Skeleton } from "@/components/bento"
import type { AiFunctionId } from "@/lib/model"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import { cancelJob, resumeJob } from "@/app/[locale]/(app)/knowledge-actions"
import { cn } from "@/lib/utils"
import { isActiveJob, jobPercent, jobStageLine, jobTopicRows, type JobTranslate } from "./job-text"
import { useJobStream, type UseJobStream } from "./use-job-stream"

export type JobProgressProps = {
  moduleId: string
  /** Follow one job; without it the newest job of `functions` in this course. */
  jobId?: string | null
  functions?: readonly AiFunctionId[]
  /** Server-rendered state so the panel does not flash empty before the stream connects. */
  initialJob?: JobDto | null
  /** "Retry" after a failed or canceled job. Omit to hide the action. */
  onRetry?: (job: JobDto) => void | Promise<void>
  /** Overrides how a running job is canceled (the re-indexing job has its own). */
  onCancel?: (job: JobDto) => void | Promise<void>
  onResume?: (job: JobDto) => void | Promise<void>
  /** Called once when a job that was active ends (completed, failed or canceled). */
  onSettled?: (job: JobDto) => void
  /** A stream the caller already holds, so one screen opens one connection. */
  stream?: UseJobStream
  /** Render nothing once the job completed (the screen shows the result itself). */
  hideWhenCompleted?: boolean
  /** Hide the per-topic rows (screens that only need the bar). */
  hideTopics?: boolean
  /** Shown above the stage line, for example "Building the topic map". */
  title?: string
  className?: string
}

/**
 * Live progress of an AI job, the reusable piece of the 2.0 flows: one readable line
 * for the stage, a bar, per-topic rows that turn from placeholder to done, and the
 * honest end states: paused on the AI budget (resumable, nothing lost), failed (with
 * the reason and a retry), canceled. It owns no navigation: the caller refreshes its
 * data in `onSettled`.
 */
export function JobProgress({
  moduleId,
  jobId,
  functions,
  initialJob = null,
  onRetry,
  onCancel,
  onResume,
  onSettled,
  hideTopics,
  hideWhenCompleted,
  title,
  className,
  stream: external,
}: JobProgressProps) {
  const own = useJobStream({ moduleId, jobId, functions, enabled: !external })
  const stream = external ?? own
  const live = stream.job
  // The server snapshot stands in until the stream reports a newer state of the same job.
  const seed = initialJob && (!jobId || initialJob.id === jobId) ? initialJob : null
  const job =
    live && (!seed || live.id !== seed.id || live.updatedAt >= seed.updatedAt)
      ? live
      : (seed ?? live)

  const wasActive = React.useRef(isActiveJob(initialJob ?? null))
  const settledId = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (!job) return
    if (isActiveJob(job)) {
      wasActive.current = true
      settledId.current = null
      return
    }
    if (wasActive.current && settledId.current !== job.id) {
      settledId.current = job.id
      wasActive.current = false
      onSettled?.(job)
    }
  }, [job, onSettled])

  if (!job || (hideWhenCompleted && job.status === "completed")) return null
  return (
    <JobPanel
      job={job}
      title={title}
      hideTopics={hideTopics}
      className={className}
      connection={stream.connection}
      onRetry={onRetry}
      onCancel={onCancel}
      onResume={onResume}
    />
  )
}

type PanelProps = {
  job: JobDto
  title?: string
  hideTopics?: boolean
  className?: string
  connection?: "connecting" | "live" | "reconnecting" | "polling"
  onRetry?: (job: JobDto) => void | Promise<void>
  onCancel?: (job: JobDto) => void | Promise<void>
  onResume?: (job: JobDto) => void | Promise<void>
}

/** The presentational half of `JobProgress` (also what the tests and previews render). */
export function JobPanel({
  job,
  title,
  hideTopics,
  className,
  connection,
  onRetry,
  onCancel,
  onResume,
}: PanelProps) {
  const t = useTranslations("jobs")
  const tr = t as unknown as JobTranslate
  const [busy, setBusy] = React.useState<"cancel" | "resume" | "retry" | null>(null)

  async function run(kind: "cancel" | "resume" | "retry", fn: () => void | Promise<void>) {
    setBusy(kind)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const doCancel = () =>
    run("cancel", () => (onCancel ? onCancel(job) : cancelJob(job.id).then(() => undefined)))
  const doResume = () =>
    run("resume", () => (onResume ? onResume(job) : resumeJob(job.id).then(() => undefined)))
  const warnings = job.warnings?.filter(Boolean) ?? []

  if (job.status === "paused") {
    return (
      <div className={cn("flex flex-col gap-3", className)}>
        <Banner
          tone="warning"
          title={t("paused.title")}
          action={
            <Button size="sm" variant="onTile" onClick={doResume} disabled={busy != null}>
              {busy === "resume" && <Loader2 className="animate-spin" aria-hidden="true" />}
              {t("paused.resume")}
            </Button>
          }
        >
          {t("paused.text")}
        </Banner>
        <Steps job={job} tr={tr} hideTopics={hideTopics} />
      </div>
    )
  }

  if (job.status === "failed") {
    return (
      <div className={cn("flex flex-col gap-3", className)}>
        <Banner
          tone="danger"
          title={t("failed.title")}
          action={
            onRetry ? (
              <Button
                size="sm"
                variant="onTile"
                onClick={() => run("retry", () => onRetry(job))}
                disabled={busy != null}
              >
                {busy === "retry" && <Loader2 className="animate-spin" aria-hidden="true" />}
                {t("failed.retry")}
              </Button>
            ) : undefined
          }
        >
          {job.error ? t("failed.reason", { reason: job.error }) : t("failed.noReason")}{" "}
          {t("failed.kept")}
        </Banner>
        <Steps job={job} tr={tr} hideTopics={hideTopics} />
      </div>
    )
  }

  if (job.status === "canceled") {
    return (
      <Banner
        className={className}
        tone="info"
        title={t("canceled.title")}
        action={
          onRetry ? (
            <Button
              size="sm"
              variant="onTile"
              onClick={() => run("retry", () => onRetry(job))}
              disabled={busy != null}
            >
              {t("canceled.restart")}
            </Button>
          ) : undefined
        }
      >
        {t("canceled.text")}
      </Banner>
    )
  }

  if (job.status === "completed") {
    return (
      <div className={cn("flex flex-col gap-3", className)}>
        <Banner tone="success" title={t("completed.title")}>
          {t("completed.text")}
        </Banner>
        {warnings.length > 0 && (
          <Banner tone="warning" title={t("completed.notes")}>
            {warnings.join(" ")}
          </Banner>
        )}
      </div>
    )
  }

  // queued or running
  const percent = jobPercent(job)
  return (
    <section
      className={cn("bp-list flex flex-col gap-3 p-4", className)}
      aria-label={title ?? t("panelLabel")}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {title && <div className="bp-text-sm text-muted-foreground">{title}</div>}
          <p role="status" className="bp-text-md m-0 font-bold">
            {jobStageLine(job, tr)}
          </p>
          {connection === "polling" && (
            <p className="bp-text-sm m-0 text-muted-foreground">{t("polling")}</p>
          )}
        </div>
        <Button size="sm" variant="outline" onClick={doCancel} disabled={busy != null}>
          {t("cancel")}
        </Button>
      </div>
      {percent != null ? (
        <div className="flex items-center gap-3">
          <ProgressBar value={percent} label={jobStageLine(job, tr)} className="flex-1" />
          <span className="bp-text-sm tabular-nums text-muted-foreground">{percent}%</span>
        </div>
      ) : (
        <Skeleton width="100%" />
      )}
      <Steps job={job} tr={tr} hideTopics={hideTopics} />
    </section>
  )
}

function Steps({ job, tr, hideTopics }: { job: JobDto; tr: JobTranslate; hideTopics?: boolean }) {
  const rows = hideTopics ? [] : jobTopicRows(job)
  if (rows.length === 0) return null
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={tr("topicsLabel")}>
      {rows.map((row) => (
        <li key={row.id} className="flex min-h-9 items-center gap-3">
          <span className="flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
            {row.state === "done" || row.state === "skipped" ? (
              <Check className="size-5" />
            ) : row.state === "failed" ? (
              <TriangleAlert className="size-5" />
            ) : null}
          </span>
          {row.state === "pending" ? (
            <>
              <Skeleton width="55%" className="flex-1" />
              <span className="sr-only">{`${row.title}, ${tr("topicState.pending")}`}</span>
            </>
          ) : (
            <span className="bp-text-md min-w-0 flex-1 truncate">
              {row.title}
              <span className="bp-text-sm text-muted-foreground">
                {" "}
                {row.state === "done" && row.ready != null
                  ? tr("topicState.doneCount", { count: row.ready })
                  : tr(`topicState.${row.state}`)}
              </span>
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
