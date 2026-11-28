/**
 * Zod schemas for LUF 1.0. Everything is strict: unknown properties and unknown block types are errors
 * (spec 9.4: the schema accepts nothing the renderer cannot show).
 *
 * Cross-reference rules (ids exist, keys are valid, expressions evaluate) are NOT in the schema;
 * they live in `validate/`.
 */
import { z } from "zod"
import {
  COGNITIVE_LEVELS,
  LIMITS,
  LUF_VERSION,
  PATTERN_IDS,
  STEP_KINDS,
  countWords,
  isValidFormat,
} from "./limits"

export { LUF_VERSION }

// ---------------------------------------------------------------- primitives

const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
export const VARIABLE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/

/** Names such as `constructor` would collide with object prototype members in state records. */
const notPrototypeName = (s: string): boolean => !(s in Object.prototype)
const PROTO_MSG = { message: "this name is reserved" }

const id = z
  .string()
  .regex(ID_RE, "ids start with a letter and use letters, digits, _ or - (max 40 characters)")
  .refine(notPrototypeName, PROTO_MSG)
const varName = z
  .string()
  .regex(VARIABLE_NAME_RE, "variable names start with a letter and use letters, digits or _")
  .refine(notPrototypeName, PROTO_MSG)
const ref64 = z.string().min(1).max(64)
const expr = z.string().min(1).max(LIMITS.maxExprLength)
const label = z.string().min(1).max(80)
const smallText = z.string().min(1).max(200)
const prompt = z.string().min(1).max(400)
const hintText = z.string().min(1).max(300)
const answerText = z.string().min(1).max(120)

const maxWords = (n: number) => (s: string) => countWords(s) <= n
/** Markdown subset, max 60 words (spec 6.1). */
const md = z
  .string()
  .min(1)
  .max(600)
  .refine(maxWords(LIMITS.maxTextWords), { message: `text is longer than ${LIMITS.maxTextWords} words` })

const format = z
  .string()
  .min(3)
  .max(40)
  .refine(isValidFormat, { message: 'format must contain "{value}" and no other braces' })

export const sourceSchema = z.strictObject({
  chunk_id: ref64,
  material_id: ref64,
  locator: z.string().min(1).max(120).optional(),
})

const sources = z.array(sourceSchema).min(1).max(LIMITS.maxSources)

export const feedbackSchema = z.strictObject({
  correct: z.string().min(1).max(400),
  wrong: z.string().min(1).max(400),
  hints: z.array(hintText).min(1).max(LIMITS.maxHints).optional(),
})

export const rubricCriterionSchema = z.strictObject({
  id,
  text: smallText,
  points: z.number().int().min(1).max(10),
  sources: sources.optional(),
})

const rubric = z.array(rubricCriterionSchema).min(1).max(LIMITS.maxRubricCriteria)

const idText = z.strictObject({ id, text: label })

// ---------------------------------------------------------------- shared shapes

const base = <T extends string>(type: T) => ({
  id,
  type: z.literal(type),
  show_if: expr.optional(),
  sources: sources.optional(),
})

const inputMeta = {
  feedback: feedbackSchema.optional(),
  scored: z.boolean().optional(),
  points: z.number().positive().max(10).optional(),
  knowledge_element_id: ref64.optional(),
  level: z.enum(COGNITIVE_LEVELS).optional(),
  max_attempts: z.number().int().min(1).max(LIMITS.maxAttempts).optional(),
}

/** Fields of an input block embedded in a stepper step (the stepper carries scoring and attempts). */
const innerBase = <T extends string>(type: T) => ({ id, type: z.literal(type), prompt: prompt.optional(), feedback: feedbackSchema.optional() })

// ---------------------------------------------------------------- display blocks

const textBlock = z.strictObject({ ...base("text"), md })
const calloutBlock = z.strictObject({
  ...base("callout"),
  tone: z.enum(["info", "success", "warning", "danger"]),
  md,
})
const figureBlock = z.strictObject({
  ...base("figure"),
  figure_id: ref64,
  caption: z.string().min(1).max(200).optional(),
  alt: z.string().min(1).max(250),
})
const formulaBlock = z.strictObject({ ...base("formula"), latex: z.string().min(1).max(300) })
const codeBlock = z.strictObject({
  ...base("code"),
  language: z.string().min(1).max(20),
  code: z.string().min(1).max(1500),
  highlight_lines: z.array(z.number().int().min(1)).max(20).optional(),
})

