import { describe, expect, it } from "vitest"
import type { JobDto } from "./ai-job-dto"
import { createJobStream } from "./stream"

const job = (over: Partial<JobDto> = {}): JobDto => ({
  id: "j1",
  function: "F02",
  moduleId: "m1",
  status: "running",
  paused: false,
  progress: { done: 0, total: 3, stage: "building_topic_map", label: null, detail: null },
  error: null,
  usage: null,
  topics: null,
  warnings: null,
  createdAt: "2026-11-28T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  updatedAt: "2026-11-28T10:00:00.000Z",
  ...over,
})

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return text
    text += decoder.decode(value)
  }
}

describe("createJobStream", () => {
  it("sends a snapshot, then only changes, and ends after maxMs", async () => {
    const states = [
      [job()],
      [job()], // unchanged: no event
      [job({ progress: { done: 1, total: 3, stage: "extracting_elements", label: null, detail: { topic: "A" } }, updatedAt: "2026-11-28T10:00:05.000Z" })],
      [job({ status: "completed", updatedAt: "2026-11-28T10:00:09.000Z" })],
    ]
    let polls = 0
    const text = await drain(
      createJobStream({
        signal: new AbortController().signal,
        pollMs: 1,
        keepAliveMs: 10_000,
        maxMs: 40,
        fetchJobs: async () => states[Math.min(polls++, states.length - 1)]!,
      })
    )
    const events = [...text.matchAll(/event: job\ndata: (.+)\n/g)].map((m) => JSON.parse(m[1]!) as JobDto)
    expect(text.startsWith("retry: 3000")).toBe(true)
    expect(events.map((e) => e.status)).toEqual(["running", "running", "completed"])
    expect(events[1]!.progress.stage).toBe("extracting_elements")
    expect(text).toContain("id: 3")
  })

  it("sends keep-alive comments while nothing changes", async () => {
    const text = await drain(
      createJobStream({
        signal: new AbortController().signal,
        pollMs: 2,
        keepAliveMs: 5,
        maxMs: 40,
        fetchJobs: async () => [],
      })
    )
    expect(text).toContain(": ping")
  })

  it("closes when the client aborts and stops polling", async () => {
    const controller = new AbortController()
    let polls = 0
    const stream = createJobStream({
      signal: controller.signal,
      pollMs: 5,
      maxMs: 60_000,
      fetchJobs: async () => {
        polls++
        return [job()]
      },
    })
    const done = drain(stream)
    await new Promise((r) => setTimeout(r, 30))
    controller.abort()
    const text = await done
    expect(text).toContain("event: job")
    const after = polls
    await new Promise((r) => setTimeout(r, 40))
    expect(polls).toBe(after)
  })

  it("closes when the consumer cancels the stream", async () => {
    let polls = 0
    const stream = createJobStream({
      signal: new AbortController().signal,
      pollMs: 5,
      maxMs: 60_000,
      fetchJobs: async () => {
        polls++
        return []
      },
    })
    const reader = stream.getReader()
    await reader.read() // retry line
    await reader.cancel()
    const after = polls
    await new Promise((r) => setTimeout(r, 40))
    expect(polls - after).toBeLessThanOrEqual(1)
  })

  it("survives a failing poll and keeps going", async () => {
    let n = 0
    const text = await drain(
      createJobStream({
        signal: new AbortController().signal,
        pollMs: 1,
        maxMs: 30,
        fetchJobs: async () => {
          if (n++ === 0) throw new Error("db hiccup")
          return [job()]
        },
      })
    )
    expect(text).toContain("event: job")
  })
})
