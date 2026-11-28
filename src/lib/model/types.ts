/**
 * Shapes of the 2.0 jsonb columns. JSON keys are camelCase like every other
 * jsonb column in the schema (e.g. `GoalConfig`), not the snake_case of the
 * concept's examples. The LUF types are deliberate placeholders; the LUF
 * package replaces them with the real document and block types.
 */
import type {
  CriterionStatus,
  KnowledgeType,
  LocatorKind,
  Notation,
  PlanDayTaskKind,
  TerminologyStrictness,
  ValidatorCheck,
} from "./enums"

export type LufDocument = Record<string, unknown>

export type LufBlock = Record<string, unknown>

/**
 * Where a chunk (or figure) sits in its material. Pages, slides and lines are
 * 1-based; timestamps are seconds from the start of the recording. `end` is
 * inclusive and omitted for a single position. `label` is the ready-to-render
 * text of a source pill ("slide 12", "p. 4–5", "12:30").
 */
export type ChunkLocator = {
  kind: LocatorKind
  start: number
  end?: number
  label: string
}

/** A citation as it travels in function contracts and grading results (4.5, 7.3). */
export type SourceCitation = {
  chunkId: string
  materialId: string
  locator?: ChunkLocator
}

/**
 * The subject-specific course profile (section 3), stored on `module.profile`.
 * `language` is the `module.language` column and exam settings live on the
 * module's goals (`module_goal.format`, `duration_min`, `config`), because a
 * course can have several exams.
 */
export type CourseProfile = {
  knowledgeMix?: Partial<Record<KnowledgeType, number>>
  notations?: Notation[]
  answerConventions?: string
  terminologyStrictness?: TerminologyStrictness
  /** ISO timestamp of the last F04 run. */
  detectedAt?: string
  /** Keys the learner changed by hand; F04 must not overwrite them. */
  userEdited?: string[]
}

/** Free-form typed details of a knowledge element (section 3 `details`). */
export type KnowledgeElementDetails = Record<string, unknown>

export type CardPayload = {
  front: string
  back: string
}

/**
 * A question is one LUF input block, so questions, unit blocks and mock exam
 * parts share one renderer and one scoring implementation.
 */
export type QuestionPayload = {
  block: LufBlock
  explanation?: string
  /** Point weight in a mock exam; defaults to the block's `points`. */
  points?: number
}

export type ItemPayload = CardPayload | QuestionPayload

/** Result of the validators (7.2) for an item or a unit. */
export type ValidationRecord = {
  passed: boolean
  checks: { check: ValidatorCheck; ok: boolean; errors?: string[] }[]
  /** Repair calls used (0 or 1, see 7.1 step 5). */
  repairs: number
  /** ISO timestamp. */
  validatedAt: string
}

export type GradingCriterion = {
  id: string
  status: CriterionStatus
  points: number
  /** Literal quote from the answer for `met` and `partly`, else null. */
  evidence: string | null
}

/** F13 / F16 grading result (7.3). */
export type GradingResult = {
  blockId?: string
  score: number
  maxScore: number
  criteria: GradingCriterion[]
  feedback: { right: string | null; missing: string | null; wrong: string | null }
  sources: SourceCitation[]
  confidence: number
}

export type MockExamQuestion = {
  itemId: string
  position: number
  points: number
  topicId?: string | null
}

/** F09 output: ordered questions, points and a time limit. */
export type MockExamComposition = {
  questions: MockExamQuestion[]
  timeLimitMin: number
  pointsTotal: number
}

export type MockExamResult = {
  score: number
  maxScore: number
  perTopic: Record<string, { score: number; maxScore: number }>
}

export type PlanDayTask = {
  id: string
  kind: PlanDayTaskKind
  moduleId: string
  topicId?: string | null
  unitId?: string | null
  mockExamId?: string | null
  minutes: number
  done: boolean
}

/** What an AI job works on. `ids` are rows of the table named by `kind`. */
export type AiJobInputRef = {
  kind:
    | "module"
    | "material"
    | "topic"
    | "knowledge_element"
    | "item"
    | "unit"
    | "attempt"
    | "mock_exam"
  ids: string[]
  params?: Record<string, unknown>
}

export type AiJobProgress = {
  done: number
  total: number
  /** The line the UI shows while the job runs ("Building topic map"). */
  label?: string
  /**
   * Machine-readable stage key the UI translates (see `JOB_STAGES` in
   * `src/lib/jobs/ai-job.ts`), e.g. "building_topic_map".
   */
  stage?: string
  /** Stage details for the UI line, e.g. the topic being processed. */
  detail?: Record<string, string | number>
}

export type AiJobUsage = {
  inputTokens: number
  outputTokens: number
  calls: number
  /** "providerId:modelId" per call model, summed. */
  byModel?: Record<string, { inputTokens: number; outputTokens: number }>
}

/** Exam-specific profile parts kept in `module_goal.config` (see GoalConfig). */
export type ExamStyleProfile = {
  questionStyles?: string[]
  aidsAllowed?: boolean
  /** F05 point weights per question style. */
  pointWeights?: Record<string, number>
}
