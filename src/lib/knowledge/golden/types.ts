import type { ChunkLocator, KnowledgeType } from "@/lib/model"
import type { PromptChunk } from "../types"

/**
 * Golden mini-courses (concept 9.1): small synthetic courses from different
 * fields, written for this repository (no third-party material), as chunk
 * fixtures with locators. Each also carries what a good F02/F03 run should
 * find, so that tests can script a fake model with it and the eval script can
 * compare a real model against it.
 */

export type GoldenChunk = {
  text: string
  locator: ChunkLocator
  headingPath: string[]
}

export type GoldenMaterial = { name: string; chunks: GoldenChunk[] }

export type GoldenElement = {
  type: KnowledgeType
  title: string
  statement: string
  details?: Record<string, string | number | boolean | string[]>
  prerequisiteTitles?: string[]
  difficulty: number
  /** 1-based positions among the TOPIC's chunks (the tags F03 sees as C1, C2, ...). */
  sources: number[]
}

export type GoldenTopic = {
  key: string
  title: string
  summary: string
  parentKey: string | null
  prerequisiteKeys: string[]
  weight: number
  /** 1-based positions among ALL chunks of the course in reading order (the tags F02 sees). */
  chunks: number[]
  thin: boolean
  elements: GoldenElement[]
}

export type GoldenCourse = {
  id: string
  field: string
  language: string
  materials: GoldenMaterial[]
  topics: GoldenTopic[]
}

/** The course's chunks in reading order, as the functions take them (ids are `${course}-c${n}`). */
export function goldenPromptChunks(course: GoldenCourse): PromptChunk[] {
  const out: PromptChunk[] = []
  for (const [m, material] of course.materials.entries()) {
    for (const chunk of material.chunks) {
      out.push({
        id: `${course.id}-c${out.length + 1}`,
        text: chunk.text,
        materialId: `${course.id}-m${m + 1}`,
        materialName: material.name,
        locator: chunk.locator,
        headingPath: chunk.headingPath,
      })
    }
  }
  return out
}

/** What a perfect F02 returns for the whole course (single window; chunk tags C1..Cn). */
export function goldenTopicMapOutput(course: GoldenCourse) {
  return {
    topics: course.topics.map((t) => ({
      key: t.key,
      title: t.title,
      summary: t.summary,
      parentKey: t.parentKey,
      prerequisiteKeys: t.prerequisiteKeys,
      weight: t.weight,
      chunks: t.chunks.map((n) => `C${n}`),
      thin: t.thin,
    })),
  }
}

/** What a perfect F03 returns for one topic (tags relative to the topic's chunks). */
export function goldenElementsOutput(topic: GoldenTopic) {
  return {
    elements: topic.elements.map((e) => ({
      type: e.type,
      title: e.title,
      statement: e.statement,
      details: e.details ?? {},
      prerequisiteTitles: e.prerequisiteTitles ?? [],
      difficulty: e.difficulty,
      sources: e.sources.map((n) => ({ chunk: `C${n}`, quote: "" })),
    })),
  }
}