const tableCell = z.string().max(60)
const tableColumns = z.array(z.string().min(1).max(40)).min(1).max(LIMITS.maxTableCols)
const tableRows = z.array(z.array(tableCell).min(1).max(LIMITS.maxTableCols)).min(1).max(LIMITS.maxTableRows)
const rectangular = (v: { columns: string[]; rows: string[][] }) => v.rows.every((r) => r.length === v.columns.length)
const rectMsg = { message: "every row must have exactly as many cells as there are columns", path: ["rows"] }

const tableBlock = z
  .strictObject({ ...base("table"), columns: tableColumns, rows: tableRows })
  .refine(rectangular, rectMsg)

const revealInner = z.discriminatedUnion("type", [textBlock, calloutBlock, figureBlock, formulaBlock, codeBlock, tableBlock])

const revealBlock = z.strictObject({
  ...base("reveal"),
  label: z.string().min(1).max(40),
  blocks: z.array(revealInner).min(1).max(LIMITS.maxRevealBlocks),
})

// ---------------------------------------------------------------- closed blocks

const optionList = z.array(idText).min(2).max(LIMITS.maxOptions)

const choiceFields = {
  options: optionList,
  correct: z.array(id).min(1).max(LIMITS.maxOptions),
  multiple: z.boolean().optional(),
}
const choiceBlock = z.strictObject({ ...base("choice"), prompt, ...inputMeta, ...choiceFields })
const choiceInner = z.strictObject({ ...innerBase("choice"), ...choiceFields })

const trueFalseBlock = z.strictObject({
  ...base("true_false"),
  prompt: prompt.optional(),
  ...inputMeta,
  statements: z.array(z.strictObject({ id, text: z.string().min(1).max(200), correct: z.boolean() })).min(1).max(6),
})

const clozeFields = {
  /** Text with gaps written as `{{g1}}`. */
  template: z.string().min(3).max(500),
  gaps: z.record(id, z.strictObject({ accept: z.array(answerText).min(1).max(8), options: z.array(answerText).min(2).max(8).optional() })),
  strict: z.boolean().optional(),
}
const clozeBlock = z.strictObject({ ...base("cloze"), prompt: prompt.optional(), ...inputMeta, ...clozeFields })
const clozeInner = z.strictObject({ ...innerBase("cloze"), ...clozeFields })

const numericFields = {
  answer: z.number().optional(),
  answer_expr: expr.optional(),
  tolerance: z.number().min(0).optional(),
  tolerance_type: z.enum(["absolute", "percent"]).optional(),
  unit: z.string().min(1).max(20).optional(),
  accept_units: z.array(z.string().min(1).max(20)).max(6).optional(),
}
const oneAnswer = (v: { answer?: number | undefined; answer_expr?: string | undefined }) => (v.answer === undefined) !== (v.answer_expr === undefined)
const oneAnswerMsg = { message: 'give exactly one of "answer" and "answer_expr"', path: ["answer"] }
const numericBlock = z.strictObject({ ...base("numeric"), prompt, ...inputMeta, ...numericFields }).refine(oneAnswer, oneAnswerMsg)
const numericInner = z.strictObject({ ...innerBase("numeric"), ...numericFields }).refine(oneAnswer, oneAnswerMsg)

const orderBlock = z.strictObject({
  ...base("order"),
  prompt: prompt.optional(),
  ...inputMeta,
  items: z.array(idText).min(2).max(LIMITS.maxOrderItems),
  correct_order: z.array(id).min(2).max(LIMITS.maxOrderItems),
})

const matchBlock = z.strictObject({
  ...base("match"),
  prompt: prompt.optional(),
  ...inputMeta,
  left: z.array(idText).min(2).max(LIMITS.maxPairs),
  right: z.array(idText).min(2).max(LIMITS.maxPairs + 2),
  pairs: z.array(z.strictObject({ left: id, right: id })).min(2).max(LIMITS.maxPairs),
})

const categorizeBlock = z.strictObject({
  ...base("categorize"),
  prompt: prompt.optional(),
  ...inputMeta,
  buckets: z.array(idText).min(2).max(LIMITS.maxBuckets),
  items: z.array(z.strictObject({ id, text: label, bucket: id })).min(2).max(LIMITS.maxCategorizeItems),
})

