import { walkBlocks } from "../blocks"
import { LIMITS, countWords } from "../limits"
import type { LufUnit } from "../types"
import { issue, type ValidateOptions, type ValidationIssue } from "./issues"

const C = "language_length" as const

const STOPWORDS: Record<string, string> = {
  en: "the and of to is are in that it for with on as this by at an be which from was were not or if you your",
  de: "der die das und ist nicht ein eine zu mit den von auf für im dem des sich auch werden wenn wird sind oder wie bei nach",
  fr: "le la les des et est un une du que pour dans pas sur avec au qui ce par sont ou il elle nous vous",
  es: "el la los las de y es un una que en por con para se del al su como más pero son esta este",
  it: "il lo la gli le di e è un una che per con non del della sono in da si come più ma anche",
  nl: "de het een en van is dat op te voor met niet zijn die er aan ook als dit bij naar maar",
  pt: "o a os as de e é um uma que em para com não por do da dos se mais mas são como",
}
const STOP_SETS = Object.fromEntries(Object.entries(STOPWORDS).map(([k, v]) => [k, new Set(v.split(" "))])) as Record<string, Set<string>>

/** Languages `detectLanguage` knows. */
export const DETECTABLE_LANGUAGES = Object.keys(STOPWORDS)

export const baseLanguage = (tag: string): string => tag.toLowerCase().split("-")[0] as string

/** Stop-word based guess. Returns hit shares per language; undefined when there is too little text. */
export function languageScores(text: string): { words: number; hits: Record<string, number> } {
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? []
  const hits: Record<string, number> = {}
  for (const [lang, set] of Object.entries(STOP_SETS)) hits[lang] = words.filter((w) => set.has(w)).length
  return { words: words.length, hits }
}

/** The learner-facing prose of a unit (no answer keys, no code). */
export function unitProse(unit: LufUnit): string {
  const parts: string[] = [unit.title, unit.goal]
  for (const s of unit.steps) parts.push(s.title)
  for (const { block: b } of walkBlocks(unit)) {
    switch (b.type) {
      case "text":
      case "callout":
        parts.push(b.md)
        break
      case "state_text":
        for (const c of b.cases) parts.push(c.md)
        break
      case "stepper":
        for (const st of b.steps) parts.push("shown" in st ? st.shown : (st.md ?? ""))
        break
      default:
    }
    if ("prompt" in b && b.prompt) parts.push(b.prompt)
    if ("feedback" in b && b.feedback) parts.push(b.feedback.correct, b.feedback.wrong, ...(b.feedback.hints ?? []))
  }
  return parts.join("\n")
}

/** Check 7: language and length (code). */
export function checkLanguageAndLength(unit: LufUnit, opts: ValidateOptions = {}): ValidationIssue[] {
  const out: ValidationIssue[] = []
  const add = (path: string, code: string, message: string) => out.push(issue(C, path, code, message))

  if (unit.steps.length < LIMITS.minSteps || unit.steps.length > LIMITS.maxSteps) {
    add("steps", "step_count", `A unit has ${LIMITS.minSteps} to ${LIMITS.maxSteps} steps, not ${unit.steps.length}`)
  }
  unit.steps.forEach((s, i) => {
    if (s.blocks.length > LIMITS.maxBlocksPerStep) add(`steps[${i}].blocks`, "too_many_blocks", `A step holds at most ${LIMITS.maxBlocksPerStep} blocks, not ${s.blocks.length}`)
  })
  const over = (path: string, md: string) => {
    const n = countWords(md)
    if (n > LIMITS.maxTextWords) add(path, "text_too_long", `Text is ${n} words; the limit is ${LIMITS.maxTextWords}`)
  }
  for (const { block: b, path } of walkBlocks(unit)) {
    if (b.type === "text" || b.type === "callout") over(`${path}.md`, b.md)
    if (b.type === "state_text") b.cases.forEach((c, i) => over(`${path}.cases[${i}].md`, c.md))
    if (b.type === "stepper") b.steps.forEach((st, i) => over(`${path}.steps[${i}]`, "shown" in st ? st.shown : (st.md ?? "")))
  }

  if (opts.expectedLanguage && baseLanguage(unit.language) !== baseLanguage(opts.expectedLanguage)) {
    add("language", "language_not_expected", `Unit language is "${unit.language}" but the course language is "${opts.expectedLanguage}"`)
  }
  const declared = baseLanguage(unit.language)
  if (STOP_SETS[declared]) {
    const { words, hits } = languageScores(unitProse(unit))
    if (words >= 25) {
      const [bestLang, bestHits] = Object.entries(hits).reduce((a, b) => (b[1] > a[1] ? b : a))
      const declaredHits = hits[declared] ?? 0
      if (bestLang !== declared && bestHits >= 5 && bestHits > declaredHits * 1.5) {
        add("language", "language_mismatch", `The text looks ${bestLang} but the unit declares "${unit.language}"`)
      }
    }
  }
  return out
}
