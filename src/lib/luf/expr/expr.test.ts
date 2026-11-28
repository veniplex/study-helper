import { describe, expect, it } from "vitest"
import {
  ArityError,
  DivisionByZeroError,
  ExprParseError,
  ExprTypeError,
  NonFiniteError,
  UnknownFunctionError,
  UnknownIdentifierError,
  collectBlockRefs,
  collectFunctions,
  collectIdentifiers,
  evaluateExpression,
  parseExpression,
  staticCheck,
  tokenize,
  type EvalContext,
  type Value,
} from "./index"

const ev = (src: string, vars: Record<string, Value> = {}, ctx: Partial<EvalContext> = {}) => evaluateExpression(src, { vars, ...ctx })

describe("tokenizer and parser", () => {
  it("tokenizes numbers, strings, identifiers and operators", () => {
    const t = tokenize('a_1 >= 2.5e1 and "x y"')
    expect(t.map((x) => x.type)).toEqual(["id", "op", "num", "id", "str", "eof"])
  })

  it("rejects assignment, property access, indexing and C-style operators", () => {
    for (const bad of ["x = 1", "a.b", "a[0]", "a && b", "!a", "a | b", "1.2.3", "12abc", "#", "'open"]) {
      expect(() => parseExpression(bad), bad).toThrow(ExprParseError)
    }
  })

  it("rejects malformed expressions", () => {
    for (const bad of ["", "1 +", "(1", "1)", "min(1,", "1 2", "not", "1 < 2 < 3", "and"]) {
      expect(() => parseExpression(bad), bad).toThrow(ExprParseError)
    }
  })

  it("guards against pathological input", () => {
    expect(() => parseExpression("1+".repeat(300) + "1")).toThrowError(/longer than/)
    expect(() => parseExpression("(".repeat(60) + "1" + ")".repeat(60))).toThrowError(/nested deeper/)
    expect(() => parseExpression("-".repeat(80) + "1")).toThrowError(/nested deeper/)
    try {
      parseExpression("(".repeat(60) + "1" + ")".repeat(60))
    } catch (e) {
      expect((e as ExprParseError).code).toBe("expression_too_deep")
    }
  })
})

describe("evaluation: operators", () => {
  it("has the usual precedence", () => {
    expect(ev("1 + 2 * 3")).toBe(7)
    expect(ev("(1 + 2) * 3")).toBe(9)
    expect(ev("10 - 4 - 3")).toBe(3)
    expect(ev("100 / 10 / 5")).toBe(2)
    expect(ev("7 % 4 + 1")).toBe(4)
    expect(ev("2 * 3 % 4")).toBe(2)
  })

  it("makes ^ right associative and tighter than unary minus", () => {
    expect(ev("2 ^ 3 ^ 2")).toBe(512)
    expect(ev("-2 ^ 2")).toBe(-4)
    expect(ev("2 ^ -1")).toBe(0.5)
    expect(ev("(-2) ^ 2")).toBe(4)
    expect(ev("2 * 3 ^ 2")).toBe(18)
  })

  it("supports unary minus and plus", () => {
    expect(ev("-3 + 5")).toBe(2)
    expect(ev("--3")).toBe(3)
    expect(ev("+4")).toBe(4)
    expect(ev("3 - -2")).toBe(5)
  })

  it("compares numbers and strings", () => {
    expect(ev("1 < 2")).toBe(true)
    expect(ev("2 <= 2")).toBe(true)
    expect(ev("3 > 4")).toBe(false)
    expect(ev("3 >= 3")).toBe(true)
    expect(ev("1 + 1 == 2")).toBe(true)
    expect(ev("1 != 2")).toBe(true)
    expect(ev('"a" == "a"')).toBe(true)
    expect(ev('"a" < "b"')).toBe(true)
    expect(ev('"a" == 1')).toBe(false)
    expect(ev("0.1 + 0.2 == 0.3")).toBe(true)
  })

  it("combines booleans with and, or, not (not binds looser than comparison)", () => {
    expect(ev("true and false")).toBe(false)
    expect(ev("true or false")).toBe(true)
    expect(ev("not false")).toBe(true)
    expect(ev("not 1 == 2")).toBe(true)
    expect(ev("true or false and false")).toBe(true)
    expect(ev("1 < 2 and 3 < 4")).toBe(true)
  })

  it("short-circuits and/or", () => {
    expect(ev("false and (1 / 0 > 1)")).toBe(false)
    expect(ev("true or (1 / 0 > 1)")).toBe(true)
  })

  it("concatenates strings with +", () => {
    expect(ev('"a" + "b"')).toBe("ab")
    expect(() => ev('"a" + 1')).toThrow(ExprTypeError)
  })

  it("reads variables, strings with escapes and booleans", () => {
    expect(ev("price * qty", { price: 3, qty: 80 })).toBe(240)
    expect(ev('"he said \\"hi\\""')).toBe('he said "hi"')
    expect(ev("true")).toBe(true)
  })
})