const labelBlock = z.strictObject({
  ...base("label"),
  prompt: prompt.optional(),
  ...inputMeta,
  figure_id: ref64,
  regions: z
    .array(
      z.strictObject({
        id,
        /** Position on the figure in percent, 0 to 100 from the top left. */
        x: z.number().min(0).max(100),
        y: z.number().min(0).max(100),
        accept: z.array(answerText).min(1).max(8),
        options: z.array(answerText).min(2).max(8).optional(),
      }),
    )
    .min(1)
    .max(LIMITS.maxRegions),
  strict: z.boolean().optional(),
})

const tableFillBlock = z
  .strictObject({
    ...base("table_fill"),
    prompt: prompt.optional(),
    ...inputMeta,
    columns: tableColumns,
    rows: tableRows,
    blanks: z
      .array(
        z.strictObject({
          id,
          row: z.number().int().min(0).max(LIMITS.maxTableRows - 1),
          col: z.number().int().min(0).max(LIMITS.maxTableCols - 1),
          accept: z.array(answerText).min(1).max(8),
          options: z.array(answerText).min(2).max(8).optional(),
        }),
      )
      .min(1)
      .max(LIMITS.maxTableRows * LIMITS.maxTableCols),
    strict: z.boolean().optional(),
  })
  .refine(rectangular, rectMsg)

const range = z.strictObject({ start: z.number().int().min(0), end: z.number().int().min(1) }).refine((r) => r.end > r.start, {
  message: "end must be greater than start",
  path: ["end"],
})

const highlightBlock = z
  .strictObject({
    ...base("highlight"),
    prompt: prompt.optional(),
    ...inputMeta,
    text: z.string().min(1).max(1200).optional(),
    code: z.string().min(1).max(1500).optional(),
    language: z.string().min(1).max(20).optional(),
    /** Character ranges `[start, end)` in `text` or `code`. */
    targets: z.array(range).min(1).max(8),
    max_selections: z.number().int().min(1).max(12).optional(),
  })
  .refine((v) => (v.text === undefined) !== (v.code === undefined), { message: 'give exactly one of "text" and "code"', path: ["text"] })

const timelineBlock = z.strictObject({
  ...base("timeline"),
  prompt: prompt.optional(),
  ...inputMeta,
  events: z.array(idText).min(2).max(LIMITS.maxOrderItems),
  correct_order: z.array(id).min(2).max(LIMITS.maxOrderItems),
  /** Optional date label per event id, shown after checking. */
  dates: z.record(id, z.string().min(1).max(30)).optional(),
})

const stepperInput = z.discriminatedUnion("type", [choiceInner, numericInner, clozeInner])
const stepperStep = z.union([
  z.strictObject({ shown: md }),
  z.strictObject({ md: md.optional(), input: stepperInput }),
])
const stepperBlock = z.strictObject({
  ...base("stepper"),
  prompt: prompt.optional(),
  ...inputMeta,
  steps: z.array(stepperStep).min(2).max(LIMITS.maxStepperSteps),
})

// ---------------------------------------------------------------- open blocks

const shortAnswerBlock = z.strictObject({
  ...base("short_answer"),
  prompt,
  ...inputMeta,
  rubric,
  max_chars: z.number().int().min(20).max(600).optional(),
})
const longAnswerBlock = z.strictObject({
  ...base("long_answer"),
  prompt,
  ...inputMeta,
  rubric,
  structure_hint: z.string().min(1).max(300).optional(),
  max_chars: z.number().int().min(100).max(5000).optional(),
})
const codeAnswerBlock = z.strictObject({
  ...base("code_answer"),
  prompt,
  ...inputMeta,
  language: z.string().min(1).max(20),
  starter: z.string().min(1).max(1500).optional(),
  rubric,
  tests: z.array(z.strictObject({ input: z.string().max(200), expected: z.string().max(200) })).min(1).max(6).optional(),
})
const selfExplainBlock = z.strictObject({ ...base("self_explain"), prompt, ...inputMeta, rubric })

// ---------------------------------------------------------------- dynamic blocks

const sliderBlock = z.strictObject({
  ...base("slider"),
  bind: varName,
  min: z.number(),
  max: z.number(),
  step: z.number().positive(),
  label,
  format: format.optional(),
})
const meterBlock = z.strictObject({ ...base("meter"), expr, max: z.number().positive(), label, format: format.optional() })
const valueBlock = z.strictObject({ ...base("value"), expr, label: label.optional(), format: format.optional() })
const plotBlock = z.strictObject({
  ...base("plot"),
  x: z.strictObject({ var: varName, min: z.number(), max: z.number() }),
  series: z.array(z.strictObject({ expr, label })).min(1).max(LIMITS.maxPlotSeries),
  marker_expr: expr.optional(),
})
const stateTextBlock = z.strictObject({
  ...base("state_text"),
  cases: z.array(z.strictObject({ when: expr, md })).min(1).max(LIMITS.maxStateCases),
})

