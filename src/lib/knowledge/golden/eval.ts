import type { GroundingChecker } from "@/lib/llm/functions/check-grounding"
import type { ExtractElementsOutcome, ExtractElementsInput } from "@/lib/llm/functions/extract-knowledge-elements"
import type { BuildTopicMapInput, TopicMapOutcome } from "@/lib/llm/functions/build-topic-map"
import type { FunctionContext } from "../types"
import { normalizeTitleKey } from "../text"
import { goldenPromptChunks, type GoldenCourse } from "./types"

/**
 * Evaluation of F02/F03 on a golden course (concept 9.1). Pure: the functions
 * are passed in, so the script `scripts/eval/knowledge.mjs` runs it against a
 * real model and the tests run it against a scripted one.
 *
 * Metrics per course:
 * - schemaPassRate: share of function runs (F02 windows aside, one per call) that
 *   produced valid structured output, repair included; firstTryRate: without repair.
 * - topics: found vs expected, how many golden topics were found (title overlap),
 *   and whether `thin` agreed with the golden flag.
 * - elements: per topic, share that passed the code screen (source rule + lexical
 *   pre-check), share judged `supported` by the grounding check, share unverified.
 * - tokens and latency per function.
 */

export type EvalDeps = {
  buildTopicMap: (input: BuildTopicMapInput, ctx: FunctionContext) => Promise<TopicMapOutcome>
  extractKnowledgeElements: (input: ExtractElementsInput, ctx: FunctionContext) => Promise<ExtractElementsOutcome>
  checker: GroundingChecker
  now?: () => number
}

export type CourseEval = {
  course: string
  field: string
  schemaPassRate: number
  firstTryRate: number
  topics: { found: number; expected: number; matched: number; thinAgreement: number }
  elements: {
    total: number
    perTopic: number
    screenPassRate: number
    groundingPassRate: number
    unverifiedRate: number
  }
  tokens: { input: number; output: number }
  latencyMs: { f02: number; f03: number; grounding: number }
  errors: string[]
}

function titleOverlap(a: string, b: string): number {
  const ta = new Set(normalizeTitleKey(a).split(" ").filter((w) => w.length > 2))
  const tb = new Set(normalizeTitleKey(b).split(" ").filter((w) => w.length > 2))
  if (ta.size === 0 || tb.size === 0) return 0
  let common = 0
  for (const w of ta) if (tb.has(w)) common++
  return common / Math.min(ta.size, tb.size)
}

const rate = (n: number, d: number) => (d === 0 ? 1 : n / d)

