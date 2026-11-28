import { isClosedBlock, isOpenBlock, type LufBlock } from "@/lib/luf"
import type { CognitiveLevel, ExamFormat, KnowledgeType, Notation } from "@/lib/model"
import type { CardType } from "./types"

/**
 * Question forms and card types by knowledge type (concept section 3, "best
 * practice forms", mapped onto the LUF block catalogue of section 6). Pure.
 *
 * Not every block is an item form: `label` and `figure` need an image,
 * `highlight` needs character offsets, `stepper` needs a worked example. They
 * stay unit-only; a question item is one of the blocks below.
 */

export const ITEM_BLOCK_TYPES = [
  "choice",
  "true_false",
  "cloze",
  "numeric",
  "order",
  "match",
  "categorize",
  "table_fill",
  "timeline",
  "short_answer",
  "long_answer",
  "code_answer",
] as const
export type ItemBlockType = (typeof ITEM_BLOCK_TYPES)[number]

const FORMS: Record<KnowledgeType, Record<CognitiveLevel, ItemBlockType[]>> = {
  fact: {
    recall: ["cloze", "match", "choice", "true_false"],
    understand: ["choice", "categorize"],
    apply: ["choice"],
  },
  concept: {
    recall: ["choice", "match", "cloze"],
    understand: ["short_answer", "categorize", "choice"],
    apply: ["categorize", "choice", "short_answer"],
  },
  structure: {
    recall: ["order", "table_fill", "match", "timeline"],
    understand: ["table_fill", "categorize", "match"],
    apply: ["order", "choice"],
  },
  principle: {
    recall: ["choice", "cloze", "true_false"],
    understand: ["choice", "short_answer", "true_false"],
    apply: ["numeric", "choice"],
  },
  procedure: {
    recall: ["order", "cloze"],
    understand: ["order", "choice", "short_answer"],
    apply: ["numeric", "cloze", "short_answer"],
  },
  case: {
    recall: ["choice", "true_false"],
    understand: ["choice", "short_answer"],
    apply: ["long_answer", "choice"],
  },
  argument: {
    recall: ["match", "choice"],
    understand: ["short_answer", "categorize"],
    apply: ["long_answer", "short_answer"],
  },
  production: {
    recall: ["choice", "cloze"],
    understand: ["short_answer", "choice"],
    apply: ["long_answer", "code_answer"],
  },
}

const CLOSED_EXAM_FORMATS: ExamFormat[] = ["multiple_choice"]
const OPEN_EXAM_FORMATS: ExamFormat[] = ["essay", "oral", "project_defence"]

/**
 * Forms allowed for a slot, best first. The exam format bends the list: a
 * multiple-choice exam keeps closed forms, an essay or oral exam keeps open
 * forms for the higher levels (when any are left). `code_answer` needs a course
 * that uses code. Never empty.
 */
export function allowedForms(
  type: KnowledgeType,
  level: CognitiveLevel,
  ctx: { notations?: readonly Notation[]; examFormat?: ExamFormat | null } = {}
): ItemBlockType[] {
  let forms = [...FORMS[type][level]]
  if (!ctx.notations?.includes("code")) forms = forms.filter((f) => f !== "code_answer")
  if (ctx.examFormat && CLOSED_EXAM_FORMATS.includes(ctx.examFormat)) {
    const closed = forms.filter((f) => isClosedFormType(f))
    if (closed.length > 0) forms = closed
  } else if (ctx.examFormat && OPEN_EXAM_FORMATS.includes(ctx.examFormat) && level !== "recall") {
    const open = forms.filter((f) => !isClosedFormType(f))
    if (open.length > 0) forms = open
  }
  return forms.length > 0 ? forms : ["choice"]
}

export function isClosedFormType(type: string): boolean {
  return isClosedBlock({ type })
}
export function isOpenFormType(type: string): boolean {
  return isOpenBlock({ type })
}

const CARD_TYPES_BY_KNOWLEDGE: Record<KnowledgeType, CardType[]> = {
  fact: ["fact", "cloze"],
  concept: ["definition", "example", "contrast"],
  structure: ["relation", "fact", "cloze"],
  principle: ["relation", "cloze", "example"],
  procedure: ["step", "cloze"],
  case: ["example", "relation"],
  argument: ["relation", "contrast"],
  production: ["step", "example"],
}

export function allowedCardTypes(type: KnowledgeType): CardType[] {
  return CARD_TYPES_BY_KNOWLEDGE[type]
}

