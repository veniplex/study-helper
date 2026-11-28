/**
 * Academic-integrity guard (9.2): "the tutor helps with understanding and
 * practice. It does not write graded assignments; when a learner pastes an
 * assignment task, it offers explanation, an outline of the method and
 * practice on similar tasks."
 *
 * A small, deterministic classifier: does the text look like a pasted task
 * (an assignment to be solved) rather than the learner's own explanation or
 * recall? Used before F14/F15 (and reusable by F17). The prompts carry the same
 * rule for what the heuristic misses (`assignmentTask` in the model output).
 *
 * Heuristic, language-light (en, de, fr, es): count independent signals of a
 * task text and subtract signals of the learner talking about the matter in
 * their own words. Flagged when at least three task signals are present and
 * the own-voice signals do not outweigh them. False positives cost one
 * extra tap (the UI offers "this is my own explanation"); false negatives are
 * caught by the prompt rule.
 */

export type IntegritySignal =
  | "task_verb"
  | "numbering"
  | "points"
  | "deadline_or_length"
  | "given_setup"
  | "addressing_reader"
  | "multi_part"

export type IntegrityVerdict = {
  /** Looks like a pasted assignment task. */
  assignmentTask: boolean
  score: number
  signals: IntegritySignal[]
  /** What the UI offers instead of a solution. */
  offer: readonly ["explanation", "method_outline", "similar_practice"]
}

export const INTEGRITY_OFFER = ["explanation", "method_outline", "similar_practice"] as const

const TASK_VERBS =
  /(^|[\n.?!:;]\s*|\b\d+[.)]\s*|\b[a-h][.)]\s+)(calculate|compute|determine|derive|prove|show that|solve|evaluate|discuss|analy[sz]e|critically (discuss|evaluate|assess)|write (an?|the) (essay|report|text|summary|program|function)|implement|design|compare and contrast|justify|assess|find|state and prove|berechne[n]?|bestimme[n]?|beweise[n]?|zeige[n]?|l(ö|oe)se[n]?|erl(ä|ae)utere[n]?|erörtere[n]?|diskutiere[n]?|analysiere[n]?|begründe[n]?|leite[n]? .{0,30}her|schreibe[n]?|programmiere[n]?|entwerfe[n]?|vergleiche[n]?|beurteile[n]?|nenne[n]?|calculez|d[eé]montrez|r[eé]solvez|discutez|calcula|demuestra|resuelve|discute)\b/gi

const NUMBERING = /(^|\n)\s*(aufgabe|task|question|exercise|problem|assignment|[uü]bung|frage|exercice|ejercicio|pregunta)\s*\d+\b|(^|\n)\s*(\d+|[a-h])[.)]\s+\S/gi
const POINTS = /(\(|\[)\s*\d+([.,]\d+)?\s*(points?|pts?\.?|punkte?|p\.?|marks?|punti|puntos)\s*(\)|\])|\b\d+\s*(points?|punkte|marks)\b/gi
const DEADLINE_OR_LENGTH =
  /\b(submit|hand in|due (on|by)|deadline|abgabe|abgeben|einreichen|\d{2,4}\s*(words|w[öo]rter|seiten|pages)|word count|wortanzahl|maximal \d+ seiten|at most \d+ pages|rendre|entregar)\b/gi
const GIVEN_SETUP = /\b(given( that)?|suppose|assume that|let .{1,30} be|consider the following|gegeben (sei|ist|sind)|angenommen|es sei|betrachte|sei .{1,30} (eine|ein)|soit|supongamos|dado que)\b/gi
const ADDRESSING = /\b(you (are|will|must|should|have to)|your (task|answer|solution)|sie (sollen|m(ü|ue)ssen|werden)|du (sollst|musst)|ihre (aufgabe|l(ö|oe)sung)|vous (devez|allez))\b/gi

/** The learner talking in their own voice. */
const OWN_VOICE =
  /\b(i (think|believe|understand|remember|would say|guess)|in my (own )?words|my understanding|as far as i (know|remember)|it means|that means|this means|because|therefore|which is why|ich (denke|glaube|verstehe|erinnere|w(ü|ue)rde sagen)|meiner meinung|mit eigenen worten|das hei(ß|ss)t|das bedeutet|weil|deshalb|daher|je (pense|crois)|creo que|pienso que)\b/gi

function count(re: RegExp, text: string): number {
  return (text.match(re) ?? []).length
}

export function classifyAssignmentText(text: string): IntegrityVerdict {
  const t = text.slice(0, 4000)
  const signals: IntegritySignal[] = []
  if (count(TASK_VERBS, t) >= 1) signals.push("task_verb")
  if (count(NUMBERING, t) >= 1) signals.push("numbering")
  if (count(POINTS, t) >= 1) signals.push("points")
  if (count(DEADLINE_OR_LENGTH, t) >= 1) signals.push("deadline_or_length")
  if (count(GIVEN_SETUP, t) >= 1) signals.push("given_setup")
  if (count(ADDRESSING, t) >= 1) signals.push("addressing_reader")
  if (count(TASK_VERBS, t) >= 3 || count(NUMBERING, t) >= 3) signals.push("multi_part")
  const own = count(OWN_VOICE, t)
  const score = signals.length - Math.floor(own / 2)
  // A task text asks, it does not explain: question marks add a little weight.
  return {
    assignmentTask: score >= 3 && own < 3,
    score,
    signals,
    offer: INTEGRITY_OFFER,
  }
}
