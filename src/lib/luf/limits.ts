/** Format limits of LUF 1.0 (spec 5.2 and 6). One place, used by schema and validators. */
export const LUF_VERSION = "1.0" as const

export const LIMITS = {
  minSteps: 2,
  maxSteps: 6,
  maxBlocksPerStep: 5,
  maxTextWords: 60,
  maxTableRows: 5,
  maxTableCols: 6,
  minMinutes: 3,
  maxMinutes: 8,
  maxExprLength: 500,
  maxExprDepth: 40,
  maxVariables: 20,
  maxOptions: 6,
  maxOrderItems: 8,
  maxPairs: 6,
  maxBuckets: 4,
  maxCategorizeItems: 10,
  maxRegions: 8,
  maxRubricCriteria: 6,
  maxHints: 3,
  maxSources: 8,
  maxPlotSeries: 2,
  maxStateCases: 6,
  maxRevealBlocks: 3,
  maxStepperSteps: 8,
  maxAttempts: 5,
  defaultAttempts: 2,
  defaultPoints: 1,
} as const

export const DISPLAY_BLOCK_TYPES = ["text", "callout", "figure", "formula", "code", "table", "reveal"] as const
export const CLOSED_BLOCK_TYPES = [
  "choice", "true_false", "cloze", "numeric", "order", "match", "categorize",
  "label", "table_fill", "highlight", "timeline", "stepper",
] as const
export const OPEN_BLOCK_TYPES = ["short_answer", "long_answer", "code_answer", "self_explain"] as const
export const DYNAMIC_BLOCK_TYPES = ["slider", "meter", "value", "plot", "state_text"] as const
export const BLOCK_TYPES = [
  ...DISPLAY_BLOCK_TYPES, ...CLOSED_BLOCK_TYPES, ...OPEN_BLOCK_TYPES, ...DYNAMIC_BLOCK_TYPES,
] as const

export const STEP_KINDS = ["intro", "explore", "practice", "check", "reflect"] as const
export const PATTERN_IDS = [
  "playground", "predict_reveal", "worked_example", "sort_and_classify", "build_the_structure",
  "case_walkthrough", "argument_builder", "error_hunt", "compare_contrast", "produce_and_review",
] as const
export const KNOWLEDGE_TYPES = [
  "fact", "concept", "structure", "principle", "procedure", "case", "argument", "production",
] as const
export const BLOOM_LEVELS = ["remember", "understand", "apply", "analyze", "evaluate", "create"] as const

/** Words in a Markdown string: whitespace separated tokens that contain a letter or digit. */
export function countWords(md: string): number {
  return md.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length
}

/** A format string must contain `{value}` and no other brace. */
export function isValidFormat(format: string): boolean {
  if (!format.includes("{value}")) return false
  return !format.split("{value}").join("").match(/[{}]/)
}
