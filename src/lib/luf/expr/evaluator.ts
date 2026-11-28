import { FUNCTION_NAMES, type Expr, type Value } from "./ast"
import {
  ArityError,
  DivisionByZeroError,
  ExprError,
  ExprTypeError,
  NonFiniteError,
  UnknownFunctionError,
  UnknownIdentifierError,
} from "./errors"
import { parseExpression } from "./parser"

/** Variable scope. A Map (preferred) or a plain record; lookups never touch the prototype chain. */
export type Scope = ReadonlyMap<string, Value> | Readonly<Record<string, Value>>

/** Read access to block state for `answer(id)`, `correct(id)` and `attempts(id)`. */
export interface BlockStateReader {
  answer(id: string): Value
  correct(id: string): boolean
  attempts(id: string): number
}

export interface EvalContext {
  vars?: Scope
  blocks?: BlockStateReader
}

export function scopeGet(scope: Scope | undefined, name: string): Value | undefined {
  if (!scope) return undefined
  if (scope instanceof Map) return scope.get(name)
  const rec = scope as Readonly<Record<string, Value>>
  return Object.prototype.hasOwnProperty.call(rec, name) ? rec[name] : undefined
}

const EPS = 1e-9

interface FnSpec {
  min: number
  max: number
  fn: (args: number[], pos: number) => number
}

const num1 = (f: (x: number) => number): FnSpec => ({ min: 1, max: 1, fn: (a) => f(a[0] as number) })

const NUMERIC_FUNCTIONS: Record<string, FnSpec> = {
  __proto__: null as never,
  min: { min: 1, max: Infinity, fn: (a) => Math.min(...a) },
  max: { min: 1, max: Infinity, fn: (a) => Math.max(...a) },
  abs: num1(Math.abs),
  floor: num1(Math.floor),
  ceil: num1(Math.ceil),
  sqrt: num1(Math.sqrt),
  exp: num1(Math.exp),
  ln: num1(Math.log),
  log10: num1(Math.log10),
  sin: num1(Math.sin),
  cos: num1(Math.cos),
  tan: num1(Math.tan),
  round: {
    min: 1,
    max: 2,
    fn: (a, pos) => {
      const x = a[0] as number
      const d = a[1] ?? 0
      if (!Number.isInteger(d) || d < 0 || d > 15) {
        throw new ExprError("invalid_argument", "round() digits must be an integer from 0 to 15", pos)
      }
      const f = 10 ** d
      return (Math.sign(x) * Math.round(Math.abs(x) * f)) / f
    },
  },
  clamp: {
    min: 3,
    max: 3,
    fn: (a, pos) => {
      const [x, lo, hi] = a as [number, number, number]
      if (lo > hi) throw new ExprError("invalid_argument", "clamp() needs low <= high", pos)
      return Math.min(hi, Math.max(lo, x))
    },
  },
}

const ARITY_TEXT = (min: number, max: number) => (min === max ? String(min) : max === Infinity ? `${min} or more` : `${min} to ${max}`)

/** Arity of every known function: `[min, max]`. */
export const FUNCTION_ARITY: Readonly<Record<string, readonly [number, number]>> = {
  ...Object.fromEntries(Object.entries(NUMERIC_FUNCTIONS).map(([k, v]) => [k, [v.min, v.max] as const])),
  if: [3, 3],
  answer: [1, 1],
  correct: [1, 1],
  attempts: [1, 1],
}

function finite(x: number, what: string, pos: number): number {
  if (!Number.isFinite(x)) throw new NonFiniteError(what, pos)
  return x
}

function asNumber(v: Value, what: string, pos: number): number {
  if (typeof v !== "number") throw new ExprTypeError(`${what} needs a number, got ${typeof v}`, pos)
  return v
}
function asBool(v: Value, what: string, pos: number): boolean {
  if (typeof v !== "boolean") throw new ExprTypeError(`${what} needs a boolean, got ${typeof v}`, pos)
  return v
}

function equal(a: Value, b: Value): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b))
  }
  return a === b
}

export function evaluate(ast: Expr, ctx: EvalContext = {}): Value {
  switch (ast.kind) {
    case "num":
    case "str":
    case "bool":
      return ast.value
    case "ident": {
      const v = scopeGet(ctx.vars, ast.name)
      if (v === undefined) throw new UnknownIdentifierError(ast.name, ast.pos)
      return v
    }
    case "unary": {
      const v = evaluate(ast.arg, ctx)
      if (ast.op === "not") return !asBool(v, 'Operator "not"', ast.pos)
      const n = asNumber(v, `Unary "${ast.op}"`, ast.pos)
      return ast.op === "-" ? -n : n
    }
    case "binary":
      return evalBinary(ast, ctx)
    case "call":
      return evalCall(ast, ctx)
  }
}

