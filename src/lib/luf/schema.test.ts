import { createRequire } from "node:module"
import { describe, expect, it } from "vitest"
import { GOLDEN_UNITS, elasticityUnit } from "./examples"
import { BLOCK_TYPES, LUF_VERSION } from "./limits"
import { blockSchemas, lufJsonSchema, unitSchema } from "./schema"
import { validateUnit } from "./validate"

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))
const ok = (u: unknown) => unitSchema.safeParse(u).success

describe("schema strictness (9.4)", () => {
  it("exports the version", () => {
    expect(LUF_VERSION).toBe("1.0")
  })

  it("has exactly the 28 block types in four families", () => {
    expect(Object.keys(blockSchemas).sort()).toEqual([...BLOCK_TYPES].sort())
    expect(BLOCK_TYPES).toHaveLength(28)
  })

  it("rejects an unknown block type", () => {
    const u = clone(elasticityUnit)
    u.steps[0]!.blocks[0] = { id: "x", type: "carousel" } as never
    expect(ok(u)).toBe(false)
    const r = validateUnit(u)
    expect(r.issues[0]).toMatchObject({ check: "schema", code: "unknown_block_type", path: "steps[0].blocks[0].type" })
  })

  it("rejects an unknown property on the unit, a step and every block of every example", () => {
    const u = clone(elasticityUnit) as Record<string, unknown>
    u.extra = 1
    expect(ok(u)).toBe(false)
    expect(validateUnit(u).issues).toEqual([expect.objectContaining({ code: "unknown_property", path: "extra" })])

    const s = clone(elasticityUnit)
    ;(s.steps[0] as Record<string, unknown>).style = "red"
    expect(ok(s)).toBe(false)

    for (const { name, unit } of GOLDEN_UNITS) {
      const c = clone(unit)
      for (const step of c.steps) {
        for (const b of step.blocks) {
          const polluted = { ...c, steps: c.steps.map((st) => (st === step ? { ...st, blocks: st.blocks.map((x) => (x === b ? { ...x, onclick: "alert(1)" } : x)) } : st)) }
          expect(ok(polluted), `${name}/${b.id}`).toBe(false)
        }
      }
    }
  })

  it("rejects HTML/URL-ish extras such as html, style and src on blocks", () => {
    const u = clone(elasticityUnit)
    ;(u.steps[0]!.blocks[0] as Record<string, unknown>).html = "<b>x</b>"
    expect(ok(u)).toBe(false)
  })

  it("rejects nested unknown types in reveal and stepper", () => {
    const u = clone(GOLDEN_UNITS.find((g) => g.name === "recursion")!.unit)
    const reveal = u.steps[1]!.blocks[2]!
    if (reveal.type !== "reveal") throw new Error()
    ;(reveal.blocks as unknown[]).push({ id: "q", type: "slider" })
    expect(ok(u)).toBe(false)
    const u2 = clone(GOLDEN_UNITS.find((g) => g.name === "recursion")!.unit)
    const stepper = u2.steps[1]!.blocks[0]!
    if (stepper.type !== "stepper") throw new Error()
    ;(stepper.steps as unknown[]).push({ input: { id: "z", type: "order", items: [], correct_order: [] } })
    expect(ok(u2)).toBe(false)
  })

  it("rejects wrong luf_version, bad ids, bad language and missing sources", () => {
    expect(ok({ ...clone(elasticityUnit), luf_version: "2.0" })).toBe(false)
    expect(ok({ ...clone(elasticityUnit), id: "" })).toBe(false)
    expect(ok({ ...clone(elasticityUnit), language: "English" })).toBe(false)
    expect(ok({ ...clone(elasticityUnit), sources: [] })).toBe(false)
    const u = clone(elasticityUnit)
    u.steps[0]!.blocks[0]!.id = "1bad id"
    expect(ok(u)).toBe(false)
  })

  it("rejects ids that collide with object prototype members", () => {
    for (const bad of ["constructor", "__proto__", "toString"]) {
      const u = clone(elasticityUnit)
      u.steps[0]!.blocks[0]!.id = bad
      expect(ok(u), bad).toBe(false)
    }
  })

  it("accepts optional fields being absent", () => {
    const u = clone(elasticityUnit) as Record<string, unknown>
    delete u.variables
    delete u.topic_id
    expect(ok({ ...u, steps: [clone(elasticityUnit.steps[1]), clone(elasticityUnit.steps[1])] })).toBe(true)
  })
})

