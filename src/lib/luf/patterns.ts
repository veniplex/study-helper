/** The 10 unit patterns of spec 5.4 as data, and the knowledge type to pattern lookup. */
import type { BlockType, KnowledgeType, PatternId, StepKind } from "./types"

export interface PatternStep {
  kind: StepKind
  /** The step may be left out. */
  optional?: boolean
  /** The step may appear several times in a row (fading steps, branching). */
  repeat?: boolean
}

export interface PatternDef {
  id: PatternId
  knowledgeTypes: readonly KnowledgeType[]
  /** Ordered. A unit's steps must follow this order; see `matchPatternSequence`. */
  sequence: readonly PatternStep[]
  /** The unit must contain at least one block of these types. Other blocks are allowed. */
  coreBlocks: readonly BlockType[]
}

const s = (kind: StepKind, o: Omit<PatternStep, "kind"> = {}): PatternStep => ({ kind, ...o })

export const PATTERNS: Readonly<Record<PatternId, PatternDef>> = {
  playground: {
    id: "playground",
    knowledgeTypes: ["principle"],
    // The spec lists explore, practice, check but its own example (5.1) goes explore, check.
    sequence: [s("explore"), s("practice", { optional: true }), s("check")],
    coreBlocks: ["slider", "meter", "plot", "numeric", "choice"],
  },
  predict_reveal: {
    id: "predict_reveal",
    knowledgeTypes: ["principle", "concept"],
    sequence: [s("intro"), s("practice"), s("check")],
    coreBlocks: ["choice", "numeric", "reveal", "self_explain"],
  },
  worked_example: {
    id: "worked_example",
    knowledgeTypes: ["procedure"],
    sequence: [s("intro"), s("practice", { repeat: true }), s("check")],
    coreBlocks: ["stepper", "numeric", "cloze", "order"],
  },
  sort_and_classify: {
    id: "sort_and_classify",
    knowledgeTypes: ["concept", "fact"],
    sequence: [s("intro"), s("practice"), s("check")],
    coreBlocks: ["categorize", "match", "choice"],
  },
  build_the_structure: {
    id: "build_the_structure",
    knowledgeTypes: ["structure"],
    sequence: [s("explore"), s("practice"), s("check")],
    coreBlocks: ["label", "order", "timeline", "table_fill"],
  },
  case_walkthrough: {
    id: "case_walkthrough",
    knowledgeTypes: ["case"],
    sequence: [s("intro"), s("practice", { repeat: true }), s("reflect"), s("check")],
    coreBlocks: ["text", "choice", "long_answer"],
  },
  argument_builder: {
    id: "argument_builder",
    knowledgeTypes: ["argument"],
    sequence: [s("intro"), s("practice"), s("reflect"), s("check")],
    coreBlocks: ["highlight", "categorize", "long_answer"],
  },
  error_hunt: {
    id: "error_hunt",
    knowledgeTypes: ["procedure", "production"],
    sequence: [s("intro"), s("practice"), s("check")],
    coreBlocks: ["highlight", "short_answer"],
  },
  compare_contrast: {
    id: "compare_contrast",
    knowledgeTypes: ["concept", "argument"],
    sequence: [s("intro"), s("practice"), s("check")],
    coreBlocks: ["table_fill", "categorize", "short_answer"],
  },
  produce_and_review: {
    id: "produce_and_review",
    knowledgeTypes: ["production"],
    // The spec lists intro, practice, reflect but 5.2 says every unit ends with a check step; 5.2 wins.
    sequence: [s("intro"), s("practice"), s("reflect"), s("check")],
    coreBlocks: ["long_answer", "code_answer", "self_explain"],
  },
}

/** Patterns that fit a knowledge type, in the order of the spec table. */
export function patternsForKnowledgeType(type: KnowledgeType): PatternId[] {
  return (Object.values(PATTERNS) as PatternDef[]).filter((p) => p.knowledgeTypes.includes(type)).map((p) => p.id)
}

/**
 * Pick a pattern for a knowledge type (spec 7.1 step 2): the pattern the learner asked for, otherwise the
 * fitting pattern the learner has seen least in this course; ties go to table order.
 */
export function choosePattern(
  type: KnowledgeType,
  seenCounts: Partial<Record<PatternId, number>> = {},
  requested?: PatternId,
): PatternId {
  if (requested) return requested
  const candidates = patternsForKnowledgeType(type)
  let best = candidates[0] as PatternId
  for (const c of candidates) if ((seenCounts[c] ?? 0) < (seenCounts[best] ?? 0)) best = c
  return best
}

/** Does the list of step kinds follow the pattern's sequence? Returns a reason when it does not. */
export function matchPatternSequence(pattern: PatternId, kinds: readonly StepKind[]): { ok: true } | { ok: false; reason: string } {
  const def = PATTERNS[pattern]
  let i = 0
  for (const st of def.sequence) {
    let count = 0
    while (i < kinds.length && kinds[i] === st.kind && (count === 0 || st.repeat)) {
      i++
      count++
    }
    if (count === 0 && !st.optional) {
      return { ok: false, reason: `expected a "${st.kind}" step at position ${i + 1}, found ${kinds[i] ? `"${kinds[i]}"` : "the end"}` }
    }
  }
  if (i < kinds.length) return { ok: false, reason: `unexpected "${kinds[i]}" step at position ${i + 1}` }
  return { ok: true }
}
