import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/llm/gateway", () => ({}))
import { screenElements, type ExtractElementsModelOutput } from "@/lib/llm/functions/extract-knowledge-elements"
import { estimateEffort, THIN_TOPIC_WORDS } from "./effort"
import { GOLDEN_COURSES, goldenElementsOutput, goldenPromptChunks, goldenTopicMapOutput } from "./golden"
import { lexicalSupport, normalizeTitleKey, passesLexicalSupport, wordCount } from "./text"
import { finalizeTopicMap, type RawTopic } from "./topic-map-validate"
import type { PromptChunk } from "./types"

describe("golden mini-courses", () => {
  it("come from three different fields and carry locators on every chunk", () => {
    expect(GOLDEN_COURSES.map((c) => c.field)).toEqual(["economics", "law", "computer science"])
    for (const course of GOLDEN_COURSES) {
      for (const chunk of goldenPromptChunks(course)) {
        expect(chunk.locator?.label).toBeTruthy()
        expect(chunk.headingPath?.length).toBeGreaterThan(0)
      }
    }
  })

  it.each(GOLDEN_COURSES.map((c) => [c.field, c] as const))("%s: the expected topic map survives the validator unchanged", (_f, course) => {
    const chunks = goldenPromptChunks(course)
    const byTag = new Map(chunks.map((c, i) => [`C${i + 1}`, c]))
    const order = new Map(chunks.map((c, i) => [c.id, i]))
    const out = finalizeTopicMap(goldenTopicMapOutput(course).topics, byTag, order)
    expect(out.warnings).toEqual([])
    expect(out.topics.map((t) => t.title)).toEqual(course.topics.map((t) => t.title))
    expect(out.topics.map((t) => t.status === "thin")).toEqual(course.topics.map((t) => t.thin))
    expect(out.uncoveredChunkIds).toEqual([])
  })

  it.each(GOLDEN_COURSES.map((c) => [c.field, c] as const))("%s: every expected element passes source rule and lexical pre-check", (_f, course) => {
    const all = goldenPromptChunks(course)
    for (const topic of course.topics) {
      if (topic.elements.length === 0) continue
      const topicChunks = topic.chunks.map((n) => all[n - 1]!)
      const byTag = new Map(topicChunks.map((c, i) => [`C${i + 1}`, c]))
      const screened = screenElements(
        goldenElementsOutput(topic).elements as ExtractElementsModelOutput["elements"],
        byTag,
        topicChunks
      )
      expect(screened.rejected, topic.title).toEqual([])
      expect(screened.recited).toBe(0)
      expect(screened.elements).toHaveLength(topic.elements.length)
    }
  })
})

describe("lexicalSupport", () => {
  const source = "Price elasticity of demand is the percentage change in quantity demanded divided by the percentage change in price. In the example the equilibrium price is 4 euros."

  it("accepts a close paraphrase and rejects invented content", () => {
    const ok = lexicalSupport("Elasticity of demand divides the percentage change in quantity demanded by the percentage change in price.", [source])
    expect(passesLexicalSupport(ok)).toBe(true)
    const bad = lexicalSupport("Quantum tunnelling explains superconductors at low temperatures.", [source])
    expect(passesLexicalSupport(bad)).toBe(false)
  })

  it("rejects a statement with a number the source does not contain, and accepts decimal comma vs point", () => {
    const wrongNumber = lexicalSupport("The equilibrium price is 5 euros in the example.", [source])
    expect(wrongNumber.missingNumbers).toEqual(["5"])
    expect(passesLexicalSupport(wrongNumber)).toBe(false)
    expect(lexicalSupport("Der Preis beträgt 3,5 Euro", ["Der Preis beträgt 3.5 Euro im Beispiel"]).missingNumbers).toEqual([])
  })

  it("works for other languages and ignores diacritics and inflection", () => {
    const de = lexicalSupport("Die Elastizität der Nachfrage misst die Reaktion der Menge.", ["Elastizitaet ist nicht gemeint. Die Elastizität der Nachfrage misst, wie stark die Menge reagiert."])
    expect(de.overlap).toBeGreaterThan(0.5)
  })

  it("treats a statement with nothing to compare as unsupported", () => {
    expect(passesLexicalSupport(lexicalSupport("a b", [source]))).toBe(false)
  })
})

