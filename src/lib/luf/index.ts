/**
 * Learning Unit Framework (LUF) 1.0: schema, expression language, scoring, session state machine,
 * rating mapping and validators. Pure TypeScript: no React, no DB, no network.
 */
export { LUF_VERSION, LIMITS, BLOCK_TYPES, DISPLAY_BLOCK_TYPES, CLOSED_BLOCK_TYPES, OPEN_BLOCK_TYPES, DYNAMIC_BLOCK_TYPES, STEP_KINDS, PATTERN_IDS, KNOWLEDGE_TYPES, COGNITIVE_LEVELS, countWords, isValidFormat } from "./limits"

export { unitSchema, stepSchema, blockSchema, blockSchemas, variableSchema, sourceSchema, feedbackSchema, rubricCriterionSchema, lufJsonSchema, VARIABLE_NAME_RE } from "./schema"
export type * from "./types"

export * from "./expr"
export { orderVariables, resolveVariables, variableDependencies, type ResolvedVariables, type VariableIssue, type VariableOrder } from "./variables"
export { formatValue, formatNumber, type FormatOptions } from "./format"

export {
  isClosedBlock, isOpenBlock, isInputBlock, isDisplayBlock, isDynamicBlock,
  isScored, pointsOf, maxAttemptsOf, maxScoreOf, walkBlocks, type BlockLocation,
} from "./blocks"

export {
  scoreBlock, answerSchemas, isAnswerComplete, normalizeText, matchesAccept, parseNumeric, numericExpected,
  longestCorrectSubsequence, isMultipleChoice, HIGHLIGHT_HIT_SHARE,
  scoreChoice, scoreTrueFalse, scoreCloze, scoreNumeric, scoreOrder, scoreMatch, scoreCategorize,
  scoreLabel, scoreTableFill, scoreHighlight, scoreTimeline, scoreStepper,
  type ScoreContext,
} from "./scoring"

export {
  createSession, sessionReducer, reduceSession, primaryButton, currentStep, visibleBlocks, isBlockVisible,
  hintsShown, feedbackText, pendingOpenBlocks, unitScore, blockReader, blockState,
  type SessionState, type SessionAction, type BlockState, type BlockStatus, type LufEvent, type PrimaryButton, type PrimaryLabel,
} from "./session"

export {
  ratingForOutcome, adjustForConfidence, affectsSchedule, ratingsForUnit,
  type FsrsRating, type Confidence, type BlockOutcome, type RatingAdjustment, type RecordedBlockResult, type ElementRating, type UnitRatings,
} from "./rating"

export { PATTERNS, patternsForKnowledgeType, choosePattern, matchPatternSequence, type PatternDef, type PatternStep } from "./patterns"

export * from "./validate"

export { GOLDEN_UNITS } from "./examples"