describe("format limits (5.2)", () => {
  const withStep = (mutate: (u: ReturnType<typeof clone<typeof elasticityUnit>>) => void) => {
    const u = clone(elasticityUnit)
    mutate(u)
    return u
  }
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ")

  it("requires 2 to 6 steps", () => {
    expect(ok(withStep((u) => { u.steps = [u.steps[0]!] }))).toBe(false)
    expect(ok(withStep((u) => { u.steps = [] }))).toBe(false)
    const six = withStep((u) => { u.steps = Array.from({ length: 6 }, (_, i) => ({ ...clone(u.steps[1]!), id: `s${i}` })) })
    expect(ok(six)).toBe(true)
    const seven = withStep((u) => { u.steps = Array.from({ length: 7 }, (_, i) => ({ ...clone(u.steps[1]!), id: `s${i}` })) })
    expect(ok(seven)).toBe(false)
  })

  it("allows at most 5 blocks per step and at least 1", () => {
    const five = withStep((u) => { u.steps[0]!.blocks = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, type: "text" as const, md: "hi" })) })
    expect(ok(five)).toBe(true)
    const six = withStep((u) => { u.steps[0]!.blocks = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, type: "text" as const, md: "hi" })) })
    expect(ok(six)).toBe(false)
    expect(ok(withStep((u) => { u.steps[0]!.blocks = [] }))).toBe(false)
  })

  it("limits text to 60 words", () => {
    const text = (md: string) => withStep((u) => { u.steps[0]!.blocks[0] = { id: "b1", type: "text", md } })
    expect(ok(text(words(60)))).toBe(true)
    expect(ok(text(words(61)))).toBe(false)
    const r = validateUnit(text(words(61)))
    expect(r.issues[0]).toMatchObject({ check: "schema", path: "steps[0].blocks[0].md" })
    const callout = withStep((u) => { u.steps[0]!.blocks[0] = { id: "b1", type: "callout", tone: "info", md: words(61) } })
    expect(ok(callout)).toBe(false)
  })

  it("limits tables to 5 rows by 6 columns and requires rectangular rows", () => {
    const table = (cols: number, rows: number, cellsPerRow = cols) =>
      withStep((u) => {
        u.steps[0]!.blocks[0] = {
          id: "b1", type: "table",
          columns: Array.from({ length: cols }, (_, i) => `c${i}`),
          rows: Array.from({ length: rows }, () => Array.from({ length: cellsPerRow }, () => "x")),
        }
      })
    expect(ok(table(6, 5))).toBe(true)
    expect(ok(table(7, 5))).toBe(false)
    expect(ok(table(6, 6))).toBe(false)
    expect(ok(table(3, 2, 2))).toBe(false)
  })

  it("enforces limits on estimated_minutes, options, rubric size and expression length", () => {
    expect(ok({ ...clone(elasticityUnit), estimated_minutes: 2 })).toBe(false)
    expect(ok({ ...clone(elasticityUnit), estimated_minutes: 9 })).toBe(false)
    const u = clone(elasticityUnit)
    const c = u.steps[1]!.blocks[0]!
    if (c.type !== "choice") throw new Error()
    c.options = Array.from({ length: 7 }, (_, i) => ({ id: `o${i}`, text: "x" }))
    expect(ok(u)).toBe(false)
    const long = clone(elasticityUnit)
    long.variables![1]!.expr = "1" + " + 1".repeat(200)
    expect(ok(long)).toBe(false)
  })

  it("enforces one-of rules: variable initial/expr, numeric answer/answer_expr, highlight text/code, stepper steps", () => {
    const both = clone(elasticityUnit)
    both.variables![1] = { name: "qty", type: "number", initial: 1, expr: "2" }
    expect(ok(both)).toBe(false)
    const neither = clone(elasticityUnit)
    neither.variables![1] = { name: "qty", type: "number" }
    expect(ok(neither)).toBe(false)
    const wrongType = clone(elasticityUnit)
    wrongType.variables![0] = { name: "price", type: "number", initial: "three" }
    expect(ok(wrongType)).toBe(false)

    const num = (extra: object) => {
      const u = clone(elasticityUnit)
      u.steps[1]!.blocks[0] = { id: "b5", type: "numeric", prompt: "p", ...extra } as never
      return u
    }
    expect(ok(num({ answer: 1 }))).toBe(true)
    expect(ok(num({ answer_expr: "price" }))).toBe(true)
    expect(ok(num({}))).toBe(false)
    expect(ok(num({ answer: 1, answer_expr: "1" }))).toBe(false)

    const hl = (extra: object) => {
      const u = clone(elasticityUnit)
      u.steps[1]!.blocks[0] = { id: "b5", type: "highlight", targets: [{ start: 0, end: 2 }], ...extra } as never
      return u
    }
    expect(ok(hl({ text: "abcdef" }))).toBe(true)
    expect(ok(hl({ code: "x = 1" }))).toBe(true)
    expect(ok(hl({}))).toBe(false)
    expect(ok(hl({ text: "a", code: "b" }))).toBe(false)
    expect(ok(hl({ text: "abcdef", targets: [{ start: 3, end: 3 }] }))).toBe(false)

    const st = (steps: unknown[]) => {
      const u = clone(elasticityUnit)
      u.steps[1]!.blocks[0] = { id: "b5", type: "stepper", steps } as never
      return u
    }
    const input = { id: "i", type: "numeric", answer: 1 }
    expect(ok(st([{ shown: "a" }, { input }]))).toBe(true)
    expect(ok(st([{ shown: "a" }, { shown: "b", input }]))).toBe(false)
    expect(ok(st([{ shown: "a" }, {}]))).toBe(false)
    expect(ok(st([{ shown: "a" }, { input: { id: "i", type: "order", items: [], correct_order: [] } }]))).toBe(false)
  })

  it("rejects a format without {value} or with other braces", () => {
    for (const f of ["€", "{val}", "{value}{x}", "{{value}}"]) {
      const u = clone(elasticityUnit)
      const b = u.steps[0]!.blocks[1]!
      if (b.type !== "slider") throw new Error()
      b.format = f.length < 3 ? f + "xx" : f
      expect(ok(u), f).toBe(false)
    }
  })
})