describe("evaluation: functions", () => {
  it("evaluates every function", () => {
    expect(ev("min(3, 1, 2)")).toBe(1)
    expect(ev("max(3, 1, 2)")).toBe(3)
    expect(ev("abs(-4)")).toBe(4)
    expect(ev("round(2.5)")).toBe(3)
    expect(ev("round(-2.5)")).toBe(-3)
    expect(ev("round(3.14159, 2)")).toBe(3.14)
    expect(ev("floor(-1.5)")).toBe(-2)
    expect(ev("ceil(1.2)")).toBe(2)
    expect(ev("sqrt(16)")).toBe(4)
    expect(ev("exp(0)")).toBe(1)
    expect(ev("ln(exp(2))")).toBeCloseTo(2)
    expect(ev("log10(1000)")).toBeCloseTo(3)
    expect(ev("sin(0)")).toBe(0)
    expect(ev("cos(0)")).toBe(1)
    expect(ev("tan(0)")).toBe(0)
    expect(ev("if(1 > 0, 10, 20)")).toBe(10)
    expect(ev('if(false, "a", "b")')).toBe("b")
    expect(ev("clamp(15, 0, 10)")).toBe(10)
    expect(ev("clamp(-5, 0, 10)")).toBe(0)
    expect(ev("clamp(5, 0, 10)")).toBe(5)
  })

  it("evaluates only the taken branch of if", () => {
    expect(ev("if(x == 0, 0, 1 / x)", { x: 0 })).toBe(0)
    expect(ev("if(x == 0, 0, 1 / x)", { x: 4 })).toBe(0.25)
  })

  it("reads block state through the context", () => {
    const blocks = {
      answer: (id: string): Value => (id === "b2" ? "a" : 7),
      correct: (id: string) => id === "b5",
      attempts: () => 2,
    }
    expect(ev('answer("b2") == "a"', {}, { blocks })).toBe(true)
    expect(ev('answer("n") + 1', {}, { blocks })).toBe(8)
    expect(ev('correct("b5") and not correct("b6")', {}, { blocks })).toBe(true)
    expect(ev('attempts("b5") >= 1', {}, { blocks })).toBe(true)
  })

  it("fails block state functions without a context or with a non-literal id", () => {
    expect(() => ev('answer("b")')).toThrowError(/no block state/)
    const blocks = { answer: () => 1 as Value, correct: () => false, attempts: () => 0 }
    expect(() => ev("answer(x)", { x: 1 }, { blocks })).toThrowError(/string literal/)
  })
})

