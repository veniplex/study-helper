import { describe, expect, it } from "vitest"
import { formatNumber, formatValue } from "./format"
import { orderVariables, resolveVariables } from "./variables"
import type { LufVariable } from "./types"

const v = (name: string, o: { initial?: number | string | boolean; expr?: string; type?: LufVariable["type"] }): LufVariable =>
  ({ name, type: o.type ?? "number", ...(o.initial !== undefined ? { initial: o.initial } : {}), ...(o.expr !== undefined ? { expr: o.expr } : {}) }) as LufVariable

describe("resolveVariables", () => {
  const vars = [v("revenue", { expr: "price * qty" }), v("qty", { expr: "110 - 10 * price" }), v("price", { initial: 3 })]

  it("computes expression variables in dependency order regardless of declaration order", () => {
    const r = resolveVariables(vars)
    expect(r.errors).toEqual({})
    expect(r.values).toEqual({ price: 3, qty: 80, revenue: 240 })
  })

  it("lets inputs override initial values", () => {
    expect(resolveVariables(vars, { price: 5 }).values).toMatchObject({ qty: 60, revenue: 300 })
  })

  it("returns the order with dependencies first", () => {
    const { order, issues } = orderVariables(vars)
    expect(issues).toEqual([])
    expect(order.indexOf("price")).toBeLessThan(order.indexOf("qty"))
    expect(order.indexOf("qty")).toBeLessThan(order.indexOf("revenue"))
  })

  it("detects cycles", () => {
    const cyc = [v("a", { expr: "b + 1" }), v("b", { expr: "c + 1" }), v("c", { expr: "a + 1" }), v("d", { initial: 1 })]
    const { order, issues } = orderVariables(cyc)
    expect(issues.some((i) => i.code === "variable_cycle")).toBe(true)
    expect(order).toEqual(["d"])
    const r = resolveVariables(cyc)
    expect(Object.keys(r.errors).sort()).toEqual(["a", "b", "c"])
    expect(r.values).toEqual({ d: 1 })
  })

  it("detects a variable that depends on itself", () => {
    expect(orderVariables([v("a", { expr: "a + 1" })]).issues[0]?.code).toBe("variable_cycle")
  })

  it("detects references to missing variables", () => {
    const { issues } = orderVariables([v("a", { expr: "zzz * 2" }), v("b", { initial: 1 })])
    expect(issues).toEqual([expect.objectContaining({ code: "missing_variable", variable: "a", detail: "zzz" })])
    const r = resolveVariables([v("a", { expr: "zzz * 2" })])
    expect(r.errors.a).toBeDefined()
  })

  it("detects duplicates and parse errors", () => {
    expect(orderVariables([v("a", { initial: 1 }), v("a", { initial: 2 })]).issues[0]?.code).toBe("duplicate_variable")
    expect(orderVariables([v("a", { expr: "1 +" })]).issues[0]?.code).toBe("parse_error")
  })

  it("collects evaluation errors per variable and fails dependents", () => {
    const r = resolveVariables([v("x", { initial: 0 }), v("inv", { expr: "1 / x" }), v("twice", { expr: "inv * 2" }), v("ok", { expr: "x + 1" })])
    expect(r.errors.inv?.message).toMatch(/division by zero/i)
    expect(r.errors.twice?.message).toMatch(/depends on "inv"/)
    expect(r.values).toEqual({ x: 0, ok: 1 })
  })

  it("supports strings and booleans and is safe with prototype-like names", () => {
    const r = resolveVariables([
      v("label", { initial: "hi", type: "string" }),
      v("flag", { expr: "label == \"hi\"", type: "boolean" }),
      v("constructor", { initial: 4 }),
      v("c2", { expr: "constructor * 2" }),
    ])
    expect(r.values.flag).toBe(true)
    expect(r.values.c2).toBe(8)
  })

  it("handles no variables", () => {
    expect(resolveVariables(undefined)).toEqual({ values: {}, errors: {} })
  })
})

describe("format", () => {
  it("replaces {value}", () => {
    expect(formatValue("€{value}", 3)).toBe("€3")
    expect(formatValue("{value} kPa", 48)).toBe("48 kPa")
    expect(formatValue("{value}%", 12.5)).toBe("12.5%")
    expect(formatValue("{value} / {value}", 2)).toBe("2 / 2")
    expect(formatValue(undefined, 7)).toBe("7")
    expect(formatValue("[{value}]", "text")).toBe("[text]")
    expect(formatValue("{value}", true)).toBe("true")
  })
  it("removes float noise", () => {
    expect(formatNumber(0.1 + 0.2)).toBe("0.3")
    expect(formatNumber(1 / 3)).toBe("0.33")
    expect(formatNumber(-0.001)).toBe("0")
    expect(formatNumber(2.675, { maxFractionDigits: 1 })).toBe("2.7")
    expect(formatNumber(1234.5, { locale: "de" })).toBe("1.234,5")
    expect(formatNumber(1.5, { locale: "not a locale!" })).toBe("1.5")
  })
})
