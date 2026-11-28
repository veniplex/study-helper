import { BLOCK_TYPES, type BlockType } from "@/lib/luf"

/**
 * The block reference of the write prompt (concept 7.1 stage 4: "block reference
 * for the chosen types only, keeps the prompt small"). One compact entry per LUF
 * 1.0 block type; the JSON Schema passed with the call enforces the exact shape,
 * this text says what each block is for and the rules the schema cannot express.
 */

const COMMON_INPUT =
  "Input blocks also take `feedback` {correct, wrong, hints[]}, `level` (recall|understand|apply), `knowledge_element_id` (an E tag) and `points`; leave `scored` out (it is on by default)."

export const BLOCK_REFERENCE: Record<BlockType, string> = {
  text: '`text`: `md` explanation or instruction, at most 60 words. {"id":"b1","type":"text","md":"..."}',
  callout: '`callout`: `tone` (info|success|warning|danger) and `md`, at most 60 words. A rule to remember or a hint.',
  figure: "`figure`: `figure_id` (only an id listed under Figures), `alt`, optional `caption`.",
  formula: '`formula`: `latex` (display formula). Use only when LaTeX is in use.',
  code: "`code`: read-only `language` and `code`, optional `highlight_lines`.",
  table: "`table`: `columns` (max 6) and `rows` (max 5, every row as long as `columns`), cells are short strings.",
  reveal: "`reveal`: `label` and `blocks` (one to three display blocks: text, callout, formula, code, table) shown on tap.",
  choice:
    '`choice`: `prompt`, `options` [{id,text}] (2-6), `correct` [option ids]. One correct id is single choice. ' + COMMON_INPUT,
  true_false: "`true_false`: optional `prompt`, `statements` [{id,text,correct:boolean}] (1-6). " + COMMON_INPUT,
  cloze:
    '`cloze`: `template` with gaps written `{{g1}}`, `gaps` {g1:{accept:[valid spellings], options?:[2-8 chips]}}. Every gap in the template needs an entry with a non-empty `accept`. ' +
    COMMON_INPUT,
  numeric:
    "`numeric`: `prompt`, exactly one of `answer` (number) or `answer_expr` (an expression over variables), optional `tolerance`, `tolerance_type` (absolute|percent), `unit`, `accept_units`. " +
    COMMON_INPUT,
  order: "`order`: optional `prompt`, `items` [{id,text}] (2-8), `correct_order` [all item ids, first to last, a permutation]. " + COMMON_INPUT,
  match:
    "`match`: optional `prompt`, `left` [{id,text}], `right` [{id,text}] (may hold distractors), `pairs` [{left,right}] one per left item. " + COMMON_INPUT,
  categorize:
    "`categorize`: optional `prompt`, `buckets` [{id,text}] (2-4), `items` [{id,text,bucket}] (2-10) with the right bucket id. " + COMMON_INPUT,
  label: "`label`: `figure_id`, `regions` [{id,x,y,accept[],options?}] with x,y in percent. Only with a listed figure. " + COMMON_INPUT,
  table_fill:
    "`table_fill`: optional `prompt`, `columns`, `rows` (a blank cell is the empty string), `blanks` [{id,row,col,accept[],options?}] (row and col are zero-based). " +
    COMMON_INPUT,
  highlight:
    "`highlight`: optional `prompt`, exactly one of `text` or `code`, `targets` [{start,end}] character offsets into it (end exclusive), optional `max_selections`. Count the offsets exactly. " +
    COMMON_INPUT,
  timeline: "`timeline`: optional `prompt`, `events` [{id,text}], `correct_order` [all event ids, earliest first], optional `dates` {id: label}. " + COMMON_INPUT,
  stepper:
    "`stepper`: optional `prompt`, `steps` (2-8): each `{shown: md}` or `{md?, input}` where `input` is a choice, numeric or cloze without scoring fields. Worked example with fading: first steps shown, later steps ask. " +
    COMMON_INPUT,
  short_answer: "`short_answer`: `prompt`, `rubric` [{id,text,points}] (1-6), optional `max_chars`. One or two sentences; graded against the rubric. " + COMMON_INPUT,
  long_answer:
    "`long_answer`: `prompt`, `rubric` [{id,text,points}] (1-6), optional `structure_hint`, `max_chars`. A paragraph or case solution. " + COMMON_INPUT,
  code_answer:
    "`code_answer`: `prompt`, `language`, optional `starter`, `rubric` [{id,text,points}], optional `tests` [{input,expected}]. " + COMMON_INPUT,
  self_explain:
    "`self_explain`: `prompt`, `rubric`; explain why in own words after an answer. Not scored by default; never the only block of the check step.",
  slider:
    "`slider`: `bind` (a variable with an `initial` value), `min`, `max`, `step`, `label`, optional `format` containing `{value}`.",
  meter:
    "`meter`: `expr` (over variables), `max` (positive; the value must never exceed it over the whole slider range), `label`, optional `format`.",
  value: "`value`: `expr`, optional `label` and `format`; shows a computed number or text.",
  plot:
    "`plot`: `x` {var,min,max} (a variable with an initial value), `series` [{expr,label}] (max 2), optional `marker_expr`.",
  state_text: "`state_text`: `cases` [{when: boolean expression, md}] (1-6); the first true case is shown.",
}

/** The reference text for a set of block types, in catalogue order. */
export function blockReference(types: readonly BlockType[]): string {
  const set = new Set(types)
  return BLOCK_TYPES.filter((t) => set.has(t))
    .map((t) => `- ${BLOCK_REFERENCE[t]}`)
    .join("\n")
}

export const SHARED_BLOCK_RULES = [
  "Every block has a unique `id` (letters, digits, `_`, `-`; start with a letter) and may have `show_if` (a boolean expression) and `sources`.",
  "Expressions: numbers, strings, booleans, `+ - * / ^ %`, comparisons, `and or not`, and the functions min max abs round floor ceil sqrt exp ln log10 sin cos tan if clamp; `answer(id)`, `correct(id)` and `attempts(id)` read block state.",
].join("\n")