describe("normalizeTitleKey and effort", () => {
  it("ignores case, punctuation and spacing", () => {
    expect(normalizeTitleKey("  Price-Elasticity, of Demand! ")).toBe("price elasticity of demand")
  })

  it("estimates minutes from the word count: learn = 3x reading time, rounded to 5, at least 5", () => {
    expect(estimateEffort(0)).toEqual({ learn: 0, consolidate: 0, simulate: 0 })
    expect(estimateEffort(50)).toEqual({ learn: 5, consolidate: 5, simulate: 5 })
    // 2000 words: 10 min reading, 30 min learning, 12 -> 10, 7.5 -> 10
    expect(estimateEffort(2000)).toEqual({ learn: 30, consolidate: 10, simulate: 10 })
    expect(estimateEffort(wordCount("one two three"))).toEqual({ learn: 5, consolidate: 5, simulate: 5 })
    expect(THIN_TOPIC_WORDS).toBeGreaterThan(0)
  })
})

describe("finalizeTopicMap", () => {
  const chunk = (n: number, words = 200): PromptChunk => ({
    id: `id${n}`,
    text: Array.from({ length: words }, (_, i) => `word${i}`).join(" "),
    materialId: n <= 2 ? "m1" : "m2",
    materialName: n <= 2 ? "A" : "B",
    locator: null,
    headingPath: null,
  })
  const chunks = [1, 2, 3, 4].map((n) => chunk(n))
  const byTag = new Map(chunks.map((c, i) => [`C${i + 1}`, c]))
  const order = new Map(chunks.map((c, i) => [c.id, i]))
  const t = (over: Partial<RawTopic> & { key: string; title: string }): RawTopic => ({
    summary: "",
    parentKey: null,
    prerequisiteKeys: [],
    weight: 5,
    chunks: [],
    thin: false,
    ...over,
  })

  it("merges duplicate titles from different files and keeps reading order", () => {
    const out = finalizeTopicMap(
      [t({ key: "a", title: "Topic One", chunks: ["C3"] }), t({ key: "b", title: "topic  one!", chunks: ["C1", "C2"], prerequisiteKeys: [] })],
      byTag,
      order
    )
    expect(out.topics).toHaveLength(1)
    expect(out.topics[0]!.chunkIds).toEqual(["id1", "id2", "id3"])
    expect(out.topics[0]!.materialIds).toEqual(["m1", "m2"])
  })

  it("cuts parent and prerequisite cycles and drops unknown references", () => {
    const out = finalizeTopicMap(
      [
        t({ key: "a", title: "A", chunks: ["C1"], parentKey: "b", prerequisiteKeys: ["b", "zzz", "a"] }),
        t({ key: "b", title: "B", chunks: ["C2"], parentKey: "a", prerequisiteKeys: ["a"] }),
      ],
      byTag,
      order
    )
    const [a, b] = out.topics
    expect([a!.parentKey, b!.parentKey].filter(Boolean)).toHaveLength(1)
    expect(a!.prerequisiteKeys.includes("zzz")).toBe(false)
    expect(a!.prerequisiteKeys.includes("a")).toBe(false)
    // One of the two prerequisite edges is cut so the graph is acyclic.
    expect(a!.prerequisiteKeys.length + b!.prerequisiteKeys.length).toBe(1)
    expect(out.warnings.join(" ")).toMatch(/cycle/)
  })

  it("marks a topic as thin from few words, and a parent without chunks inherits its children's", () => {
    const small = new Map([["C1", chunk(1, 20)], ["C2", chunk(2, 400)]])
    const out = finalizeTopicMap(
      [
        t({ key: "p", title: "Parent" }),
        t({ key: "c1", title: "Tiny", chunks: ["C1"], parentKey: "p" }),
        t({ key: "c2", title: "Big", chunks: ["C2"], parentKey: "p" }),
      ],
      small,
      new Map([["id1", 0], ["id2", 1]])
    )
    const byTitle = Object.fromEntries(out.topics.map((x) => [x.title, x]))
    expect(byTitle.Tiny!.status).toBe("thin")
    expect(byTitle.Big!.status).toBe("ok")
    expect(byTitle.Parent!.chunkIds).toEqual(["id1", "id2"])
  })

  it("drops topics without any chunk of their own and reports chunks nobody relies on", () => {
    const out = finalizeTopicMap([t({ key: "a", title: "A", chunks: ["C1"] }), t({ key: "x", title: "Empty" })], byTag, order)
    expect(out.topics.map((x) => x.title)).toEqual(["A"])
    expect(out.uncoveredChunkIds).toEqual(["id2", "id3", "id4"])
  })
})