export async function evaluateCourse(
  course: GoldenCourse,
  deps: EvalDeps,
  ctx: FunctionContext
): Promise<CourseEval> {
  const now = deps.now ?? Date.now
  const chunks = goldenPromptChunks(course)
  const out: CourseEval = {
    course: course.id,
    field: course.field,
    schemaPassRate: 0,
    firstTryRate: 0,
    topics: { found: 0, expected: course.topics.length, matched: 0, thinAgreement: 0 },
    elements: { total: 0, perTopic: 0, screenPassRate: 0, groundingPassRate: 0, unverifiedRate: 0 },
    tokens: { input: 0, output: 0 },
    latencyMs: { f02: 0, f03: 0, grounding: 0 },
    errors: [],
  }
  let runs = 0
  let valid = 0
  let firstTry = 0
  let screened = 0
  let screenedOut = 0
  let checked = 0
  let supported = 0
  let unverified = 0
  const book = (usage: { inputTokens: number; outputTokens: number; calls: number }, ok: boolean) => {
    runs++
    if (ok) {
      valid++
      if (usage.calls <= 1) firstTry++
    }
    out.tokens.input += usage.inputTokens
    out.tokens.output += usage.outputTokens
  }

  const t0 = now()
  const map = await deps.buildTopicMap({ chunks }, ctx)
  out.latencyMs.f02 = now() - t0
  book(map.usage, map.ok)
  if (!map.ok) {
    out.errors.push(`F02: ${map.error.kind} ${map.error.message}`)
    finish()
    return out
  }
  const found = map.envelope.result.topics
  out.topics.found = found.length
  const chunkIndex = new Map(chunks.map((c, i) => [c.id, i + 1]))

  for (const g of course.topics) {
    const match = found.find((t) => titleOverlap(t.title, g.title) >= 0.5)
    if (!match) continue
    out.topics.matched++
    if ((match.status === "thin") === g.thin) out.topics.thinAgreement++
    const topicChunks = match.chunkIds.map((id) => chunks[(chunkIndex.get(id) ?? 1) - 1]!)
    const t1 = now()
    const ex = await deps.extractKnowledgeElements(
      { topic: { id: match.key, title: match.title, summary: match.summary }, chunks: topicChunks },
      ctx
    )
    out.latencyMs.f03 += now() - t1
    book(ex.usage, ex.ok)
    if (!ex.ok) {
      out.errors.push(`F03 ${match.title}: ${ex.error.kind} ${ex.error.message}`)
      continue
    }
    const { elements, rejected } = ex.envelope.result
    screened += elements.length
    screenedOut += rejected.length
    out.elements.total += elements.length
    if (elements.length === 0) continue
    const t2 = now()
    const check = await deps.checker.check(
      elements.map((e, i) => ({
        id: String(i),
        statement: e.statement,
        chunks: e.sources.map((s) => {
          const c = chunks[(chunkIndex.get(s.chunkId) ?? 1) - 1]!
          return { id: c.id, text: c.text, locator: c.locator?.label }
        }),
      })),
      ctx
    )
    out.latencyMs.grounding += now() - t2
    if (!check.ok) {
      out.errors.push(`grounding ${match.title}: ${check.error.kind}`)
      continue
    }
    out.tokens.input += check.usage.inputTokens
    out.tokens.output += check.usage.outputTokens
    for (const v of check.verdicts) {
      if (v.verdict === "unverified") unverified++
      else {
        checked++
        if (v.verdict === "supported") supported++
      }
    }
  }

  finish()
  return out

  function finish() {
    out.schemaPassRate = rate(valid, runs)
    out.firstTryRate = rate(firstTry, runs)
    out.elements.perTopic = out.topics.matched === 0 ? 0 : out.elements.total / out.topics.matched
    out.elements.screenPassRate = rate(screened, screened + screenedOut)
    out.elements.groundingPassRate = rate(supported, checked)
    out.elements.unverifiedRate = rate(unverified, unverified + checked)
    if (unverified + checked === 0) out.elements.unverifiedRate = 0
  }
}

/** Plain-text table of the metrics, for the script's output. */
export function formatEval(results: CourseEval[]): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`
  const rows = results.map((r) => [
    r.field,
    pct(r.schemaPassRate),
    pct(r.firstTryRate),
    `${r.topics.matched}/${r.topics.expected} (+${Math.max(0, r.topics.found - r.topics.expected)})`,
    `${r.topics.thinAgreement}/${r.topics.matched}`,
    r.elements.perTopic.toFixed(1),
    pct(r.elements.screenPassRate),
    pct(r.elements.groundingPassRate),
    `${r.tokens.input}+${r.tokens.output}`,
    `${Math.round(r.latencyMs.f02)}/${Math.round(r.latencyMs.f03)}/${Math.round(r.latencyMs.grounding)}`,
  ])
  const header = ["field", "schema", "1st try", "topics", "thin ok", "el/topic", "screen", "grounded", "tokens in+out", "ms F02/F03/check"]
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)))
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i]!)).join("  ")
  const errors = results.flatMap((r) => r.errors.map((e) => `${r.field}: ${e}`))
  return [line(header), ...rows.map(line), ...(errors.length ? ["", "errors:", ...errors] : [])].join("\n")
}
