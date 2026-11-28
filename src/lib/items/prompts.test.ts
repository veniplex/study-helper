import { describe, expect, it } from "vitest"
import { composePrompt, loadPrompt, templatePlaceholders } from "@/lib/llm/prompts"
import { createDataWrapper } from "@/lib/llm/untrusted"
import { CARD_TYPES } from "./types"

/** The prompt folders of this package and the variables their task templates take. */
const PROMPTS = [
  { id: "F06", task: ["topic_title", "profile_block", "elements_block", "chunk_count", "chunks_block"] },
  { id: "F07", task: ["topic_title", "profile_block", "slot_count", "slots_block", "forms_block", "elements_block", "siblings_block", "chunk_count", "chunks_block"] },
  { id: "F10", task: ["item_block", "element_block", "related_block"] },
  { id: "F11", task: ["requested_kind", "item_block", "element_block"] },
  { id: "F12", task: ["instruction", "target_language", "item_kind", "item_block", "forms_block", "element_block", "chunk_count", "chunks_block"] },
  { id: "_checks/blind-solve", task: ["shapes_block", "questions_block"] },
] as const

/** Principle 3: no subject names in the prompt text itself (examples may use several fields). */
const SUBJECT_WORDS = /\b(economics?|law|legal|medicine|medical|biology|chemistry|physics|history|literature|psychology|engineering|mathematics|computer science|programming)\b/i

describe("item prompt files", () => {
  it.each(PROMPTS)("$id loads, has version 1, and uses only known variables", async ({ id, task }) => {
    const p = await loadPrompt(id)
    expect(p.version).toBe("1")
    expect(p.system.length).toBeGreaterThan(300)
    expect([...templatePlaceholders(p.task)].sort()).toEqual([...task].sort())
    for (const v of templatePlaceholders(p.system)) expect(["data_nonce", "language_rule"]).toContain(v)
  })

  it.each(PROMPTS)("$id is domain-agnostic: no subject names in system or task", async ({ id }) => {
    const p = await loadPrompt(id)
    expect(p.system).not.toMatch(SUBJECT_WORDS)
    expect(p.task).not.toMatch(SUBJECT_WORDS)
  })

  it.each(PROMPTS)("$id has worked examples from at least three fields (one mixed example for the check)", async ({ id }) => {
    const p = await loadPrompt(id)
    expect(p.examples.length).toBeGreaterThanOrEqual(id === "_checks/blind-solve" ? 1 : 3)
    if (id !== "_checks/blind-solve") expect(new Set(p.examples.map((e) => e.name.replace(/^\d+-/, ""))).size).toBe(p.examples.length)
  })

  it("every example ends in a JSON answer that parses", async () => {
    for (const { id } of PROMPTS) {
      for (const ex of (await loadPrompt(id)).examples) {
        const json = ex.content.trim().split("\n").filter((l) => l.startsWith("{")).join("")
        expect(() => JSON.parse(json), `${id}/${ex.name}`).not.toThrow()
      }
    }
  })

  it("F06 states the atomicity rules of the concept, F07 the three levels and the distractor rule", async () => {
    const f06 = await loadPrompt("F06")
    expect(f06.system).toMatch(/one fact or one idea per card/)
    expect(f06.system).toMatch(/never a yes-or-no question/)
    expect(f06.system).toMatch(/more than five things/)
    for (const t of CARD_TYPES) expect(f06.system).toContain(`\`${t}\``)
    const f07 = await loadPrompt("F07")
    for (const level of ["recall", "understand", "apply"]) expect(f07.system).toContain(`- ${level}:`)
    expect(f07.system).toMatch(/real misconceptions or from neighbouring concepts/)
    expect(f07.system).toMatch(/rubric of two to five criteria/)
  })

  it("composePrompt keeps untrusted data out of the system part and carries the language rule and nonce", async () => {
    const w = createDataWrapper(["secret"], "fixednonce")
    const composed = await composePrompt("F06", {
      nonce: w.nonce,
      language: "de",
      vars: { topic_title: "T", profile_block: "(none)", elements_block: w.wrap("other", "E1 secret"), chunk_count: 1, chunks_block: w.wrap("chunk", "secret text", { id: "C1" }) },
    })
    expect(composed.system).toContain('"de"')
    expect(composed.system).toContain("fixednonce")
    expect(composed.system).not.toContain("secret")
    expect(composed.task).toContain("<<<DATA nonce=fixednonce kind=\"chunk\" id=\"C1\">>>")
  })
})
