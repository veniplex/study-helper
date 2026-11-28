import * as React from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import type { EventSourceLike } from "./job-stream-client"
import { useJobStream, type UseJobStream } from "./use-job-stream"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSource implements EventSourceLike {
  static all: FakeSource[] = []
  readyState = 0
  onopen: ((e: Event) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  closed = false
  private handlers: ((e: MessageEvent<string>) => void)[] = []
  constructor(readonly url: string) {
    FakeSource.all.push(this)
  }
  addEventListener(_type: string, l: (e: MessageEvent<string>) => void) {
    this.handlers.push(l)
  }
  close() {
    this.closed = true
  }
  send(job: JobDto) {
    for (const h of this.handlers) h({ data: JSON.stringify(job) } as MessageEvent<string>)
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

let container: HTMLDivElement
let root: Root
const seen: { latest: UseJobStream | null } = { latest: null }

const factory = (url: string) => new FakeSource(url)
const fetchJson = vi.fn(async () => null)

function Probe({ enabled = true, jobId }: { enabled?: boolean; jobId?: string }) {
  const value = useJobStream({ moduleId: "m1", jobId, enabled, eventSource: factory, fetchJson })
  React.useEffect(() => {
    seen.latest = value
  })
  return null
}

beforeEach(() => {
  FakeSource.all = []
  seen.latest = null
  container = document.createElement("div")
  root = createRoot(container)
})
afterEach(() => act(() => root.unmount()))

describe("useJobStream", () => {
  it("shows the newest state of the followed job as events arrive", async () => {
    await act(async () => root.render(<Probe jobId="j1" />))
    expect(FakeSource.all[0]!.url).toContain("jobId=j1")
    expect(seen.latest?.job).toBeNull()
    act(() => FakeSource.all[0]!.send(job()))
    expect(seen.latest?.job?.progress.done).toBe(1)
    act(() =>
      FakeSource.all[0]!.send(
        job({
          updatedAt: "2026-01-01T00:00:02.000Z",
          progress: { done: 3, total: 4, stage: "building_topic_map", label: null, detail: null },
        })
      )
    )
    expect(seen.latest?.job?.progress.done).toBe(3)
  })

  it("closes the stream on unmount and when disabled", async () => {
    await act(async () => root.render(<Probe />))
    const first = FakeSource.all[0]!
    await act(async () => root.render(<Probe enabled={false} />))
    expect(first.closed).toBe(true)
    expect(FakeSource.all).toHaveLength(1)
    await act(async () => root.render(<Probe />))
    const second = FakeSource.all[1]!
    await act(async () => root.unmount())
    expect(second.closed).toBe(true)
    root = createRoot(container)
  })
})
