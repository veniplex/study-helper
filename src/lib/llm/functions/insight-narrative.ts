import { z } from "zod"
import { buildEnvelope, type FunctionEnvelope } from "../envelope"
import * as gateway from "../gateway"
import { composePrompt } from "../prompts"
import { createDataWrapper } from "../untrusted"
import type { GatewayError, LlmUsage } from "../types"

/**
 * F20 "Insight narrative" (spec 4.4, tier S): three short statements about the
 * learner's week, each with one recommended action. Prompt files: `prompts/F20/`.
 *
 * Privacy by construction: the input type `InsightFacts` holds numbers, ids
 * and course/topic titles only, and `insightFactsSchema` is strict, so a field
 * that could carry an answer (or anything else) is rejected at runtime and
 * cannot be added to the type without changing this schema. The app works
 * without a model: `narrativeFromTemplates` writes the same three statements
 * from the numbers, in both app languages.
 */

export const FUNCTION_ID = "F20" as const

/** The closed set of actions the UI renders as buttons. */
export const INSIGHT_ACTION_VERBS = ["start_session", "practise_topic", "take_mock_exam", "rebalance_plan", "add_material"] as const
export type InsightActionVerb = (typeof INSIGHT_ACTION_VERBS)[number]

export const INSIGHT_LANGUAGES = ["de", "en"] as const
export type InsightLanguage = (typeof INSIGHT_LANGUAGES)[number]

const idField = z.string().min(1).max(80)
const titleField = z.string().max(120)
const count = z.number().int().min(0).max(1_000_000)
const share = z.number().min(0).max(1)

export const insightFactsSchema = z
  .object({
    language: z.enum(INSIGHT_LANGUAGES),
    week: z
      .object({
        weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        activeDays: z.number().int().min(0).max(7),
        studyMinutes: count,
        plannedMinutes: count,
        doneMinutes: count,
        reviews: count,
        answers: count,
        streak: count,
        dueToday: count,
        queueMinutes: count,
      })
      .strict(),
    calibration: z.object({ sureAnswers: count, sureWrongShare: share.nullable() }).strict(),
    courses: z
      .array(
        z
          .object({
            id: idField,
            title: titleField,
            examInDays: z.number().int().min(0).max(5000).nullable(),
            readiness: share.nullable(),
            readinessChange: z.number().min(-1).max(1).nullable(),
            elements: count,
            planStatus: z.enum(["on_track", "tight", "infeasible", "legacy", "none"]),
            shortfallMin: count,
            mocksDone: count,
            weakTopics: z
              .array(z.object({ id: idField, title: titleField, readiness: share.nullable() }).strict())
              .max(3),
          })
          .strict()
      )
      .max(8),
  })
  .strict()

export type InsightFacts = z.infer<typeof insightFactsSchema>

const statementSchema = z.object({
  text: z.string().min(1).max(220),
  action: z.object({ verb: z.enum(INSIGHT_ACTION_VERBS), ref: idField.optional() }),
})
export const insightNarrativeSchema = z.object({ statements: z.array(statementSchema).length(3) })

export type InsightStatement = { text: string; action: { verb: InsightActionVerb; ref?: string } }
export type InsightNarrative = { statements: InsightStatement[] }

export type InsightOutcome = {
  source: "model" | "template"
  narrative: InsightNarrative
  /** Why the model was not used (template only). */
  reason?: string
  envelope?: FunctionEnvelope<InsightNarrative>
}

// ---- tone and reference checks -------------------------------------------------

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u
const GUILT = [/\blazy\b/i, /\bfail(ed|ure|ing)?\b/i, /\bshould have\b/i, /\bslack/i, /\bshame/i, /\bexcuse/i, /\bfaul\b/i, /\bversag/i, /\bhättest\b/i, /\bschäm/i]

/** Problems with a statement's wording per the Bento content rules (empty = fine). */
export function toneProblems(text: string): string[] {
  const out: string[] = []
  if (text.includes("!")) out.push("exclamation mark")
  if (EMOJI.test(text)) out.push("emoji")
  if (GUILT.some((r) => r.test(text))) out.push("guilt wording")
  if (text.length > 200) out.push("too long")
  return out
}

/** The ids an action may refer to. */
function refSets(facts: InsightFacts) {
  return {
    courses: new Set(facts.courses.map((c) => c.id)),
    topics: new Set(facts.courses.flatMap((c) => c.weakTopics.map((t) => t.id))),
  }
}

/** Null when the narrative is usable, else the reason it is not. */
export function narrativeProblem(n: InsightNarrative, facts: InsightFacts): string | null {
  const { courses, topics } = refSets(facts)
  for (const s of n.statements) {
    const tone = toneProblems(s.text)
    if (tone.length > 0) return `tone: ${tone.join(", ")}`
    const { verb, ref } = s.action
    if (verb === "practise_topic" && !(ref && topics.has(ref))) return "practise_topic without a known topic"
    if ((verb === "take_mock_exam" || verb === "add_material") && !(ref && courses.has(ref))) return `${verb} without a known course`
    if (verb === "rebalance_plan" && ref && !courses.has(ref)) return "rebalance_plan with an unknown course"
    if (verb === "start_session" && ref) return "start_session takes no ref"
  }
  return null
}

