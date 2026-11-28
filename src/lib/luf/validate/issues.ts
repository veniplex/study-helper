/** Check names in the order of spec table 7.2. */
export const CHECK_ORDER = [
  "schema",
  "references",
  "expressions",
  "answer_keys",
  "solvability",
  "grounding",
  "language_length",
  "pattern_rules",
] as const
export type CheckName = (typeof CHECK_ORDER)[number]

export interface ValidationIssue {
  check: CheckName
  /** Location in the unit, such as `steps[1].blocks[0].correct[0]`. Empty for the unit itself. */
  path: string
  /** Stable machine-readable code, usable in a repair prompt. */
  code: string
  message: string
}

export interface ValidateOptions {
  /** Figure ids that exist in the learner's material. When omitted, `figure_id` is not checked. */
  knownFigureIds?: ReadonlySet<string>
  /** Chunk ids that exist. When omitted, `chunk_id` is not checked. */
  knownChunkIds?: ReadonlySet<string>
  /** Language the unit must be written in (the course language). Checked against `unit.language`. */
  expectedLanguage?: string
  /** Max sample points per slider when evaluating expressions. Default 25. */
  maxSamplesPerSlider?: number
}

export interface ValidationResult {
  /** True when there is no issue. */
  ok: boolean
  /** Ordered by check (table 7.2), then by position. */
  issues: ValidationIssue[]
}

export const issue = (check: CheckName, path: string, code: string, message: string): ValidationIssue => ({ check, path, code, message })

/** Join a zod/JSON path into `a[0].b`. */
export function formatPath(segments: ReadonlyArray<string | number | symbol>): string {
  let out = ""
  for (const s of segments) {
    if (typeof s === "number") out += `[${s}]`
    else out += out ? `.${String(s)}` : String(s)
  }
  return out
}

/** Interface and codes for the two model-based checks, which a later package implements. */
export const MODEL_CHECK_CODES = {
  solvability: ["blind_solve_mismatch", "ambiguous_question", "needs_unseen_information"],
  grounding: ["statement_unsupported", "statement_contradicted"],
} as const
