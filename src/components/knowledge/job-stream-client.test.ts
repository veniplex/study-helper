import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import {
  jobStreamUrl,
  startJobStreamClient,
  type EventSourceLike,
  type JobConnection,
} from "./job-stream-client"

class FakeEventSource implements EventSourceLike {
  static instances: FakeEventSource[] = []
  readyState = 0
  onopen: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  closed = false
  private listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>()
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  close() {
    this.closed = true
    this.readyState = 2
  }
  open() {
    this.readyState = 1
    this.onopen?.(new Event("open"))
  }
  emit(job: JobDto) {
    for (const l of this.listeners.get("job") ?? [])
      l({ data: JSON.stringify(job) } as MessageEvent<string>)
  }
  /** The browser is reconnecting by itself. */
  dropAndRetry() {
    this.readyState = 0
    this.onerror?.(new Event("error"))
  }
  /** The browser gave up. */
  fail() {
    this.readyState = 2
    this.onerror?.(new Event("error"))
  }
}

function job(over: Partial<JobDto> = {}): JobDto {
  return {
    id: "j1",
    function: "F02",
    moduleId: "m1",
    status: "running",
    paused: false,
    progress: { done: 1, total: 4, stage: "building_topic_map", label: null, detail: null },
    error: null,
    usage: null,
    topics: null,
    warnings: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    updatedAt: "2026-01-01T00:00:01.000Z",
    ...over,
  }
}

const factory = (url: string) => new FakeEventSource(url)

beforeEach(() => {
  FakeEventSource.instances = []
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

describe("jobStreamUrl", () => {
  it("encodes the course and the job", () => {
    expect(jobStreamUrl("m 1", "j1")).toBe("/api/jobs/stream?moduleId=m+1&jobId=j1")
    expect(jobStreamUrl()).toBe("/api/jobs/stream")
  })
})

describe("startJobStreamClient", () => {
  it("passes job events on and reports the connection", () => {
    const onJob = vi.fn()
    const states: JobConnection[] = []
    startJobStreamClient({
      moduleId: "m1",
      onJob,
      onConnection: (s) => states.push(s),
      eventSource: factory,
    })
    const es = FakeEventSource.instances[0]!
    expect(es.url).toBe("/api/jobs/stream?moduleId=m1")
    es.open()
    es.emit(job())
    expect(states).toEqual(["live"])
    expect(onJob).toHaveBeenCalledWith(expect.objectContaining({ id: "j1" }))
  })

  it("ignores a malformed event", () => {
    const onJob = vi.fn()
    startJobStreamClient({ moduleId: "m1", onJob, eventSource: factory })
    const es = FakeEventSource.instances[0]!
    es.open()
    for (const l of (
      es as unknown as { listeners: Map<string, ((e: MessageEvent<string>) => void)[]> }
    ).listeners.get("job") ?? []) {
      l({ data: "not json" } as MessageEvent<string>)
    }
    expect(onJob).not.toHaveBeenCalled()
  })

  it("does not poll when the browser reconnects quickly", async () => {
    const fetchJson = vi.fn(async () => job())
    const states: JobConnection[] = []
    startJobStreamClient({
      jobId: "j1",
      onJob: vi.fn(),
      onConnection: (s) => states.push(s),
      eventSource: factory,
      fetchJson,
      pollAfterMs: 3000,
    })
    const es = FakeEventSource.instances[0]!
    es.open()
    es.dropAndRetry()
    await vi.advanceTimersByTimeAsync(1000)
    es.open()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchJson).not.toHaveBeenCalled()
    expect(states).toEqual(["live", "reconnecting", "live"])
  })

  it("falls back to polling the job when the stream stays down, and stops when it is back", async () => {
    const delivered: JobDto[] = []
    const fetchJson = vi.fn(async () =>
      job({
        progress: { done: 2, total: 4, stage: "building_topic_map", label: null, detail: null },
      })
    )
    const states: JobConnection[] = []
    startJobStreamClient({
      jobId: "j1",
      onJob: (j) => delivered.push(j),
      onConnection: (s) => states.push(s),
      eventSource: factory,
      fetchJson,
      pollAfterMs: 3000,
      pollMs: 2000,
    })
    const es = FakeEventSource.instances[0]!
    es.open()
    es.dropAndRetry()
    await vi.advanceTimersByTimeAsync(3100)
    expect(states).toContain("polling")
    expect(fetchJson).toHaveBeenCalledWith("/api/jobs/j1")
    expect(delivered.at(-1)?.progress.done).toBe(2)
    const calls = fetchJson.mock.calls.length

    es.open()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchJson.mock.calls.length).toBe(calls)
    expect(states.at(-1)).toBe("live")
  })

  it("opens a new stream with backoff after the browser gave up", async () => {
    startJobStreamClient({
      moduleId: "m1",
      onJob: vi.fn(),
      eventSource: factory,
      fetchJson: async () => null,
      retryMs: 1000,
      pollAfterMs: 60_000,
    })
    FakeEventSource.instances[0]!.fail()
    expect(FakeEventSource.instances[0]!.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeEventSource.instances).toHaveLength(2)
    FakeEventSource.instances[1]!.fail()
    await vi.advanceTimersByTimeAsync(1999)
    expect(FakeEventSource.instances).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeEventSource.instances).toHaveLength(3)
  })

  it("only polls jobs that are still active", async () => {
    const fetchJson = vi.fn(async (url: string) =>
      job({ id: url.split("/").pop()!, status: "completed" })
    )
    startJobStreamClient({
      moduleId: "m1",
      onJob: vi.fn(),
      eventSource: factory,
      fetchJson,
      pollAfterMs: 1000,
      pollMs: 1000,
    })
    const es = FakeEventSource.instances[0]!
    es.open()
    es.emit(job({ id: "done", status: "completed" }))
    es.emit(job({ id: "live", status: "running" }))
    es.dropAndRetry()
    await vi.advanceTimersByTimeAsync(1100)
    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(fetchJson).toHaveBeenCalledWith("/api/jobs/live")
    await vi.advanceTimersByTimeAsync(5000)
    // The polled job completed, so nothing is left to poll.
    expect(fetchJson).toHaveBeenCalledTimes(1)
  })

  it("cleans up: no timers and no stream after stop", async () => {
    const fetchJson = vi.fn(async () => job())
    const stop = startJobStreamClient({
      jobId: "j1",
      onJob: vi.fn(),
      eventSource: factory,
      fetchJson,
      pollAfterMs: 1000,
    })
    const es = FakeEventSource.instances[0]!
    es.dropAndRetry()
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(es.closed).toBe(true)
    expect(fetchJson).not.toHaveBeenCalled()
    expect(FakeEventSource.instances).toHaveLength(1)
  })
})
