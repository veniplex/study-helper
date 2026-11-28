import { LIMITS } from "../limits"
import { KEYWORDS, type BinaryOp, type Expr } from "./ast"
import { ExprParseError } from "./errors"
import { tokenize, type Token } from "./tokenizer"

const COMPARISON = new Set(["==", "!=", "<", "<=", ">", ">="])

/**
 * Grammar, lowest to highest precedence:
 *   or  >  and  >  not  >  comparison (not chainable)  >  + -  >  * / %  >  unary + -  >  ^ (right associative)
 * `-2^2` is `-(2^2)`; `2^-2` is `2^(-2)`; `2^3^2` is `2^(3^2)`.
 */
class Parser {
  private i = 0
  private depth = 0
  constructor(private readonly toks: Token[]) {}

  private peek(): Token {
    return this.toks[this.i] as Token
  }
  private next(): Token {
    return this.toks[this.i++] as Token
  }
  private isOp(v: string): boolean {
    const t = this.peek()
    return t.type === "op" && t.value === v
  }
  private isKw(v: string): boolean {
    const t = this.peek()
    return t.type === "id" && t.value === v
  }

  private enter(pos: number) {
    if (++this.depth > LIMITS.maxExprDepth) {
      throw new ExprParseError(`Expression is nested deeper than ${LIMITS.maxExprDepth} levels`, pos, "expression_too_deep")
    }
  }
  private leave() {
    this.depth--
  }

  parseAll(): Expr {
    const e = this.parseOr()
    const t = this.peek()
    if (t.type !== "eof") throw new ExprParseError(`Unexpected ${describe(t)}`, t.pos)
    return e
  }

  private parseOr(): Expr {
    let left = this.parseAnd()
    while (this.isKw("or")) {
      const pos = this.next().pos
      left = { kind: "binary", op: "or", left, right: this.parseAnd(), pos }
    }
    return left
  }
  private parseAnd(): Expr {
    let left = this.parseNot()
    while (this.isKw("and")) {
      const pos = this.next().pos
      left = { kind: "binary", op: "and", left, right: this.parseNot(), pos }
    }
    return left
  }
  private parseNot(): Expr {
    if (this.isKw("not")) {
      const pos = this.next().pos
      this.enter(pos)
      const arg = this.parseNot()
      this.leave()
      return { kind: "unary", op: "not", arg, pos }
    }
    return this.parseComparison()
  }
  private parseComparison(): Expr {
    const left = this.parseAdditive()
    const t = this.peek()
    if (t.type === "op" && COMPARISON.has(t.value)) {
      this.next()
      const right = this.parseAdditive()
      const n = this.peek()
      if (n.type === "op" && COMPARISON.has(n.value)) {
        throw new ExprParseError('Comparisons cannot be chained; combine them with "and"', n.pos)
      }
      return { kind: "binary", op: t.value as BinaryOp, left, right, pos: t.pos }
    }
    return left
  }
  private parseAdditive(): Expr {
    let left = this.parseMul()
    for (;;) {
      const t = this.peek()
      if (t.type === "op" && (t.value === "+" || t.value === "-")) {
        this.next()
        left = { kind: "binary", op: t.value, left, right: this.parseMul(), pos: t.pos }
      } else return left
    }
  }
  private parseMul(): Expr {
    let left = this.parseUnary()
    for (;;) {
      const t = this.peek()
      if (t.type === "op" && (t.value === "*" || t.value === "/" || t.value === "%")) {
        this.next()
        left = { kind: "binary", op: t.value, left, right: this.parseUnary(), pos: t.pos }
      } else return left
    }
  }
  private parseUnary(): Expr {
    const t = this.peek()
    if (t.type === "op" && (t.value === "-" || t.value === "+")) {
      this.next()
      this.enter(t.pos)
      const arg = this.parseUnary()
      this.leave()
      return { kind: "unary", op: t.value, arg, pos: t.pos }
    }
    return this.parsePower()
  }
  private parsePower(): Expr {
    const base = this.parsePrimary()
    if (this.isOp("^")) {
      const pos = this.next().pos
      this.enter(pos)
      const exponent = this.parseUnary()
      this.leave()
      return { kind: "binary", op: "^", left: base, right: exponent, pos }
    }
    return base
  }
  private parsePrimary(): Expr {
    const t = this.next()
    switch (t.type) {
      case "num":
        return { kind: "num", value: t.value, pos: t.pos }
      case "str":
        return { kind: "str", value: t.value, pos: t.pos }
      case "id": {
        if (t.value === "true" || t.value === "false") return { kind: "bool", value: t.value === "true", pos: t.pos }
        if (KEYWORDS.has(t.value)) throw new ExprParseError(`Unexpected keyword "${t.value}"`, t.pos)
        if (this.isOp("(")) {
          this.next()
          this.enter(t.pos)
          const args: Expr[] = []
          if (!this.isOp(")")) {
            for (;;) {
              args.push(this.parseOr())
              if (this.isOp(",")) {
                this.next()
                continue
              }
              break
            }
          }
          if (!this.isOp(")")) throw new ExprParseError(`Expected ")" after arguments of ${t.value}()`, this.peek().pos)
          this.next()
          this.leave()
          return { kind: "call", name: t.value, args, pos: t.pos }
        }
        return { kind: "ident", name: t.value, pos: t.pos }
      }
      case "op":
        if (t.value === "(") {
          this.enter(t.pos)
          const e = this.parseOr()
          if (!this.isOp(")")) throw new ExprParseError('Expected ")"', this.peek().pos)
          this.next()
          this.leave()
          return e
        }
        throw new ExprParseError(`Unexpected "${t.value}"`, t.pos)
      case "eof":
        throw new ExprParseError("Unexpected end of expression", t.pos)
    }
  }
}

function describe(t: Token): string {
  switch (t.type) {
    case "eof":
      return "end of expression"
    case "num":
      return `number ${t.value}`
    case "str":
      return "string"
    default:
      return `"${t.value}"`
  }
}

const CACHE_MAX = 500
const cache = new Map<string, Expr>()

/** Parse an expression. Throws `ExprParseError`. Results are cached (ASTs are immutable). */
export function parseExpression(src: string): Expr {
  const hit = cache.get(src)
  if (hit) return hit
  const ast = new Parser(tokenize(src)).parseAll()
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string)
  cache.set(src, ast)
  return ast
}