// ---- deterministic fallback ----------------------------------------------------

type Copy = {
  weekNone: string
  weekPlanned: (p: { days: number; done: number; planned: number }) => string
  weekPlain: (p: { days: number; minutes: number }) => string
  courseReadiness: (p: { course: string; pct: number; change: string; weak: string }) => string
  up: (n: number) => string
  down: (n: number) => string
  weak: (p: { topic: string; pct: number }) => string
  shortfall: (p: { course: string; minutes: number }) => string
  mock: (p: { course: string; days: number }) => string
  calibration: (p: { pct: number }) => string
  material: (p: { course: string }) => string
  queue: (p: { reviews: number; minutes: number }) => string
  queueNone: string
  generic: string
}

const COPY: Record<InsightLanguage, Copy> = {
  en: {
    weekNone: "No study session this week yet. Ten minutes is enough to start.",
    weekPlanned: ({ days, done, planned }) => `You studied on ${days} of 7 days: ${done} of ${planned} planned minutes done.`,
    weekPlain: ({ days, minutes }) => `You studied on ${days} of 7 days, ${minutes} minutes in total.`,
    courseReadiness: ({ course, pct, change, weak }) => `${course} is at ${pct} percent${change}.${weak}`,
    up: (n) => `, up ${n} points`,
    down: (n) => `, down ${n} points`,
    weak: ({ topic, pct }) => ` Weakest topic: ${topic} at ${pct} percent.`,
    shortfall: ({ course, minutes }) => `${minutes} minutes for ${course} do not fit before the exam yet. The plan shows what could move.`,
    mock: ({ course, days }) => `${course}: exam in ${days} days and no mock exam yet.`,
    calibration: ({ pct }) => `${pct} percent of the answers you were sure about were wrong. Recalling before checking sharpens that.`,
    material: ({ course }) => `${course} has no mapped material yet, so the plan has nothing to schedule for it.`,
    queue: ({ reviews, minutes }) => `${reviews} reviews are due today, about ${minutes} minutes.`,
    queueNone: "Nothing is due today. New material is a good use of the time.",
    generic: "Add an exam date to a course and the plan counts backwards from it.",
  },
  de: {
    weekNone: "Diese Woche noch keine Lerneinheit. Zehn Minuten reichen für den Start.",
    weekPlanned: ({ days, done, planned }) => `Du hast an ${days} von 7 Tagen gelernt: ${done} von ${planned} geplanten Minuten erledigt.`,
    weekPlain: ({ days, minutes }) => `Du hast an ${days} von 7 Tagen gelernt, insgesamt ${minutes} Minuten.`,
    courseReadiness: ({ course, pct, change, weak }) => `${course} steht bei ${pct} Prozent${change}.${weak}`,
    up: (n) => `, ${n} Punkte mehr`,
    down: (n) => `, ${n} Punkte weniger`,
    weak: ({ topic, pct }) => ` Schwächstes Thema: ${topic} mit ${pct} Prozent.`,
    shortfall: ({ course, minutes }) => `${minutes} Minuten für ${course} passen noch nicht vor die Prüfung. Der Plan zeigt, was sich verschieben lässt.`,
    mock: ({ course, days }) => `${course}: Prüfung in ${days} Tagen und noch keine Probeklausur.`,
    calibration: ({ pct }) => `${pct} Prozent der Antworten, bei denen du dir sicher warst, waren falsch. Erst abrufen, dann nachsehen schärft das.`,
    material: ({ course }) => `${course} hat noch kein aufbereitetes Material, der Plan hat dafür nichts einzuplanen.`,
    queue: ({ reviews, minutes }) => `Heute sind ${reviews} Wiederholungen fällig, etwa ${minutes} Minuten.`,
    queueNone: "Heute ist nichts fällig. Neuer Stoff ist eine gute Nutzung der Zeit.",
    generic: "Trag bei einem Kurs ein Prüfungsdatum ein, dann rechnet der Plan von dort rückwärts.",
  },
}

const pct = (x: number) => Math.round(x * 100)

/**
 * Three statements from the numbers alone, no model. Priority: the shape of
 * the week, the nearest exam (readiness, then what blocks it), calibration,
 * a course without material, today's queue; padded so there are always three.
 */
