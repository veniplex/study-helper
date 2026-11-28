import { describe, expect, it } from "vitest"
import { z } from "zod"
import { extractJson, toJsonSchema, validateAgainst } from "./schema"

describe("extractJson", () => {
  it("parses plain, fenced and prose-wrapped JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 })
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJson('Sure! Here it is: {"a":[1,2]} Hope that helps.')).toEqual({ a: [1, 2] })
    expect(extractJson("[1,2]")).toEqual([1, 2])
  })
  it("returns undefined for non-JSON", () => {
    expect(extractJson("no json here")).toBeUndefined()
    expect(extractJson('{"a":')).toBeUndefined()
  })
})

describe("validateAgainst", () => {
  it("validates zod schemas and reports paths", () => {
    const s = z.object({ a: z.object({ n: z.number() }) })
    expect(validateAgainst(s, { a: { n: 1 } })).toEqual({ ok: true, value: { a: { n: 1 } } })
    const bad = validateAgainst(s, { a: { n: "x" } })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.issues[0]).toMatch(/^a\.n:/)
  })

  it("validates plain JSON Schema objects", () => {
    const schema = {
      type: "object",
      required: ["t", "items"],
      additionalProperties: false,
      properties: {
        t: { type: "string", minLength: 1 },
        items: { type: "array", maxItems: 2, items: { enum: ["x", "y"] } },
        k: { type: ["number", "null"] },
      },
    }
    expect(validateAgainst(schema, { t: "a", items: ["x"], k: null }).ok).toBe(true)
    const bad = validateAgainst(schema, { t: "", items: ["z", "x", "y"], extra: 1 })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.issues.length).toBeGreaterThanOrEqual(4)
  })

  it("converts zod to JSON Schema without $schema", () => {
    const js = toJsonSchema(z.object({ a: z.string() }))
    expect(js.type).toBe("object")
    expect(js.$schema).toBeUndefined()
  })
})
