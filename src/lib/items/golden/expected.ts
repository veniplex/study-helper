import { goldenPromptChunks, type GoldenCourse, type GoldenTopic } from "@/lib/knowledge/golden"
import type { PromptChunk } from "@/lib/knowledge/types"
import { COGNITIVE_LEVELS, type CognitiveLevel, type KnowledgeType, type Notation } from "@/lib/model"
import { allowedCardTypes, allowedForms, type ItemBlockType } from "../forms"
import { cardTarget, levelTargets, missingByLevel, planSlots, questionTarget, type LevelCounts, type Slot } from "../mix"

/**
 * What a good F06/F07 run on a golden course (concept 9.1) must look like, as
 * data: the elements with their real chunk ids, and per topic the number of cards,
 * the number of questions, the level mix and the forms allowed per slot. The same
 * planning code as the job decides the counts, so "expected" is exactly what the
 * job asks the model for. The eval and the tests compare a run against it.
 */

export type GoldenItemElement = {
  id: string
  type: KnowledgeType
  title: string
  statement: string
  difficulty: number
  chunkIds: string[]
}

export type GoldenItemTopic = {
  key: string
  title: string
  elements: GoldenItemElement[]
  chunks: Map<string, PromptChunk>
}

export type ExpectedShape = {
  topic: string
  elements: number
  cards: number
  questions: number
  levels: LevelCounts
  /** The slots the job plans for an empty topic. */
  slots: (Slot & { forms: ItemBlockType[] })[]
  /** Card types allowed per element title. */
  cardTypes: Record<string, string[]>
}

/** The golden topics with element ids (`<course>-<topic>-e<n>`) and the chunk ids their sources point at. */
export function goldenItemTopics(course: GoldenCourse): GoldenItemTopic[] {
  const all = goldenPromptChunks(course)
  return course.topics
    .filter((t: GoldenTopic) => t.elements.length > 0)
    .map((t) => {
      const topicChunks = t.chunks.map((n) => all[n - 1] as PromptChunk)
      return {
        key: t.key,
        title: t.title,
        chunks: new Map(topicChunks.map((c) => [c.id, c])),
        elements: t.elements.map((e, i) => ({
          id: `${course.id}-${t.key}-e${i + 1}`,
          type: e.type,
          title: e.title,
          statement: e.statement,
          difficulty: e.difficulty,
          chunkIds: e.sources.map((s) => (topicChunks[s - 1] as PromptChunk).id),
        })),
      }
    })
}

export function expectedShape(course: GoldenCourse, opts: { notations?: readonly Notation[] } = {}): ExpectedShape[] {
  return goldenItemTopics(course).map((t) => {
    const levels = levelTargets(questionTarget(t.elements.length))
    const slots = planSlots({
      elements: t.elements.map((e) => ({ id: e.id, type: e.type, difficulty: e.difficulty })),
      existing: new Map(),
      missing: missingByLevel(levels, {}),
    }).map((s) => ({
      ...s,
      forms: allowedForms(t.elements.find((e) => e.id === s.elementId)!.type, s.level, { notations: opts.notations }),
    }))
    return {
      topic: t.key,
      elements: t.elements.length,
      cards: t.elements.reduce((n, e) => n + cardTarget(e.statement), 0),
      questions: slots.length,
      levels,
      slots,
      cardTypes: Object.fromEntries(t.elements.map((e) => [e.title, allowedCardTypes(e.type)])),
    }
  })
}

/** Shape problems of a set of generated items against the expectation; empty = as expected. */
export function shapeProblems(
  expected: ExpectedShape,
  actual: { cards: number; levels: Partial<Record<CognitiveLevel, number>>; questions: number }
): string[] {
  const out: string[] = []
  if (actual.cards !== expected.cards) out.push(`${expected.topic}: ${actual.cards} cards, expected ${expected.cards}`)
  if (actual.questions !== expected.questions) out.push(`${expected.topic}: ${actual.questions} questions, expected ${expected.questions}`)
  for (const l of COGNITIVE_LEVELS) {
    if ((actual.levels[l] ?? 0) !== expected.levels[l]) out.push(`${expected.topic}: ${actual.levels[l] ?? 0} ${l} questions, expected ${expected.levels[l]}`)
  }
  return out
}