export function narrativeFromTemplates(facts: InsightFacts): InsightNarrative {
  const c = COPY[facts.language]
  const w = facts.week
  const out: InsightStatement[] = []

  // 1. The week.
  if (w.activeDays === 0 && w.doneMinutes === 0) out.push({ text: c.weekNone, action: { verb: "start_session" } })
  else if (w.plannedMinutes > 0)
    out.push({ text: c.weekPlanned({ days: w.activeDays, done: w.doneMinutes, planned: w.plannedMinutes }), action: { verb: "start_session" } })
  else out.push({ text: c.weekPlain({ days: w.activeDays, minutes: w.studyMinutes }), action: { verb: "start_session" } })

  const exams = facts.courses.filter((x) => x.examInDays != null).sort((a, b) => a.examInDays! - b.examInDays! || (a.id < b.id ? -1 : 1))
  const rest: InsightStatement[] = []

  // 2. The nearest exam with a readiness figure.
  const near = exams.find((x) => x.readiness != null)
  if (near) {
    const weak = [...near.weakTopics].sort((a, b) => (a.readiness ?? 1) - (b.readiness ?? 1) || (a.id < b.id ? -1 : 1))[0]
    const ch = near.readinessChange
    const change = ch == null || Math.abs(Math.round(ch * 100)) < 1 ? "" : ch > 0 ? c.up(pct(ch)) : c.down(-pct(ch))
    out.push({
      text: c.courseReadiness({
        course: near.title,
        pct: pct(near.readiness!),
        change,
        weak: weak && weak.readiness != null ? c.weak({ topic: weak.title, pct: pct(weak.readiness) }) : "",
      }),
      action: weak ? { verb: "practise_topic", ref: weak.id } : { verb: "take_mock_exam", ref: near.id },
    })
  }

  // What blocks it, in order of weight.
  for (const x of exams) {
    if (x.planStatus === "infeasible" && x.shortfallMin > 0)
      rest.push({ text: c.shortfall({ course: x.title, minutes: x.shortfallMin }), action: { verb: "rebalance_plan", ref: x.id } })
  }
  for (const x of exams) {
    if (x.examInDays != null && x.examInDays <= 21 && x.mocksDone === 0 && x.elements > 0)
      rest.push({ text: c.mock({ course: x.title, days: x.examInDays }), action: { verb: "take_mock_exam", ref: x.id } })
  }
  if (facts.calibration.sureAnswers >= 10 && (facts.calibration.sureWrongShare ?? 0) >= 0.2)
    rest.push({ text: c.calibration({ pct: pct(facts.calibration.sureWrongShare!) }), action: { verb: "start_session" } })
  for (const x of facts.courses.filter((y) => y.elements === 0).sort((a, b) => (a.id < b.id ? -1 : 1)))
    rest.push({ text: c.material({ course: x.title }), action: { verb: "add_material", ref: x.id } })
  rest.push(
    w.dueToday > 0
      ? { text: c.queue({ reviews: w.dueToday, minutes: w.queueMinutes }), action: { verb: "start_session" } }
      : { text: c.queueNone, action: { verb: "start_session" } }
  )
  rest.push({ text: c.generic, action: { verb: "start_session" } })

  for (const s of rest) if (out.length < 3) out.push(s)
  return { statements: out.slice(0, 3) }
}

// ---- model call ----------------------------------------------------------------

/**
 * F20 with a template fallback: never fails. Without a model, on a model
 * error, or when the model's wording or references break the rules, the
 * template narrative is returned and `reason` says why.
 */
export async function generateInsightNarrative(
  rawFacts: InsightFacts,
  ctx: { userId: string; onUsage?: (usage: LlmUsage, model?: string) => void | Promise<void> }
): Promise<InsightOutcome> {
  const facts = insightFactsSchema.parse(rawFacts)
  const fallback = (reason: string): InsightOutcome => ({ source: "template", narrative: narrativeFromTemplates(facts), reason })

  const avail = await gateway.functionAvailability(FUNCTION_ID, ctx.userId)
  if (!avail.available) return fallback(avail.error.kind === "unavailable" ? (avail.error.reason ?? "unavailable") : avail.error.kind)

  const factsJson = JSON.stringify(facts, null, 1)
  const wrapper = createDataWrapper([factsJson])
  const composed = await composePrompt(FUNCTION_ID, {
    nonce: wrapper.nonce,
    language: facts.language,
    vars: {
      output_language: facts.language === "de" ? "German (du form)" : "English",
      facts_block: wrapper.wrap("other", factsJson),
    },
  })
  let result: Awaited<ReturnType<typeof gateway.generate<z.infer<typeof insightNarrativeSchema>>>>
  try {
    result = await gateway.generate({
      functionId: FUNCTION_ID,
      tier: "S",
      system: composed.system,
      messages: [{ role: "user", content: composed.task }],
      schema: insightNarrativeSchema,
      temperature: 0.2,
      maxOutputTokens: 700,
      userId: ctx.userId,
      promptVersion: composed.version,
      dataNonce: wrapper.nonce,
    })
  } catch {
    return fallback("model_error")
  }
  await ctx.onUsage?.(result.usage, result.model)
  if (!result.ok) return fallback(result.error.kind)
  if (!result.json) return fallback("no_output")
  const narrative: InsightNarrative = {
    statements: result.json.statements.map((s) => ({
      text: s.text.trim(),
      action: s.action.ref ? { verb: s.action.verb, ref: s.action.ref } : { verb: s.action.verb },
    })),
  }
  const problem = narrativeProblem(narrative, facts)
  if (problem) return fallback(problem)
  return {
    source: "model",
    narrative,
    envelope: buildEnvelope({
      functionId: FUNCTION_ID,
      promptVersion: composed.version,
      language: facts.language,
      result: narrative,
      usage: result.usage,
      model: result.model,
      selfCheck: { grounded: true, notes: "aggregated numbers only" },
    }),
  }
}

export type { GatewayError }
