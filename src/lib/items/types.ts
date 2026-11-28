import type {
  CognitiveLevel,
  ItemKind,
  KnowledgeType,
  ValidationRecord,
} from "@/lib/model"
import type { LufBlock } from "@/lib/luf"

/**
 * Item payloads of the generation package (concept 8.1: `item.payload`).
 *
 * A card is `{ front, back, cardType }`. A question is ONE LUF block plus
 * item-level metadata, so that questions, unit blocks and mock exam parts share
 * one renderer, one scoring rule and one grading path. Both may carry a `meta`
 * object (additive: renderers ignore what they do not know).
 */

export const CARD_TYPES = ["fact", "definition", "relation", "step", "example", "cloze", "contrast"] as const
export type CardType = (typeof CARD_TYPES)[number]

/** Memory aid stored on an item (F11): ungrounded, never an item of its own. */
export type MemoryAid = {
  kind: "mnemonic" | "analogy" | "example"
  text: string
  limits: string
  /** Always true. The UI decides the label ("memory aid, not from your material"). */
  ungrounded: true
  promptVersion: string
  createdAt: string
}

export type ElaborationPrompt = { kind: "why" | "relate"; text: string }

export type ItemMeta = {
  /** F12: the item this one was adapted from. */
  variantOf?: string
  /** F12: how it was adapted. */
  adaptation?: "simpler" | "harder" | "other_language" | "new_variant"
  /** The learner changed the generated content; regeneration never touches it. */
  edited?: boolean
  /** ISO language code the item is written in. */
  language?: string
  /** The LUF block type of a question (convenience for queries). */
  form?: string
  /** F10 results, cached on the item. */
  elaborations?: { prompts: ElaborationPrompt[]; promptVersion: string; createdAt: string }
  /** F11 results, newest last. */
  aids?: MemoryAid[]
}

export type GeneratedCardPayload = {
  front: string
  back: string
  cardType: CardType
  meta?: ItemMeta
}

export type GeneratedQuestionPayload = {
  block: LufBlock
  explanation?: string
  points?: number
  meta?: ItemMeta
}

export type AnyItemPayload = GeneratedCardPayload | GeneratedQuestionPayload

export type { CognitiveLevel, ItemKind, KnowledgeType }

/** One validation stage of an item, in run order (see `ITEM_STAGES`). */
export const ITEM_STAGES = ["schema", "answer_keys", "card_rules", "grounding", "blind_solve", "duplicates"] as const
export type ItemStage = (typeof ITEM_STAGES)[number]

/** Maps the item stages onto the `ValidatorCheck` names of the concept (7.2) that `ValidationRecord` knows. */
export const STAGE_CHECK: Record<Exclude<ItemStage, "duplicates">, ValidationRecord["checks"][number]["check"]> = {
  schema: "schema",
  answer_keys: "answer_keys",
  card_rules: "language_length",
  grounding: "grounding",
  blind_solve: "solvability",
}

/**
 * What is stored in `item.validation`: the concept's record plus what only
 * items need. `passed` is true only on a `ready` item; a draft carries the stage
 * that failed and why. `retryable` marks a failure that was infrastructure only
 * (a model call that did not run), so a later run re-validates instead of
 * discarding the draft.
 */
export type ItemValidationRecord = ValidationRecord & {
  /** Which stage rejected the item (absent when passed). */
  failedStage?: ItemStage
  reason?: string
  retryable?: boolean
  /** The grounding check did not run, or the element it practises is itself unverified. */
  unverified?: boolean
  /** Blind solve: how the second model answered (kept for the metrics and for debugging). */
  blindSolve?: { agreed: boolean; ambiguous?: boolean; reason?: string }
  duplicateOf?: { itemId: string | null; similarity: number | null; how: "text" | "embedding" }
  /** "F06@1" etc. */
  generatedBy?: string
  /** The learner edited the item; the code stages were run again on the edit. */
  editedAt?: string
  /** A flagged item was re-validated (9.2): when, and whether it still passed. */
  revalidation?: { at: string; passed: boolean; reason?: string }
}

export const ITEM_TARGET = {
  /** Questions per knowledge element (rounded per topic, see `questionTarget`). */
  questionsPerElement: 1.5,
  minQuestionsPerTopic: 3,
  maxQuestionsPerTopic: 30,
  /** Default mix of cognitive levels per topic (concept 4.2). */
  levelMix: { recall: 0.3, understand: 0.4, apply: 0.3 } as Record<CognitiveLevel, number>,
} as const