describe("evaluation: errors", () => {
  it("reports unknown identifiers and functions", () => {
    expect(() => ev("nope + 1")).toThrow(UnknownIdentifierError)
    expect(() => ev("foo(1)")).toThrow(UnknownFunctionError)
    expect(() => ev("eval(1)")).toThrow(UnknownFunctionError)
  })

  it("reports wrong arity", () => {
    expect(() => ev("sqrt()")).toThrow(ArityError)
    expect(() => ev("sqrt(1, 2)")).toThrow(ArityError)
    expect(() => ev("if(true, 1)")).toThrow(ArityError)
    expect(() => ev("clamp(1, 2)")).toThrow(ArityError)
    expect(() => ev("min()")).toThrow(ArityError)
  })

  it("reports division by zero", () => {
    expect(() => ev("1 / 0")).toThrow(DivisionByZeroError)
    expect(() => ev("5 % 0")).toThrow(DivisionByZeroError)
    expect(() => ev("1 / (x - 3)", { x: 3 })).toThrow(DivisionByZeroError)
    expect(() => ev("0 ^ -1")).toThrow(DivisionByZeroError)
  })

  it("reports non-finite results", () => {
    expect(() => ev("sqrt(-1)")).toThrow(NonFiniteError)
    expect(() => ev("ln(0)")).toThrow(NonFiniteError)
    expect(() => ev("ln(-1)")).toThrow(NonFiniteError)
    expect(() => ev("10 ^ 400")).toThrow(NonFiniteError)
    expect(() => ev("(-8) ^ 0.5")).toThrow(NonFiniteError)
  })

  it("reports type errors", () => {
    expect(() => ev('1 < "a"')).toThrow(ExprTypeError)
    expect(() => ev("1 and true")).toThrow(ExprTypeError)
    expect(() => ev("not 1")).toThrow(ExprTypeError)
    expect(() => ev('-"a"')).toThrow(ExprTypeError)
    expect(() => ev("if(1, 2, 3)")).toThrow(ExprTypeError)
    expect(() => ev("clamp(1, 5, 0)")).toThrowError(/low <= high/)
  })

  it("treats prototype names as plain unknown identifiers", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "prototype", "valueOf"]) {
      expect(() => ev(name), name).toThrow(UnknownIdentifierError)
      expect(() => ev(name, {}), name).toThrow(UnknownIdentifierError)
      expect(() => ev(`${name}(1)`), name).toThrow(UnknownFunctionError)
    }
    // A variable that happens to be called constructor is an ordinary variable.
    expect(ev("constructor + 1", { constructor: 2 } as Record<string, Value>)).toBe(3)
    expect(ev("constructor + 1", new Map([["constructor", 4]]) as never)).toBe(5)
  })

  it("never evaluates code (no eval, no property access)", () => {
    expect(() => ev("this")).toThrow(UnknownIdentifierError)
    expect(() => ev("process.exit(1)")).toThrow(ExprParseError)
    expect(() => ev("(1).constructor")).toThrow(ExprParseError)
  })
})

describe("analysis helpers", () => {
  it("collects identifiers (not function names)", () => {
    expect(collectIdentifiers(parseExpression("price * qty + min(a, b) - answer('b1')")).sort()).toEqual(["a", "b", "price", "qty"])
    expect(collectIdentifiers(parseExpression("1 + 2"))).toEqual([])
  })

  it("collects block references with literal arguments", () => {
    const refs = collectBlockRefs(parseExpression('answer("b2") == "a" and correct("b5") and attempts("b5") > 1'))
    expect(refs).toEqual([
      { fn: "answer", id: "b2" },
      { fn: "correct", id: "b5" },
      { fn: "attempts", id: "b5" },
    ])
  })

  it("collects called functions", () => {
    expect(collectFunctions(parseExpression("max(abs(x), 1)")).sort()).toEqual(["abs", "max"])
  })

  it("finds static problems without evaluating", () => {
    expect(staticCheck(parseExpression("foo(1)")).map((e) => e.code)).toEqual(["unknown_function"])
    expect(staticCheck(parseExpression("sqrt(1, 2)")).map((e) => e.code)).toEqual(["wrong_arity"])
    expect(staticCheck(parseExpression("answer(x)")).map((e) => e.code)).toEqual(["block_ref_not_literal"])
    expect(staticCheck(parseExpression("1 / 0"))).toEqual([])
  })
})
