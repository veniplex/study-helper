import type { ClosedBlock } from "@/lib/luf"
import type { ModelCall, ModelCallResult } from "@/lib/llm/provider"
import { ITEM_BLOCK_TYPES } from "../forms"
import { answerFromKey, wrongAnswer } from "./answers"

/**
 * A scripted stand-in for the model provider, for tests of F06/F07/F10/F11/F12
 * and the blind solve through the real gateway (mock `@/lib/llm/provider` with
 * it). It recognises each prompt by its system text and answers like a careful
 * model would, built mechanically from the elements in the prompt: cards from
 * the statements, questions in a form the slot allows (cloze, short answer,
 * choice with the titles of sibling elements, true/false). Options bend the
 * answers to exercise the validators and the repair round.
 */

export type FakeKind = "cards" | "questions" | "blind" | "grounding" | "elaboration" | "aid" | "adapt" | "other"
export type FakeCall = { kind: FakeKind; call: ModelCall }

type Bend<T> = (out: T, ctx: { call: number }) => unknown

export type ItemsFakeOptions = {
  /** Edit the F06 answer (the output object `{cards: [...]}`). `call` counts F06 calls from 0. */
  cards?: Bend<{ cards: Record<string, unknown>[] }>
  /** Edit the F07 answer. */
  questions?: Bend<{ questions: Record<string, unknown>[] }>
  /** Verdict per statement of the grounding check (default: supported). */
  grounding?: (item: { id: string; statement: string }) => "supported" | "unsupported" | "contradicted"
  /** What the blind solver does per question (default: answers correctly). */
  blind?: (q: { id: string; view: Record<string, unknown>; block: ClosedBlock | null }) => "agree" | "disagree" | "ambiguous" | "missing" | "skip"
  /** Answer keys by question id (for tests that call the solver directly); else looked up by prompt among the produced questions. */
  keys?: ReadonlyMap<string, ClosedBlock>
  /** Throw on the nth call (0-based over all calls). */
  failOnCall?: (index: number, kind: FakeKind) => Error | null
  tokens?: { input: number; output: number }
}

const usage = (t: { input: number; output: number }) => ({ inputTokens: t.input, outputTokens: t.output, totalTokens: t.input + t.output })

export function kindOf(system: string): FakeKind {
  if (system.includes("write recall cards for a learner")) return "cards"
  if (system.includes("write exam-style practice questions")) return "questions"
  if (system.includes("solve practice questions the way a learner would")) return "blind"
  if (system.includes("check whether statements are supported")) return "grounding"
  if (system.includes("write one or two elaboration prompts")) return "elaboration"
  if (system.includes("write one memory aid")) return "aid"
  if (system.includes("adapt one practice item")) return "adapt"
  return "other"
}

const longestWord = (text: string): string =>
  (text.match(/[\p{L}]{6,}/gu) ?? ["thing"]).sort((a, b) => b.length - a.length)[0] as string

type ElementLine = { tag: string; type: string; title: string; statement: string; chunks: string[]; allowed: string[]; wanted: number }

function parseElements(text: string): Map<string, ElementLine> {
  const out = new Map<string, ElementLine>()
  for (const m of text.matchAll(/^(E\d+) \[(\w+)\] "(.*)": (.*)$/gm)) {
    const tag = m[1] as string
    let statement = m[4] as string
    const allowed = /\| card types allowed: ([^|]*)/.exec(statement)?.[1]?.split(",").map((s) => s.trim()) ?? []
    const wanted = Number(/\| cards wanted: (\d+)/.exec(statement)?.[1] ?? 0)
    const excerpts = /\(excerpts: ([^)]*)\)\s*$/.exec(statement)?.[1] ?? /\| excerpts: ([^|]*)/.exec(statement)?.[1] ?? ""
    const chunks = excerpts.split(",").map((s) => s.trim()).filter((s) => /^C\d+$/.test(s))
    statement = statement.replace(/\s*\|.*$/, "").replace(/\s*\(excerpts:[^)]*\)\s*$/, "")
    out.set(tag, { tag, type: m[2] as string, title: m[3] as string, statement, chunks, allowed, wanted })
  }
  return out
}

