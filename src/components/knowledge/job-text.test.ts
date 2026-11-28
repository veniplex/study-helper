import { createTranslator } from "next-intl"
import { describe, expect, it } from "vitest"
import de from "../../../messages/de.json"
import en from "../../../messages/en.json"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import { jobPercent, jobStageLine, jobTopicRows, type JobTranslate } from "./job-text"
import { pickJob } from "./use-job-stream"

const tEn = createTranslator({
  locale: "en",
  messages: en,
  namespace: "jobs",
}) as unknown as JobTranslate
const tDe = createTranslator({
  locale: "de",
  messages: de,
  namespace: "jobs",
}) as unknown as JobTranslate

function job(
  over: Omit<Partial<JobDto>, "progress"> & { progress?: Partial<JobDto["progress"]> } = {}
): JobDto {
  const { progress, ...rest } = over
  return {
    id: "j1",
    function: "F02",
    moduleId: "m1",
    status: "running",
    paused: false,
    progress: { done: 0, total: 0, stage: "queued", label: null, detail: null, ...progress },
    error: null,
    usage: null,
    topics: null,
    warnings: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...rest,
  }
}

describe("jobStageLine", () => {
  it.each([
    ["detecting_profile", "Looking at what kind of course this is"],
    ["building_topic_map", "Mapping topics"],
    ["checking_sources", "Checking sources"],
    ["reindexing", "Reading your files again"],
  ])("maps %s to a readable line", (stage, text) => {
    expect(jobStageLine(job({ progress: { stage } }), tEn)).toBe(text)
  })

  it("names the topic and the position while extracting", () => {
    const line = jobStageLine(
      job({
        progress: {
          stage: "extracting_elements",
          done: 5,
          total: 14,
          detail: { topic: "Elasticity", index: 3, of: 12 },
        },
      }),
      tEn
    )
    expect(line).toBe("Extracting knowledge elements for Elasticity: 3 of 12")
  })

  it("falls back to the plain stage line without a topic", () => {
    expect(jobStageLine(job({ progress: { stage: "extracting_elements" } }), tEn)).toBe(
      "Extracting knowledge elements"
    )
  })

  it("counts files that are still being read again", () => {
    expect(
      jobStageLine(
        job({ progress: { stage: "waiting_for_reindex", detail: { materials: 1 } } }),
        tEn
      )
    ).toContain("1 file left")
  })

  it("uses the job's own label for unknown stages, then a line per function", () => {
    expect(
      jobStageLine(
        job({ function: "F01", progress: { stage: "running", label: "Material 2 of 4" } }),
        tEn
      )
    ).toBe("Material 2 of 4")
    expect(jobStageLine(job({ function: "F01", progress: { stage: "running" } }), tEn)).toBe(
      "Updating page and slide references"
    )
    expect(jobStageLine(job({ function: "F06", progress: { stage: "weird" } }), tEn)).toBe(
      "Working"
    )
  })

  it("speaks about the budget when paused and is German too", () => {
    expect(jobStageLine(job({ status: "paused", paused: true }), tEn)).toBe(
      "Paused, AI budget reached"
    )
    expect(jobStageLine(job({ progress: { stage: "building_topic_map" } }), tDe)).toBe(
      "Ordnet die Themen"
    )
  })
})

describe("jobPercent and topic rows", () => {
  it("is null while the total is unknown and clamps otherwise", () => {
    expect(jobPercent(job())).toBeNull()
    expect(jobPercent(job({ progress: { done: 5, total: 14 } }))).toBe(36)
    expect(jobPercent(job({ progress: { done: 20, total: 14 } }))).toBe(100)
    expect(jobPercent(job({ status: "completed" }))).toBe(100)
  })

  it("normalises per-topic states", () => {
    const rows = jobTopicRows(
      job({
        topics: [
          { id: "a", title: "A", state: "done", ready: 4 },
          { id: "b", title: "B", state: "pending" },
          { id: "c", title: "C", state: "odd" },
        ],
      })
    )
    expect(rows.map((r) => r.state)).toEqual(["done", "pending", "pending"])
    expect(jobTopicRows(job())).toEqual([])
  })
})

describe("pickJob", () => {
  it("prefers the given id, then active jobs, then the newest", () => {
    const old = job({ id: "old", status: "completed", updatedAt: "2026-01-01T00:00:00.000Z" })
    const active = job({ id: "active", status: "running", updatedAt: "2025-12-01T00:00:00.000Z" })
    const newer = job({ id: "newer", status: "completed", updatedAt: "2026-02-01T00:00:00.000Z" })
    expect(pickJob([old, active, newer], { jobId: "old" })?.id).toBe("old")
    expect(pickJob([old, active, newer])?.id).toBe("active")
    expect(pickJob([old, newer])?.id).toBe("newer")
    expect(pickJob([old, newer], { functions: ["F03"] })).toBeNull()
  })
})
