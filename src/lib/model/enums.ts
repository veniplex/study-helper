/**
 * Closed value sets of the 2.0 data model (concept sections 3, 4, 5.4, 7, 8.1).
 * Columns store these as plain `text` typed with `$type<...>()`, like every
 * other enum-like column in the schema; the arrays are the single source for
 * validation (zod enums, UI pickers) in later packages.
 */

/** Section 3: the eight subject-agnostic knowledge types. */
export const KNOWLEDGE_TYPES = [
  "fact",
  "concept",
  "structure",
  "principle",
  "procedure",
  "case",
  "argument",
  "production",
] as const
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number]

/** Section 3: `exam.format`. Stored on `module_goal.format`. */
export const EXAM_FORMATS = [
  "written",
  "oral",
  "multiple_choice",
  "open_book",
  "practical",
  "project_defence",
  "essay",
] as const
export type ExamFormat = (typeof EXAM_FORMATS)[number]

/** Section 3: renderers a course can enable. */
export const NOTATIONS = ["latex", "code", "chem", "ipa", "music"] as const
export type Notation = (typeof NOTATIONS)[number]

export const TERMINOLOGY_STRICTNESS = ["low", "medium", "high"] as const
export type TerminologyStrictness = (typeof TERMINOLOGY_STRICTNESS)[number]

/**
 * Lifecycle shared by knowledge elements, items and units (8.1). Only `ready`
 * is learner-visible; `flagged` leaves the session queue at once (9.2);
 * `retired` replaces hard deletes so attempts and memory states keep their
 * subject.
 */
export const CONTENT_STATUSES = ["draft", "ready", "flagged", "retired"] as const
export type ContentStatus = (typeof CONTENT_STATUSES)[number]

/**
 * Where a knowledge element or item came from. Only `generated` and
 * `original_exam` are bound by "no source, no visibility"; see
 * `requiresSources` in ./mappers.
 */
export const CONTENT_ORIGINS = ["generated", "legacy", "anki", "manual", "original_exam"] as const
export type ContentOrigin = (typeof CONTENT_ORIGINS)[number]

/** Knowledge elements cannot be imported from Anki or exams directly. */
export const KNOWLEDGE_ELEMENT_ORIGINS = ["generated", "legacy", "manual"] as const
export type KnowledgeElementOrigin = (typeof KNOWLEDGE_ELEMENT_ORIGINS)[number]

export const ITEM_KINDS = ["card", "question"] as const
export type ItemKind = (typeof ITEM_KINDS)[number]

/** F07 cognitive levels; default mix per topic 30/40/30. */
export const COGNITIVE_LEVELS = ["recall", "understand", "apply"] as const
export type CognitiveLevel = (typeof COGNITIVE_LEVELS)[number]

/** Section 5.4 unit patterns. */
export const UNIT_PATTERNS = [
  "playground",
  "predict_reveal",
  "worked_example",
  "sort_and_classify",
  "build_the_structure",
  "case_walkthrough",
  "argument_builder",
  "error_hunt",
  "compare_contrast",
  "produce_and_review",
] as const
export type UnitPattern = (typeof UNIT_PATTERNS)[number]

/** Section 7.2 validators, in their run order. */
export const VALIDATOR_CHECKS = [
  "schema",
  "references",
  "expressions",
  "answer_keys",
  "solvability",
  "grounding",
  "language_length",
  "pattern_rules",
] as const
export type ValidatorCheck = (typeof VALIDATOR_CHECKS)[number]

/** F02: a topic without enough material is `thin` instead of invented. */
export const TOPIC_STATUSES = ["ok", "thin"] as const
export type TopicStatus = (typeof TOPIC_STATUSES)[number]

/**
 * What the learner did to a topic of the map (`PATCH /topics/{id}`). `deleted`
 * and merged topics stay as tombstones so a rebuild does not bring them back.
 */
export const TOPIC_LEARNER_STATES = ["active", "not_relevant", "deleted"] as const
export type TopicLearnerState = (typeof TOPIC_LEARNER_STATES)[number]

/** Attributes of a topic the learner can edit; a rebuild keeps the edited ones. */
export const TOPIC_EDIT_FIELDS = ["title", "summary", "order", "parent"] as const
export type TopicEditField = (typeof TOPIC_EDIT_FIELDS)[number]

/**
 * Every object a polymorphic `owner_type` column can point at. Each table
 * narrows this to the subset it accepts (below).
 */
export const OWNER_TYPES = [
  "knowledge_element",
  "item",
  "unit",
  "topic",
  "mock_exam",
  "grading",
] as const
export type OwnerType = (typeof OWNER_TYPES)[number]