/** The JSON shape of each form, as shown to the model (one line each, domain-neutral placeholders). */
export const FORM_REFERENCE: Record<ItemBlockType, string> = {
  choice:
    '{"type":"choice","prompt":"...","options":[{"id":"a","text":"..."},{"id":"b","text":"..."},{"id":"c","text":"..."}],"correct":["b"],"multiple":false,"feedback":{"correct":"...","wrong":"...","hints":["..."]}} (3 to 5 options; "multiple":true only when several are correct)',
  true_false:
    '{"type":"true_false","prompt":"Judge each statement.","statements":[{"id":"s1","text":"...","correct":true},{"id":"s2","text":"...","correct":false}],"feedback":{"correct":"...","wrong":"..."}} (2 to 4 statements, at least one of each verdict)',
  cloze:
    '{"type":"cloze","prompt":"...","template":"Text with {{g1}} and {{g2}}.","gaps":{"g1":{"accept":["answer","spelling variant"]},"g2":{"accept":["answer"],"options":["answer","wrong","wrong"]}},"feedback":{"correct":"...","wrong":"..."}} (every gap in the template is defined; "options" optional)',
  numeric:
    '{"type":"numeric","prompt":"...","answer":12.5,"tolerance":0.5,"tolerance_type":"absolute","unit":"kg","feedback":{"correct":"...","wrong":"..."}} (exactly one of "answer" or "answer_expr"; "tolerance_type" is "absolute" or "percent"; "unit" optional)',
  order:
    '{"type":"order","prompt":"...","items":[{"id":"i1","text":"..."},{"id":"i2","text":"..."},{"id":"i3","text":"..."}],"correct_order":["i2","i1","i3"],"feedback":{"correct":"...","wrong":"..."}} (2 to 8 items listed in a mixed order; "correct_order" lists every id once)',
  match:
    '{"type":"match","prompt":"...","left":[{"id":"l1","text":"..."},{"id":"l2","text":"..."}],"right":[{"id":"r1","text":"..."},{"id":"r2","text":"..."}],"pairs":[{"left":"l1","right":"r2"},{"left":"l2","right":"r1"}],"feedback":{"correct":"...","wrong":"..."}} (each left item has exactly one pair; "right" may hold up to two extra items)',
  categorize:
    '{"type":"categorize","prompt":"...","buckets":[{"id":"b1","text":"..."},{"id":"b2","text":"..."}],"items":[{"id":"i1","text":"...","bucket":"b1"},{"id":"i2","text":"...","bucket":"b2"}],"feedback":{"correct":"...","wrong":"..."}} (2 to 4 buckets, every bucket gets an item)',
  table_fill:
    '{"type":"table_fill","prompt":"...","columns":["A","B"],"rows":[["shown",""],["shown","shown"]],"blanks":[{"id":"x1","row":0,"col":1,"accept":["answer"]}],"feedback":{"correct":"...","wrong":"..."}} (at most 5 rows and 6 columns; a blank cell is the empty string in "rows")',
  timeline:
    '{"type":"timeline","prompt":"...","events":[{"id":"e1","text":"..."},{"id":"e2","text":"..."}],"correct_order":["e2","e1"],"dates":{"e1":"label","e2":"label"},"feedback":{"correct":"...","wrong":"..."}} (events listed in a mixed order; "dates" optional)',
  short_answer:
    '{"type":"short_answer","prompt":"...","rubric":[{"id":"r1","text":"What a good answer states","points":2,"sources":[{"tag":"C1"}]}],"max_chars":300,"feedback":{"correct":"...","wrong":"..."}} (one or two sentences; 2 to 4 criteria)',
  long_answer:
    '{"type":"long_answer","prompt":"...","rubric":[{"id":"r1","text":"What a good answer states","points":2,"sources":[{"tag":"C1"}]}],"structure_hint":"...","max_chars":1500,"feedback":{"correct":"...","wrong":"..."}} (a paragraph or a worked case; 3 to 5 criteria)',
  code_answer:
    '{"type":"code_answer","prompt":"...","language":"...","starter":"...","rubric":[{"id":"r1","text":"What a good answer does","points":2,"sources":[{"tag":"C1"}]}],"tests":[{"input":"...","expected":"..."}],"feedback":{"correct":"...","wrong":"..."}} ("starter" and "tests" optional)',
}

/** The forms block of a prompt for the given forms (only those, to keep it small). */
export function formsBlock(forms: readonly ItemBlockType[]): string {
  return [...new Set(forms)].map((f) => `- ${f}: ${FORM_REFERENCE[f]}`).join("\n")
}

// ---- What a block asserts (for the grounding check) ----------------------------------

const opt = (list: { id: string; text: string }[], id: string) => list.find((x) => x.id === id)?.text ?? id

/**
 * The correct answer of a block in words, for the grounding check ("is the key
 * supported by the cited chunks?") and for the duplicate check. Open blocks
 * return their rubric criteria. Pure; unknown shapes return "".
 */
export function describeCorrectAnswer(block: LufBlock): string {
  switch (block.type) {
    case "choice":
      return block.correct.map((id) => opt(block.options, id)).join("; ")
    case "true_false":
      return block.statements.map((s) => `${s.text} -> ${s.correct ? "true" : "false"}`).join("; ")
    case "cloze": {
      let t = block.template
      for (const [g, v] of Object.entries(block.gaps)) t = t.split(`{{${g}}}`).join(v.accept[0] ?? "")
      return t
    }
    case "numeric": {
      const value = block.answer !== undefined ? String(block.answer) : `${block.answer_expr ?? ""}`
      return `${value}${block.unit ? ` ${block.unit}` : ""}`
    }
    case "order":
      return block.correct_order.map((id) => opt(block.items, id)).join(" > ")
    case "timeline":
      return block.correct_order.map((id) => `${opt(block.events, id)}${block.dates?.[id] ? ` (${block.dates[id]})` : ""}`).join(" > ")
    case "match":
      return block.pairs.map((p) => `${opt(block.left, p.left)} = ${opt(block.right, p.right)}`).join("; ")
    case "categorize":
      return block.items.map((i) => `${i.text} -> ${opt(block.buckets, i.bucket)}`).join("; ")
    case "table_fill":
      return block.blanks.map((b) => `${block.columns[b.col] ?? ""}/${(block.rows[b.row]?.[0] ?? "")}: ${b.accept[0] ?? ""}`).join("; ")
    case "short_answer":
    case "long_answer":
    case "code_answer":
    case "self_explain":
      return block.rubric.map((c) => c.text).join("; ")
    default:
      return ""
  }
}

/** The question text of a block (what the learner reads first). */
export function blockPrompt(block: LufBlock): string {
  return "prompt" in block && typeof block.prompt === "string" ? block.prompt : ""
}