// ---------------------------------------------------------------- the union

export const blockSchema = z.discriminatedUnion("type", [
  textBlock, calloutBlock, figureBlock, formulaBlock, codeBlock, tableBlock, revealBlock,
  choiceBlock, trueFalseBlock, clozeBlock, numericBlock, orderBlock, matchBlock, categorizeBlock,
  labelBlock, tableFillBlock, highlightBlock, timelineBlock, stepperBlock,
  shortAnswerBlock, longAnswerBlock, codeAnswerBlock, selfExplainBlock,
  sliderBlock, meterBlock, valueBlock, plotBlock, stateTextBlock,
])

export const blockSchemas = {
  text: textBlock, callout: calloutBlock, figure: figureBlock, formula: formulaBlock, code: codeBlock,
  table: tableBlock, reveal: revealBlock,
  choice: choiceBlock, true_false: trueFalseBlock, cloze: clozeBlock, numeric: numericBlock, order: orderBlock,
  match: matchBlock, categorize: categorizeBlock, label: labelBlock, table_fill: tableFillBlock,
  highlight: highlightBlock, timeline: timelineBlock, stepper: stepperBlock,
  short_answer: shortAnswerBlock, long_answer: longAnswerBlock, code_answer: codeAnswerBlock, self_explain: selfExplainBlock,
  slider: sliderBlock, meter: meterBlock, value: valueBlock, plot: plotBlock, state_text: stateTextBlock,
} as const

// ---------------------------------------------------------------- unit

export const variableSchema = z
  .strictObject({
    name: varName,
    type: z.enum(["number", "string", "boolean"]),
    initial: z.union([z.number(), z.string().max(120), z.boolean()]).optional(),
    expr: expr.optional(),
  })
  .refine((v) => (v.initial === undefined) !== (v.expr === undefined), {
    message: 'a variable has exactly one of "initial" (input or constant) and "expr" (computed)',
    path: ["initial"],
  })
  .refine((v) => v.initial === undefined || typeof v.initial === v.type, {
    message: "initial value does not match the declared type",
    path: ["initial"],
  })

export const stepSchema = z.strictObject({
  id,
  kind: z.enum(STEP_KINDS),
  title: z.string().min(1).max(80),
  blocks: z.array(blockSchema).min(1).max(LIMITS.maxBlocksPerStep),
})

export const unitSchema = z.strictObject({
  luf_version: z.literal(LUF_VERSION),
  id: ref64,
  course_id: ref64,
  topic_id: ref64.optional(),
  knowledge_element_ids: z.array(ref64).min(1).max(8),
  pattern: z.enum(PATTERN_IDS),
  title: z.string().min(1).max(80),
  goal: z.string().min(1).max(200),
  estimated_minutes: z.number().int().min(LIMITS.minMinutes).max(LIMITS.maxMinutes),
  language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "BCP 47 language tag such as en or pt-BR"),
  variables: z.array(variableSchema).max(LIMITS.maxVariables).optional(),
  steps: z.array(stepSchema).min(LIMITS.minSteps).max(LIMITS.maxSteps),
  sources: sources,
  metadata: z.strictObject({ unmet_need: z.string().min(1).max(300).optional() }).optional(),
})

// ---------------------------------------------------------------- JSON Schema

let jsonSchemaCache: Record<string, unknown> | undefined

/**
 * JSON Schema (draft-07) of the unit document, for structured-output mode and `GET /luf/schema`.
 * Rules that JSON Schema cannot express (exactly-one-of, rectangular tables, word counts) are enforced by
 * `validateUnit`; the JSON Schema is the necessary shape, never more permissive than the zod schema.
 */
export function lufJsonSchema(): Record<string, unknown> {
  if (!jsonSchemaCache) {
    const s = z.toJSONSchema(unitSchema, { target: "draft-7", unrepresentable: "any", io: "input" }) as Record<string, unknown>
    jsonSchemaCache = { ...s, $id: "https://study-helper.local/luf/1.0/schema.json", title: `Learning Unit (LUF ${LUF_VERSION})` }
  }
  return structuredClone(jsonSchemaCache)
}
