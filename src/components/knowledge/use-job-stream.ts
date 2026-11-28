"use client"

import * as React from "react"
import type { AiFunctionId } from "@/lib/model"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import {
  startJobStreamClient,
  type EventSourceFactory,
  type JobConnection,
} from "./job-stream-client"
import { pickJob } from "./job-text"

export { pickJob }

export type UseJobStreamOptions = {
  moduleId?: string | null
  /** Follow this job only. Without it the screen follows the course's newest matching job. */
  jobId?: string | null
  functions?: readonly AiFunctionId[]
  /** Pause the stream, for example while nothing can be running. */
  enabled?: boolean
  /** Test seams. */
  eventSource?: EventSourceFactory
  fetchJson?: (url: string) => Promise<JobDto | null>
}

export type UseJobStream = {
  job: JobDto | null
  jobs: JobDto[]
  connection: JobConnection
}

/**
 * Live progress of AI jobs over Server-Sent Events, with reconnect and a polling
 * fallback (see `job-stream-client`). Cleans up on unmount and when its inputs change.
 */
export function useJobStream(options: UseJobStreamOptions): UseJobStream {
  const { moduleId, jobId, functions, enabled = true, eventSource, fetchJson } = options
  const [jobs, setJobs] = React.useState<Map<string, JobDto>>(() => new Map())
  const [connection, setConnection] = React.useState<JobConnection>("connecting")

  React.useEffect(() => {
    if (!enabled) return
    return startJobStreamClient({
      moduleId,
      jobId,
      eventSource,
      fetchJson,
      onConnection: setConnection,
      onJob: (job) =>
        setJobs((prev) => {
          const old = prev.get(job.id)
          if (old && old.updatedAt === job.updatedAt && old.status === job.status) return prev
          const next = new Map(prev)
          next.set(job.id, job)
          return next
        }),
    })
  }, [enabled, moduleId, jobId, eventSource, fetchJson])

  const functionsKey = functions?.join(",") ?? ""
  const job = React.useMemo(
    () =>
      pickJob(jobs.values(), {
        jobId,
        functions: functionsKey ? (functionsKey.split(",") as AiFunctionId[]) : undefined,
      }),
    [jobs, jobId, functionsKey]
  )
  return { job, jobs: [...jobs.values()], connection }
}
