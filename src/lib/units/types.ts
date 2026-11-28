import type { LufUnit, PatternId, StepKind, ValidationIssue, BlockType } from "@/lib/luf"
import type { ValidationRecord, ValidatorCheck } from "@/lib/model"
import type { LlmUsage } from "@/lib/llm/types"

/**
 * Types of the unit generator (F08, concept 7.1). The pipeline works on one
 * *group*: one to three knowledge elements of the same type of one topic, one
 * pattern, one unit.
 */

/** Stage keys of the unit job (`progress.stage`); the UI translates them (the job also sends an English `label`). */
export const UNIT_JOB_STAGES = {
  choosing: "choosing_pattern",
  planning: "planning_unit",
  writing: "writing_unit",
  validating: "validating_unit",
  repairing: "repairing_unit",
  done: "done",
} as const
export type UnitStage = (typeof UNIT_JOB_STAGES)[keyof typeof UNIT_JOB_STAGES]

/** English fallback labels of the stages (shown when the UI has no translation yet). */
export const UNIT_STAGE_LABELS: Record<UnitStage, string> = {
  choosing_pattern: "Choosing a unit pattern",
  planning_unit: "Planning the unit",
  writing_unit: "Writing the unit",
  validating_unit: "Checking the unit",
  repairing_unit: "Repairing the unit",
  done: "Done",
}

/** What the mistake diagnosis hands over (F18 `RemedialRequest`, `kind: "unit"`). */
export type RemedialUnitRequest = {
  kind: "unit"
  cause: string
  topicId: string
  elementIds: string[]
  focus: string
  pattern: string | null
}

/** One variable of the outline: a constant or input (`initial`, with a slider range) or a formula (`expr`). */
export type OutlineVariable = {
  name: string
  initial?: number | string | boolean
  expr?: string
  /** Slider range of an input variable; used to evaluate the formulas over the whole range. */
  min?: number
  max?: number
  step?: number
}

export type OutlineStep = { kind: StepKind; title: string; blocks: BlockType[]; purpose?: string }

/** The outline of stage 3 as the model returns it (chunk references are the tags of the prompt). */
export type UnitOutline = {
  title: string
  goal: string
  steps: OutlineStep[]
  variables: OutlineVariable[]
  /** Chunk tags (C1..Cn) the unit relies on. */
  chunks: string[]
  unmetNeed?: string
}

export type OutlineIssue = { path: string; code: string; message: string }

/** A validated outline: the chunk tags resolved to real chunk ids. */
export type ValidOutline = UnitOutline & { chunkIds: string[] }

export type ChunkRef = { tag: string; chunk: import("@/lib/knowledge/types").PromptChunk }

/** The failure of a stage that is not a validator check. */
export type PipelineFailureStage = ValidatorCheck | "outline" | "write" | "repair"

/**
 * `unit.validation`: the concept's record plus what only units need. `passed` is
 * true only on a `ready` unit. A draft carries the failing stage and the issues;
 * `retryable` marks a draft that only waits for a model call that did not run
 * (budget, outage), which a later job validates instead of discarding.
 */
export type UnitValidationRecord = ValidationRecord & {
  failedStage?: PipelineFailureStage
  reason?: string
  retryable?: boolean
  /** The grounding check did not run (small-model mode): the unit is `unverified`. */
  unverified?: boolean
  /** The last issues of a failed or waiting unit, capped. */
  issues?: ValidationIssue[]
  outlineRepairs?: number
  blindSolve?: { checked: number; agreed: number; skipped: number; failed: number }
  grounding?: { checked: number; passed: number; skipped: boolean }
  generatedBy?: string
  /** Discarded: plain questions were requested for the same elements instead. */
  fellBackToQuestions?: boolean
  /** Code had to fill in what the model left out (see `normalizeUnit`). */
  normalised?: { elementFallbacks: number; sourcesFilled: boolean }
  /** A flagged unit was re-validated (9.2). */
  revalidation?: { at: string; passed: boolean; reason?: string }
}

export type PipelineMetrics = {
  /** Validator pass on the first write (no repair needed). */
  firstTry: boolean
  repairs: 0 | 1
  outlineRepairs: 0 | 1
  blindSolve: { checked: number; agreed: number; skipped: number; failed: number }
  grounding: { checked: number; passed: number; skipped: boolean }
  usage: LlmUsage
}

export type { LufUnit, PatternId, ValidationIssue }
