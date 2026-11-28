import type { ModelCall, ModelCallResult } from "@/lib/llm/provider"
import { normalizeTitleKey } from "../text"
import { goldenElementsOutput, goldenTopicMapOutput, type GoldenCourse } from "./types"

/**
 * A scripted stand-in for the model provider, for tests of F02/F03 through the
 * real gateway (mock `@/lib/llm/provider` with it). It recognises each prompt by
 * its system text and answers like a perfect model would for a golden course;
 * options bend the answers to exercise the validators.
 */

export type FakeCall = { kind: "map" | "reduce" | "elements" | "grounding" | "profile" | "other"; call: ModelCall }

export type FakeModelOptions = {
  course: GoldenCourse
  /** Verdict per statement of the grounding check (default: everything supported). */
  grounding?: (item: { id: string; statement: string }) => "supported" | "unsupported" | "contradicted"
  /** Edit an F03 answer (topic title given). */
  elements?: (topicTitle: string, out: ReturnType<typeof goldenElementsOutput>) => unknown
  /** Edit an F02 answer (single pass or one window). */
  map?: (out: ReturnType<typeof goldenTopicMapOutput>) => unknown
  /** Throw on the nth call (0-based, counted over all calls) to simulate a crash or a provider error. */
  failOnCall?: (index: number, kind: FakeCall["kind"]) => Error | null
  tokens?: { input: number; output: number }
}

const usage = (t: { input: number; output: number }) => ({
  inputTokens: t.input,
  outputTokens: t.output,
  totalTokens: t.input + t.output,
})

function kindOf(system: string): FakeCall["kind"] {
  if (system.includes("build the topic map of one course")) return "map"
  if (system.includes("merge draft topic lists")) return "reduce"
  if (system.includes("extract the knowledge elements of ONE topic")) return "elements"
  if (system.includes("check whether statements are supported")) return "grounding"
  if (system.includes("detect the course profile")) return "profile"
  return "other"
}

export function createFakeModel(options: FakeModelOptions) {
  const calls: FakeCall[] = []
  const tokens = options.tokens ?? { input: 100, output: 50 }
  const course = options.course

  const respond = (call: ModelCall): ModelCallResult => {
    const kind = kindOf(call.system)
    const index = calls.length
    calls.push({ kind, call })
    const failure = options.failOnCall?.(index, kind)
    if (failure) throw failure
    // The task is the first message (a repair call appends the model's answer and the errors).
    const user = call.messages[0]?.content ?? ""
    let object: unknown

    if (kind === "map") {
      // Only the chunks present in this window.
      const present = new Set([...user.matchAll(/id="C(\d+)"/g)].map((m) => Number(m[1])))
      const full = goldenTopicMapOutput(course)
      const topics = full.topics
        .map((t) => ({ ...t, chunks: t.chunks.filter((c) => present.has(Number(c.slice(1)))) }))
        .filter((t) => t.chunks.length > 0)
      object = options.map ? options.map({ topics }) : { topics }
    } else if (kind === "reduce") {
      // Group the drafts by the golden topic with the same title.
      const drafts = [...user.matchAll(/\[(w\d+\.[^\]]+|[ab]\d+\.[^\]]+)\] "([^"]+)"/g)].map((m) => ({
        key: m[1]!,
        title: m[2]!,
      }))
      const byTitle = new Map<string, string[]>()
      for (const d of drafts) byTitle.set(normalizeTitleKey(d.title), [...(byTitle.get(normalizeTitleKey(d.title)) ?? []), d.key])
      object = {
        topics: course.topics
          .filter((t) => byTitle.has(normalizeTitleKey(t.title)))
          .map((t) => ({
            key: t.key,
            title: t.title,
            summary: t.summary,
            parentKey: t.parentKey,
            prerequisiteKeys: t.prerequisiteKeys,
            weight: t.weight,
            fromDrafts: byTitle.get(normalizeTitleKey(t.title)) ?? [],
            thin: t.thin,
          })),
      }
    } else if (kind === "elements") {
      const title = /Topic: (.+)/.exec(user)?.[1]?.trim() ?? ""
      const topic = course.topics.find((t) => normalizeTitleKey(t.title) === normalizeTitleKey(title))
      const out = topic ? goldenElementsOutput(topic) : { elements: [] }
      object = options.elements ? options.elements(title, out) : out
    } else if (kind === "grounding") {
      const items = [...user.matchAll(/Statement ([^\s:]+): (.+)/g)].map((m) => ({ id: m[1]!, statement: m[2]! }))
      const verdict = options.grounding ?? (() => "supported" as const)
      object = {
        verdicts: items.map((i) => {
          const v = verdict(i)
          return { id: i.id, verdict: v, note: v === "supported" ? "" : "not in the excerpt" }
        }),
      }
    } else if (kind === "profile") {
      object = {
        knowledgeMix: { fact: 0.2, concept: 0.4, structure: 0, principle: 0.2, procedure: 0.2, case: 0, argument: 0, production: 0 },
        notations: [],
        answerConventions: "",
        terminologyStrictness: "medium",
        language: course.language,
      }
    } else {
      throw new Error("unexpected prompt in fake model")
    }
    return { text: JSON.stringify(object), object, usage: usage(tokens) }
  }

  return { respond, calls, count: (kind: FakeCall["kind"]) => calls.filter((c) => c.kind === kind).length }
}