/** Objects that carry grounding (`source_ref`). */
export const SOURCE_OWNER_TYPES = ["knowledge_element", "item", "unit", "topic", "grading"] as const
export type SourceOwnerType = (typeof SOURCE_OWNER_TYPES)[number]

/**
 * What an attempt was made on: an item, a unit (block attempts carry
 * `block_id`), a whole mock exam, or a knowledge element / topic for the
 * explain-it (F15) and free-recall (F14) checks.
 */
export const ATTEMPT_OWNER_TYPES = [
  "item",
  "unit",
  "mock_exam",
  "knowledge_element",
  "topic",
] as const
export type AttemptOwnerType = (typeof ATTEMPT_OWNER_TYPES)[number]

/** Anything generated can be flagged (principle 7). */
export const FLAG_OWNER_TYPES = ["knowledge_element", "item", "unit", "topic", "grading"] as const
export type FlagOwnerType = (typeof FLAG_OWNER_TYPES)[number]

export const FLAG_REASONS = ["wrong", "unclear", "off_topic", "duplicate"] as const
export type FlagReason = (typeof FLAG_REASONS)[number]

/** FSRS ratings by name; the numeric value (1..4) is what ts-fsrs and the DB use. */
export const FSRS_RATINGS = { again: 1, hard: 2, good: 3, easy: 4 } as const
export type FsrsRatingName = keyof typeof FSRS_RATINGS
export type FsrsRating = (typeof FSRS_RATINGS)[FsrsRatingName]

/** FSRS card state as stored in `state` (same encoding as `flashcard.state`). */
export const FSRS_STATES = { new: 0, learning: 1, review: 2, relearning: 3 } as const
export type FsrsStateName = keyof typeof FSRS_STATES

/** Learner self-report asked before revealing a result (7.4). */
export const ATTEMPT_CONFIDENCES = ["guess", "unsure", "sure"] as const
export type AttemptConfidence = (typeof ATTEMPT_CONFIDENCES)[number]

/** Rubric criterion status in a grading result (7.3). */
export const CRITERION_STATUSES = ["met", "partly", "missing"] as const
export type CriterionStatus = (typeof CRITERION_STATUSES)[number]

/** Who produced a grading: F13, the learner (low confidence / dispute), or code. */
export const GRADERS = ["ai", "self", "rule"] as const
export type Grader = (typeof GRADERS)[number]

/** Section 4: the AI function catalogue. */
export const AI_FUNCTIONS = {
  F01: "extract_and_transcribe",
  F02: "build_topic_map",
  F03: "extract_knowledge_elements",
  F04: "detect_course_profile",
  F05: "analyse_past_exams",
  F06: "generate_recall_cards",
  F07: "generate_questions",
  F08: "generate_unit",
  F09: "compose_mock_exam",
  F10: "elaboration_prompts",
  F11: "memory_aid",
  F12: "adapt_item",
  F13: "grade_open_answer",
  F14: "free_recall_check",
  F15: "explain_it_gap_analysis",
  F16: "oral_examiner",
  F17: "tutor_chat",
  F18: "diagnose_mistakes",
  F19: "estimate_effort",
  F20: "insight_narrative",
} as const
export type AiFunctionId = keyof typeof AI_FUNCTIONS
export const AI_FUNCTION_IDS = Object.keys(AI_FUNCTIONS) as AiFunctionId[]

/**
 * `paused` is a budget stop (gateway `budget_exceeded`): the job keeps its
 * progress and continues when it is resumed. It does not hold the dedupe key.
 */
export const AI_JOB_STATUSES = [
  "queued",
  "running",
  "paused",
  "completed",
  "failed",
  "canceled",
] as const
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number]

/** Statuses during which an `ai_job.dedupe_key` is held (partial unique index). */
export const AI_JOB_ACTIVE_STATUSES = [
  "queued",
  "running",
] as const satisfies readonly AiJobStatus[]

/** Concept material status (8.1); the DB keeps the finer `ExtractionStatus`. */
export const CONCEPT_MATERIAL_STATUSES = ["uploaded", "processing", "mapped", "failed"] as const
export type ConceptMaterialStatus = (typeof CONCEPT_MATERIAL_STATUSES)[number]

/** `material_chunk.level`: 0 = leaf chunk of raw text, >0 = summary rows. */
export const CHUNK_LEVELS = { leaf: 0, section: 1, document: 2 } as const

export const LOCATOR_KINDS = ["page", "slide", "timestamp", "line"] as const
export type LocatorKind = (typeof LOCATOR_KINDS)[number]

/** Kinds of work on a plan day (section 7.4: learn → consolidate → simulate). */
export const PLAN_TASK_KINDS = ["learn", "consolidate", "simulate", "review"] as const
export type PlanDayTaskKind = (typeof PLAN_TASK_KINDS)[number]
