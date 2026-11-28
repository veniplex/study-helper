import type { JobDto } from "./ai-job-dto"

/**
 * Server-Sent Events for the job API (`GET /api/jobs/stream`).
 *
 * Delivery is poll-based fan-out: one short query per client every `pollMs`,
 * no connection is held between polls (a LISTEN/NOTIFY connection per client
 * would pin a pool slot each; a shared listener is more machinery than a
 * self-hosted instance needs). A client sees an event when a job's state
 * changed since the last poll, plus a full snapshot on connect.
 *
 * Wire format: `event: job` with a `JobDto` as JSON `data`, `id` increasing,
 * `: ping` comments as keep-alive. The stream ends on client abort, and after
 * `maxMs` so proxies and idle connections are recycled (the client reconnects
 * and gets a fresh snapshot; `retry:` tells the browser to do so).
 */

export type JobStreamOptions = {
  /** Returns the user's jobs worth sending: active ones and recently changed ones. */
  fetchJobs: () => Promise<JobDto[]>
  signal: AbortSignal
  pollMs?: number
  keepAliveMs?: number
  maxMs?: number
  /** Test seam. */
  now?: () => number
}

const encoder = new TextEncoder()

function signature(job: JobDto): string {
  return `${job.updatedAt}|${job.status}|${job.progress.done}/${job.progress.total}|${job.progress.stage}`
}

/** Sleeps `ms` or until the signal aborts, whichever comes first. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    signal.addEventListener("abort", done, { once: true })
  })
}

export function createJobStream(opts: JobStreamOptions): ReadableStream<Uint8Array> {
  const pollMs = opts.pollMs ?? 1500
  const keepAliveMs = opts.keepAliveMs ?? 15_000
  const maxMs = opts.maxMs ?? 5 * 60_000
  const now = opts.now ?? Date.now
  const inner = new AbortController()
  const onAbort = () => inner.abort()
  if (opts.signal.aborted) inner.abort()
  else opts.signal.addEventListener("abort", onAbort, { once: true })

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const started = now()
      let lastSent = started
      let counter = 0
      const seen = new Map<string, string>()
      const write = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text))
        } catch {
          inner.abort() // the consumer is gone
        }
      }
      write("retry: 3000\n\n")
      try {
        while (!inner.signal.aborted && now() - started < maxMs) {
          let jobs: JobDto[] = []
          try {
            jobs = await opts.fetchJobs()
          } catch (error) {
            console.error("[jobs/stream] poll failed", error)
          }
          for (const job of jobs) {
            const sig = signature(job)
            if (seen.get(job.id) === sig) continue
            seen.set(job.id, sig)
            counter++
            lastSent = now()
            write(`id: ${counter}\nevent: job\ndata: ${JSON.stringify(job)}\n\n`)
          }
          if (now() - lastSent >= keepAliveMs) {
            lastSent = now()
            write(": ping\n\n")
          }
          await sleep(pollMs, inner.signal)
        }
      } finally {
        opts.signal.removeEventListener("abort", onAbort)
        try {
          controller.close()
        } catch {
          // already closed by cancel()
        }
      }
    },
    cancel() {
      inner.abort()
    },
  })
}

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  // nginx and similar proxies must not buffer the stream.
  "X-Accel-Buffering": "no",
} as const
