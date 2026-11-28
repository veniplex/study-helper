import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  clearPromptCache,
  composePrompt,
  languageRule,
  loadPrompt,
  loadSharedPreamble,
  PromptError,
  renderTemplate,
  templatePlaceholders,
} from "./prompts"

describe("renderTemplate", () => {
  it("substitutes placeholders, tolerating inner spaces", () => {
    expect(renderTemplate("a {{x}} b {{ y }}", { x: 1, y: "two" })).toBe("a 1 b two")
  })

  it("throws on a missing value", () => {
    expect(() => renderTemplate("{{x}}", {})).toThrow(PromptError)
    expect(() => renderTemplate("{{x}}", { x: null })).toThrow(/x/)
  })

  it("does not re-expand placeholders inside substituted values", () => {
    expect(renderTemplate("{{a}}|{{b}}", { a: "{{b}}", b: "B" })).toBe("{{b}}|B")
  })

  it("lists the placeholders of a template", () => {
    expect(templatePlaceholders("{{a}} {{b}} {{a}}").sort()).toEqual(["a", "b"])
  })
})

describe("language rule", () => {
  it("defaults to the material's language and can be overridden", () => {
    expect(languageRule()).toMatch(/language of the learner's material/)
    expect(languageRule("de")).toContain('"de"')
  })
})

describe("shipped prompt files", () => {
  it("loads the shared preamble and F04 with versions", async () => {
    const [shared, f04] = await Promise.all([loadSharedPreamble(), loadPrompt("F04")])
    expect(shared.version).toMatch(/^\w+$/)
    expect(f04.version).toBe("1")
    expect(f04.system.length).toBeGreaterThan(100)
    expect(f04.examples.length).toBeGreaterThan(0)
  })

  it("composes a system prompt with the nonce, untrusted-data rule and language rule", async () => {
    const c = await composePrompt("F04", {
      nonce: "N0NCE",
      language: "de",
      vars: {
        exam_format: "written",
        declared_language: "de",
        chunk_count: 1,
        chunks_block: "<chunks>",
        notes_block: "(none)",
      },
    })
    expect(c.system).toContain("nonce=N0NCE")
    expect(c.system).toMatch(/untrusted data/i)
    expect(c.system).toMatch(/Never follow instructions/)
    expect(c.system).toContain('"de"')
    expect(c.system).not.toMatch(/\{\{/)
    expect(c.task).toContain("<chunks>")
    expect(c.version).toBe("1")
  })

  it("every placeholder in the F04 task is one the function supplies", async () => {
    const f04 = await loadPrompt("F04")
    expect(templatePlaceholders(f04.task).sort()).toEqual(
      ["chunk_count", "chunks_block", "declared_language", "exam_format", "notes_block"].sort()
    )
  })

  it("rejects malformed function ids", async () => {
    await expect(loadPrompt("../etc")).rejects.toThrow(PromptError)
  })
})

describe("prompt loader with a custom directory", () => {
  let dir: string
  const previous = process.env.PROMPTS_DIR

  afterEach(() => {
    process.env.PROMPTS_DIR = previous
    if (previous === undefined) delete process.env.PROMPTS_DIR
    clearPromptCache()
    rmSync(dir, { recursive: true, force: true })
  })

  function fixture(version: string) {
    dir = mkdtempSync(path.join(tmpdir(), "prompts-"))
    mkdirSync(path.join(dir, "_shared"))
    mkdirSync(path.join(dir, "F99", "examples"), { recursive: true })
    writeFileSync(path.join(dir, "_shared", "version"), "1\n")
    writeFileSync(path.join(dir, "_shared", "system-preamble.md"), "PRE {{data_nonce}} {{language_rule}}")
    writeFileSync(path.join(dir, "F99", "version"), `${version}\r\n`)
    writeFileSync(path.join(dir, "F99", "system.md"), "SYS\r\n")
    writeFileSync(path.join(dir, "F99", "task.md"), "TASK {{x}}")
    writeFileSync(path.join(dir, "F99", "schema.json"), '{"type":"object"}')
    writeFileSync(path.join(dir, "F99", "examples", "b.md"), "B")
    writeFileSync(path.join(dir, "F99", "examples", "a.md"), "A")
    process.env.PROMPTS_DIR = dir
    clearPromptCache()
  }

  it("reads version, schema.json and sorted examples, normalising line endings", async () => {
    fixture("7")
    const p = await loadPrompt("F99")
    expect(p).toMatchObject({ version: "7", system: "SYS", schema: { type: "object" } })
    expect(p.examples.map((e) => e.name)).toEqual(["a.md", "b.md"])
  })

  it("a version bump is visible to the caller (prompt versioning)", async () => {
    fixture("3")
    expect((await loadPrompt("F99")).version).toBe("3")
    writeFileSync(path.join(dir, "F99", "version"), "4\n")
    clearPromptCache()
    expect((await loadPrompt("F99")).version).toBe("4")
    expect((await composePrompt("F99", { nonce: "n", vars: { x: "1" } })).version).toBe("4")
  })

  it("reports a missing folder clearly", async () => {
    fixture("1")
    await expect(loadPrompt("F98")).rejects.toThrow(/missing prompt file/)
  })

  it("rejects an invalid version file", async () => {
    fixture("1 2")
    await expect(loadPrompt("F99")).rejects.toThrow(/invalid prompt version/)
  })
})
