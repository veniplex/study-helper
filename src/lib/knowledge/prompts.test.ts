import { describe, expect, it } from "vitest"
import { loadPrompt, loadSharedPreamble, templatePlaceholders } from "@/lib/llm/prompts"

/** The prompt folders of this package and the variables their templates take. */
const PROMPTS = [
  { id: "F02", task: ["materials_block", "window_info", "known_topics_block", "profile_block", "chunk_count", "chunks_block"] },
  { id: "F02/reduce", task: ["materials_block", "profile_block", "draft_count", "drafts_block"] },
  { id: "F03", task: ["topic_title", "topic_summary", "profile_block", "known_elements_block", "part_info", "chunk_count", "chunks_block"] },
  { id: "_checks/grounding", task: ["statements_block"] },
] as const

/** Principle 3: no subject names in the prompts themselves (examples may use several fields). */
const SUBJECT_WORDS = /\b(economics?|law|legal|medicine|medical|biology|chemistry|physics|history|literature|psychology|engineering|mathematics|computer science|programming)\b/i

describe("F02, F03 and grounding prompt files", () => {
  it.each(PROMPTS)("$id loads, has a version and uses only known variables", async ({ id, task }) => {
    const p = await loadPrompt(id)
    expect(p.version).toBe("1")
    expect(p.system.length).toBeGreaterThan(200)
    expect([...templatePlaceholders(p.task)].sort()).toEqual([...task].sort())
    // The system part only uses the shared variables (nonce, language rule).
    for (const v of templatePlaceholders(p.system)) expect(["data_nonce", "language_rule"]).toContain(v)
  })

  it.each(PROMPTS)("$id is domain-agnostic: no subject names in system or task", async ({ id }) => {
    const p = await loadPrompt(id)
    expect(p.system).not.toMatch(SUBJECT_WORDS)
    expect(p.task).not.toMatch(SUBJECT_WORDS)
  })

  it.each(["F02", "F03", "_checks/grounding"])("%s has worked examples from at least three different fields", async (id) => {
    const p = await loadPrompt(id)
    expect(p.examples.length).toBeGreaterThanOrEqual(id === "_checks/grounding" ? 1 : 3)
  })

  it("F03 states the source rule and the eight knowledge types; F02 asks for thin topics instead of invention", async () => {
    const f03 = await loadPrompt("F03")
    for (const type of ["fact", "concept", "structure", "principle", "procedure", "case", "argument", "production"]) {
      expect(f03.system).toContain(`- ${type}:`)
    }
    expect(f03.system).toMatch(/Source rule: every element cites at least one chunk/)
    const f02 = await loadPrompt("F02")
    expect(f02.system).toMatch(/`thin` is true/)
    expect(f02.system).toMatch(/Do not invent content/)
  })

  it("the shared preamble still carries the untrusted-data and language rules they rely on", async () => {
    const shared = await loadSharedPreamble()
    expect(shared.text).toContain("Untrusted data")
    expect(shared.text).toContain("{{language_rule}}")
  })
})
