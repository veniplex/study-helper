import type { z } from "zod"
import type {
  BLOCK_TYPES,
  CLOSED_BLOCK_TYPES,
  DISPLAY_BLOCK_TYPES,
  DYNAMIC_BLOCK_TYPES,
  KNOWLEDGE_TYPES,
  OPEN_BLOCK_TYPES,
  PATTERN_IDS,
  STEP_KINDS,
} from "./limits"
import type { blockSchema, feedbackSchema, rubricCriterionSchema, sourceSchema, stepSchema, unitSchema, variableSchema } from "./schema"

export type LufUnit = z.infer<typeof unitSchema>
export type LufStep = z.infer<typeof stepSchema>
export type LufBlock = z.infer<typeof blockSchema>
export type LufVariable = z.infer<typeof variableSchema>
export type LufSource = z.infer<typeof sourceSchema>
export type LufFeedback = z.infer<typeof feedbackSchema>
export type RubricCriterion = z.infer<typeof rubricCriterionSchema>

export type BlockType = (typeof BLOCK_TYPES)[number]
export type DisplayBlockType = (typeof DISPLAY_BLOCK_TYPES)[number]
export type ClosedBlockType = (typeof CLOSED_BLOCK_TYPES)[number]
export type OpenBlockType = (typeof OPEN_BLOCK_TYPES)[number]
export type DynamicBlockType = (typeof DYNAMIC_BLOCK_TYPES)[number]
export type StepKind = (typeof STEP_KINDS)[number]
export type PatternId = (typeof PATTERN_IDS)[number]
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number]

export type BlockOfType<T extends BlockType> = Extract<LufBlock, { type: T }>
export type ClosedBlock = BlockOfType<ClosedBlockType>
export type OpenBlock = BlockOfType<OpenBlockType>
/** Blocks that carry `scored`, `points`, `feedback`, `max_attempts`. */
export type InputBlock = ClosedBlock | OpenBlock

/** The input block types a stepper step may hold. */
export type StepperInputBlock = Extract<BlockOfType<"stepper">["steps"][number], { input: unknown }>["input"]

/** A `{start, end}` range, end exclusive, in characters of the highlight text or code. */
export interface TextRange {
  start: number
  end: number
}

/** Stored/transported answer shape per closed block type. */
export interface AnswerMap {
  /** Selected option ids. */
  choice: string[]
  /** statement id to the learner's verdict. */
  true_false: Record<string, boolean>
  /** gap id to the typed or chosen text. */
  cloze: Record<string, string>
  /** What the learner typed, such as "12,5 kg", or a number. */
  numeric: string | number
  /** Item ids in the learner's order. */
  order: string[]
  /** left id to right id. */
  match: Record<string, string>
  /** item id to bucket id. */
  categorize: Record<string, string>
  /** region id to the typed or chosen name. */
  label: Record<string, string>
  /** blank id to the typed or chosen text. */
  table_fill: Record<string, string>
  /** Selected ranges. */
  highlight: TextRange[]
  /** Event ids in the learner's order. */
  timeline: string[]
  /** Input block id of the step to that block's answer. */
  stepper: Record<string, unknown>
}
export type AnswerOf<T extends ClosedBlockType> = AnswerMap[T]

export interface ScorePart {
  /** Option, statement, gap, pair (left id), item, region, blank, target or step input id. */
  id: string
  score: number
  maxScore: number
  correct: boolean
}

/** Uniform result of scoring a closed block. `sum(parts.score) === score` always holds. */
export interface ScoreResult {
  score: number
  maxScore: number
  /** Fully correct. */
  correct: boolean
  parts: ScorePart[]
}