describe("lufJsonSchema()", () => {
  const schema = lufJsonSchema()

  it("is a draft-07 object schema that forbids extra properties", () => {
    expect(schema.$schema).toContain("draft-07")
    expect(schema.type).toBe("object")
    expect(schema.additionalProperties).toBe(false)
    expect(schema.required).toEqual(expect.arrayContaining(["luf_version", "id", "steps", "sources", "pattern"]))
    expect(typeof schema.$id).toBe("string")
  })

  it("is serialisable and returns an independent copy", () => {
    const again = lufJsonSchema()
    expect(JSON.parse(JSON.stringify(schema))).toEqual(again)
    ;(again as Record<string, unknown>).title = "changed"
    expect(lufJsonSchema().title).not.toBe("changed")
  })

  it("enumerates all 28 block types and nothing else", () => {
    const text = JSON.stringify(schema)
    const consts = new Set([...text.matchAll(/"type":\{"type":"string","const":"([a-z_]+)"\}/g)].map((m) => m[1] as string))
    for (const t of BLOCK_TYPES) expect(consts.has(t), t).toBe(true)
    expect([...consts].filter((c) => !(BLOCK_TYPES as readonly string[]).includes(c))).toEqual([])
  })

  it("round-trips every fixture and rejects broken documents (ajv, when installed)", () => {
    let Ajv: (new (o: object) => { compile: (s: object) => ((d: unknown) => boolean) & { errors?: unknown } }) | undefined
    try {
      Ajv = createRequire(import.meta.url)("ajv")
    } catch {
      Ajv = undefined
    }
    if (!Ajv) return
    const validate = new Ajv({ allErrors: true }).compile(schema)
    for (const { name, unit } of GOLDEN_UNITS) {
      expect(validate(clone(unit)), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true)
    }
    const unknownType = clone(elasticityUnit)
    unknownType.steps[0]!.blocks[0] = { id: "x", type: "carousel" } as never
    expect(validate(unknownType)).toBe(false)
    expect(validate({ ...clone(elasticityUnit), extra: 1 })).toBe(false)
    const steps7 = { ...clone(elasticityUnit), steps: Array.from({ length: 7 }, (_, i) => ({ ...clone(elasticityUnit.steps[1]), id: `s${i}` })) }
    expect(validate(steps7)).toBe(false)
    const blockProp = clone(elasticityUnit)
    ;(blockProp.steps[0]!.blocks[0] as Record<string, unknown>).html = "x"
    expect(validate(blockProp)).toBe(false)
  })
})
