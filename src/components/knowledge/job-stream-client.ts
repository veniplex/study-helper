import type { JobDto } from "@/lib/jobs/ai-job-dto"

/**
 * Browser side of `GET /api/jobs/stream` (SSE). Framework-free so it can be tested
 * with a fake EventSource: opens the stream, passes each `job` event on, and keeps
 * the progress alive when the stream does not:
 *
 * - The browser reconnects a dropped stream by itself (the server closes it every few
 *   minutes on purpose). Only when it gives up (readyState CLOSED, for example after a
 *   proxy error) is a new EventSource opened here, with exponential backoff.
 * - While the stream is down, the jobs seen so far are polled over `GET /api/jobs/[id]`
 *   so the bar keeps moving. Polling stops as soon as the stream is open again.
 */

export type JobConnection = "connecting" | "live" | "reconnecting" | "polling"

export type EventSourceLike = {
  readyState: number
  onopen: ((event: Event) => void) | null
  onerror: ((event: Event) => void) | null
  addEventListener: (type: string, listener: (event: MessageEvent<string>) => void) => void
  close: () => void
}

export type EventSourceFactory = (url: string) => EventSourceLike

export type JobStreamClientOptions = {
  moduleId?: string | null
  jobId?: string | null
  onJob: (job: JobDto) => void
  onConnection?: (state: JobConnection) => void
  eventSource?: EventSourceFactory
  fetchJson?: (url: string) => Promise<JobDto | null>
  /** Delay before polling takes over after the stream broke (a quick reconnect needs none). */
  pollAfterMs?: number
  pollMs?: number
  /** First delay before this client opens a new stream after the browser gave up. */
  retryMs?: number
  maxRetryMs?: number
}

const CLOSED = 2
const ACTIVE = new Set(["queued", "running", "paused"])

export function jobStreamUrl(moduleId?: string | null, jobId?: string | null): string {
  const params = new URLSearchParams()
  if (moduleId) params.set("moduleId", moduleId)
  if (jobId) params.set("jobId", jobId)
  const query = params.toString()
  return `/api/jobs/stream${query ? `?${query}` : ""}`
}

async function defaultFetchJson(url: string): Promise<JobDto | null> {
  const res = await fetch(url, { cache: "no-store" })
  if (!res.ok) return null
  return (await res.json()) as JobDto
}

/** Starts the stream; the returned function closes it and every timer. */
export function startJobStreamClient(options: JobStreamClientOptions): () => void {
  const pollAfterMs = options.pollAfterMs ?? 3000
  const pollMs = options.pollMs ?? 3000
  const maxRetryMs = options.maxRetryMs ?? 30_000
  let retryMs = options.retryMs ?? 1000
  const makeSource: EventSourceFactory =
    options.eventSource ?? ((url) => new EventSource(url) as unknown as EventSourceLike)
  const fetchJson = options.fetchJson ?? defaultFetchJson

  let stopped = false
  let source: EventSourceLike | null = null
  let state: JobConnection = "connecting"
  let pollStart: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  /** Newest known status of each job; decides what to poll. */
  const known = new Map<string, string>()
  if (options.jobId) known.set(options.jobId, "running")

  function setState(next: JobConnection) {
    if (state === next) return
    state = next
    options.onConnection?.(next)
  }

  function deliver(job: JobDto) {
    known.set(job.id, job.status)
    options.onJob(job)
  }

  async function pollOnce() {
    const ids = [...known.entries()].filter(([, status]) => ACTIVE.has(status)).map(([id]) => id)
    for (const id of ids) {
      try {
        const job = await fetchJson(`/api/jobs/${encodeURIComponent(id)}`)
        if (stopped || state === "live") return
        if (job) deliver(job)
      } catch {
        // Offline: the next tick tries again.
      }
    }
  }

  function startPolling() {
    if (pollTimer || stopped) return
    setState("polling")
    void pollOnce()
    pollTimer = setInterval(() => void pollOnce(), pollMs)
  }

  function stopPolling() {
    if (pollStart) clearTimeout(pollStart)
    if (pollTimer) clearInterval(pollTimer)
    pollStart = null
    pollTimer = null
  }

  function schedulePolling() {
    if (pollStart || pollTimer || stopped) return
    pollStart = setTimeout(() => {
      pollStart = null
      startPolling()
    }, pollAfterMs)
  }

  function open() {
    if (stopped) return
    const es = makeSource(jobStreamUrl(options.moduleId, options.jobId))
    source = es
    es.onopen = () => {
      if (stopped || source !== es) return
      retryMs = options.retryMs ?? 1000
      stopPolling()
      setState("live")
    }
    es.addEventListener("job", (event) => {
      if (stopped || source !== es) return
      try {
        deliver(JSON.parse(event.data) as JobDto)
      } catch {
        // A malformed event is skipped; the next one carries the full state anyway.
      }
    })
    es.onerror = () => {
      if (stopped || source !== es) return
      if (state !== "polling") setState("reconnecting")
      schedulePolling()
      if (es.readyState === CLOSED) {
        es.close()
        source = null
        retryTimer = setTimeout(() => {
          retryTimer = null
          open()
        }, retryMs)
        retryMs = Math.min(maxRetryMs, retryMs * 2)
      }
    }
  }

  open()

  return () => {
    stopped = true
    stopPolling()
    if (retryTimer) clearTimeout(retryTimer)
    source?.close()
    source = null
  }
}