function evalBinary(ast: Extract<Expr, { kind: "binary" }>, ctx: EvalContext): Value {
  const { op, pos } = ast
  if (op === "and" || op === "or") {
    const l = asBool(evaluate(ast.left, ctx), `Operator "${op}"`, pos)
    if (op === "and" && !l) return false
    if (op === "or" && l) return true
    return asBool(evaluate(ast.right, ctx), `Operator "${op}"`, pos)
  }
  const l = evaluate(ast.left, ctx)
  const r = evaluate(ast.right, ctx)
  switch (op) {
    case "==":
      return equal(l, r)
    case "!=":
      return !equal(l, r)
    case "<":
    case "<=":
    case ">":
    case ">=": {
      if (typeof l === "number" && typeof r === "number") return cmp(op, l, r)
      if (typeof l === "string" && typeof r === "string") return cmp(op, l, r)
      throw new ExprTypeError(`Cannot compare ${typeof l} with ${typeof r} using "${op}"`, pos)
    }
    case "+":
      if (typeof l === "string" && typeof r === "string") return l + r
      return finite(asNumber(l, 'Operator "+"', pos) + asNumber(r, 'Operator "+"', pos), "Sum", pos)
    case "-":
      return finite(asNumber(l, 'Operator "-"', pos) - asNumber(r, 'Operator "-"', pos), "Difference", pos)
    case "*":
      return finite(asNumber(l, 'Operator "*"', pos) * asNumber(r, 'Operator "*"', pos), "Product", pos)
    case "/": {
      const a = asNumber(l, 'Operator "/"', pos)
      const b = asNumber(r, 'Operator "/"', pos)
      if (b === 0) throw new DivisionByZeroError(pos)
      return finite(a / b, "Quotient", pos)
    }
    case "%": {
      const a = asNumber(l, 'Operator "%"', pos)
      const b = asNumber(r, 'Operator "%"', pos)
      if (b === 0) throw new DivisionByZeroError(pos)
      return finite(a % b, "Remainder", pos)
    }
    case "^": {
      const a = asNumber(l, 'Operator "^"', pos)
      const b = asNumber(r, 'Operator "^"', pos)
      if (a === 0 && b < 0) throw new DivisionByZeroError(pos)
      return finite(a ** b, "Power", pos)
    }
  }
}

function cmp<T extends number | string>(op: "<" | "<=" | ">" | ">=", a: T, b: T): boolean {
  return op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : a >= b
}

function evalCall(ast: Extract<Expr, { kind: "call" }>, ctx: EvalContext): Value {
  const { name, args, pos } = ast
  if (!FUNCTION_NAMES.has(name)) throw new UnknownFunctionError(name, pos)
  const [min, max] = FUNCTION_ARITY[name] as readonly [number, number]
  if (args.length < min || args.length > max) throw new ArityError(name, ARITY_TEXT(min, max), args.length, pos)

  if (name === "if") {
    // Lazy: only the taken branch is evaluated, so if(x == 0, 0, 1 / x) is safe.
    const c = asBool(evaluate(args[0] as Expr, ctx), "if() condition", pos)
    return evaluate((c ? args[1] : args[2]) as Expr, ctx)
  }
  if (name === "answer" || name === "correct" || name === "attempts") {
    const a = args[0] as Expr
    if (a.kind !== "str") throw new ExprError("block_ref_not_literal", `${name}() needs a block id as a string literal`, pos)
    if (!ctx.blocks) throw new ExprError("block_state_unavailable", `${name}() cannot be used here: no block state`, pos)
    if (name === "answer") return ctx.blocks.answer(a.value)
    if (name === "correct") return ctx.blocks.correct(a.value)
    return ctx.blocks.attempts(a.value)
  }
  const spec = NUMERIC_FUNCTIONS[name] as FnSpec
  const nums = args.map((a) => asNumber(evaluate(a, ctx), `${name}() argument`, pos))
  return finite(spec.fn(nums, pos), `${name}() result`, pos)
}

/** Parse (cached) and evaluate. */
export function evaluateExpression(src: string, ctx: EvalContext = {}): Value {
  return evaluate(parseExpression(src), ctx)
}