function firstTag(text: string): string {
  return /<<<DATA nonce=\w+ kind="chunk" id="(C\d+)"/.exec(text)?.[1] ?? "C1"
}

export function createItemsFakeModel(options: ItemsFakeOptions = {}) {
  const calls: FakeCall[] = []
  const tokens = options.tokens ?? { input: 100, output: 50 }
  /** Questions produced so far, by prompt text: the blind solver "reads the excerpts" through this registry. */
  const produced = new Map<string, ClosedBlock>()
  let cardCalls = 0
  let questionCalls = 0

  const respond = (call: ModelCall): ModelCallResult => {
    const kind = kindOf(call.system)
    const index = calls.length
    calls.push({ kind, call })
    const failure = options.failOnCall?.(index, kind)
    if (failure) throw failure
    const user = call.messages[0]?.content ?? ""
    const isRepair = call.messages.length > 1
    let object: unknown

    if (kind === "cards") {
      const els = parseElements(user)
      const cards: Record<string, unknown>[] = []
      for (const e of els.values()) {
        for (let n = 0; n < e.wanted; n++) {
          const word = longestWord(e.statement)
          cards.push(
            n === 0
              ? { element: e.tag, front: `What does the material state about ${e.title}?`, back: e.statement, cardType: e.allowed[0] ?? "fact", sources: [e.chunks[0] ?? firstTag(user)] }
              : { element: e.tag, front: e.statement.replace(word, "___"), back: word, cardType: "cloze", sources: [e.chunks[0] ?? firstTag(user)] }
          )
        }
      }
      object = options.cards ? options.cards({ cards }, { call: cardCalls }) : { cards }
      if (!isRepair) cardCalls++
    } else if (kind === "questions") {
      const els = parseElements(user)
      const siblings = [...user.matchAll(/^- (.+?): (.+)$/gm)]
        .map((m) => ({ title: m[1] as string, statement: m[2] as string }))
        .filter((x) => !ITEM_BLOCK_TYPES.includes(x.title as never))
      const questions: Record<string, unknown>[] = []
      for (const m of user.matchAll(/^(S\d+): element (E\d+), level (\w+), forms allowed: (.*)$/gm)) {
        const el = els.get(m[2] as string)
        if (!el) continue
        const forms = (m[4] as string).split(",").map((s) => s.trim())
        const level = m[3] as string
        const supported = ["cloze", "choice", "short_answer", "long_answer", "true_false"].filter((f) => forms.includes(f))
        // Prefer the form that matches the level; any allowed one will do.
        const preferred = level === "recall" ? "cloze" : level === "understand" ? "short_answer" : "choice"
        const distractors = [...siblings.map((x) => x.title), ...[...els.values()].map((x) => x.title)].filter((t, i, all) => t !== el.title && all.indexOf(t) === i)
        let form = supported.includes(preferred) ? preferred : (supported[0] ?? "choice")
        if (form === "choice" && distractors.length < 2) form = "true_false"
        const word = longestWord(el.statement)
        const feedback = { correct: el.statement.slice(0, 380), wrong: `Look again at ${el.title}.` }
        let block: Record<string, unknown>
        if (form === "cloze") {
          block = { type: "cloze", prompt: `Complete the statement about ${el.title}.`, template: el.statement.replace(word, "{{g1}}"), gaps: { g1: { accept: [word] } }, feedback }
        } else if (form === "short_answer" || form === "long_answer") {
          block = {
            type: form,
            prompt: `Explain in your own words: ${el.title}.`,
            rubric: [
              { id: "r1", text: el.statement.slice(0, 190), points: 2, sources: [{ tag: el.chunks[0] ?? firstTag(user) }] },
              { id: "r2", text: `Uses the key term ${word}`, points: 1, sources: [{ tag: el.chunks[0] ?? firstTag(user) }] },
            ],
            feedback,
          }
        } else if (form === "true_false") {
          block = {
            type: "true_false",
            prompt: "Judge each statement.",
            statements: [
              { id: "s1", text: el.statement.slice(0, 190), correct: true },
              { id: "s2", text: `${el.title} has nothing to do with the topic.`, correct: false },
            ],
            feedback,
          }
        } else {
          const titles = distractors.slice(0, 3)
          const options = [el.title, ...titles].map((text, i) => ({ id: String.fromCharCode(97 + i), text: text.slice(0, 80) }))
          block = { type: "choice", prompt: `Which idea does this describe: ${el.statement.slice(0, 250)}`, options, correct: ["a"], multiple: false, feedback }
        }
        questions.push({ slot: m[1], block, explanation: "", sources: [el.chunks[0] ?? firstTag(user)] })
        const promptText = String(block.prompt ?? block.template)
        produced.set(promptText, { ...block, id: "q" } as unknown as ClosedBlock)
      }
      object = options.questions ? options.questions({ questions }, { call: questionCalls }) : { questions }
      if (!isRepair) questionCalls++
    } else if (kind === "blind") {
      const results: unknown[] = []
      for (const m of user.matchAll(/Question (\S+):\n(\{.*\})/g)) {
        const id = m[1] as string
        const view = JSON.parse(m[2] as string) as Record<string, unknown>
        const key = options.keys?.get(id) ?? produced.get(String(view.prompt ?? view.template)) ?? null
        const decision = options.blind?.({ id, view, block: key }) ?? "agree"
        if (decision === "ambiguous") results.push({ id, answer: key ? answerFromKey(key) : null, ambiguous: true, reason: "two options fit" })
        else if (decision === "missing") results.push({ id, answer: null, ambiguous: false, missingInformation: true, reason: "needs a figure value" })
        else if (decision === "disagree") results.push({ id, answer: key ? wrongAnswer(key) : null, ambiguous: false })
        else results.push({ id, answer: key ? answerFromKey(key) : null, ambiguous: false, missingInformation: false })
      }
      object = { results }
    } else if (kind === "grounding") {
      const items = [...user.matchAll(/Statement ([^\s:]+): (.+)/g)].map((m) => ({ id: m[1] as string, statement: m[2] as string }))
      const verdict = options.grounding ?? (() => "supported" as const)
      object = { verdicts: items.map((i) => ({ id: i.id, verdict: verdict(i), note: verdict(i) === "supported" ? "" : "not in the excerpt" })) }
    } else if (kind === "elaboration") {
      object = { prompts: [{ kind: "why", text: "Why does this hold?" }, { kind: "relate", text: "How does this connect to the other ideas of the topic?" }] }
    } else if (kind === "aid") {
      object = { kind: "analogy", text: "Think of a rubber band that stretches when pulled.", limits: "A rubber band snaps back by itself." }
    } else if (kind === "adapt") {
      const instruction = /Instruction: (\w+)/.exec(user)?.[1] ?? "new_variant"
      const itemKind = /Item kind: (\w+)/.exec(user)?.[1] ?? "card"
      const tag = firstTag(user)
      if (itemKind === "card") {
        const front = /Card front: (.*)/.exec(user)?.[1] ?? "Question"
        const back = /Card back: (.*)/.exec(user)?.[1] ?? "Answer"
        const target = /Target language: (.*)/.exec(user)?.[1]?.trim()
        const newFront =
          instruction === "other_language" ? `[${target}] ${front}` : instruction === "simpler" ? `In short: ${front}` : instruction === "harder" ? `Explain and justify: ${front}` : `Another way to ask: ${front}`
        object = { front: newFront, back, cardType: "fact", sources: [tag] }
      } else {
        const block = JSON.parse(/Block JSON: (\{.*\})/.exec(user)?.[1] ?? "{}") as Record<string, unknown>
        const prompt = String(block.prompt ?? "")
        object = { block: { ...block, ...(block.prompt ? { prompt: `${instruction}: ${prompt}`.slice(0, 390) } : {}) }, explanation: "", sources: [tag] }
      }
    } else {
      throw new Error("unexpected prompt in fake model")
    }
    return { text: JSON.stringify(object), object, usage: usage(tokens) }
  }

  return { respond, calls, produced, count: (kind: FakeKind) => calls.filter((c) => c.kind === kind).length }
}
