import { LIMITS } from "../limits"
import { ExprParseError } from "./errors"

export type Token =
  | { type: "num"; value: number; pos: number }
  | { type: "str"; value: string; pos: number }
  | { type: "id"; value: string; pos: number }
  | { type: "op"; value: string; pos: number }
  | { type: "eof"; pos: number }

const TWO_CHAR_OPS = new Set(["==", "!=", "<=", ">="])
const ONE_CHAR_OPS = new Set(["+", "-", "*", "/", "%", "^", "(", ")", ",", "<", ">"])

export function tokenize(src: string): Token[] {
  if (src.length > LIMITS.maxExprLength) {
    throw new ExprParseError(`Expression is longer than ${LIMITS.maxExprLength} characters`, 0, "expression_too_long")
  }
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i] as string
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (/[0-9]/.test(ch)) {
      const m = /^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i))
      const text = (m as RegExpExecArray)[0]
      const value = Number(text)
      if (!Number.isFinite(value)) throw new ExprParseError(`Number "${text}" is too large`, i)
      out.push({ type: "num", value, pos: i })
      i += text.length
      // "12abc" or "1.2.3" is malformed
      if (i < src.length && /[A-Za-z_.]/.test(src[i] as string)) {
        throw new ExprParseError(`Malformed number near "${src.slice(i - text.length, i + 1)}"`, i)
      }
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))
      const text = (m as RegExpExecArray)[0]
      out.push({ type: "id", value: text, pos: i })
      i += text.length
      continue
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      let value = ""
      let closed = false
      while (j < src.length) {
        const c = src[j] as string
        if (c === "\\") {
          const n = src[j + 1]
          if (n === undefined) break
          value += n === "n" ? "\n" : n === "t" ? "\t" : n
          j += 2
          continue
        }
        if (c === ch) {
          closed = true
          j++
          break
        }
        value += c
        j++
      }
      if (!closed) throw new ExprParseError("Unterminated string", i)
      out.push({ type: "str", value, pos: i })
      i = j
      continue
    }
    const two = src.slice(i, i + 2)
    if (TWO_CHAR_OPS.has(two)) {
      out.push({ type: "op", value: two, pos: i })
      i += 2
      continue
    }
    if (ONE_CHAR_OPS.has(ch)) {
      out.push({ type: "op", value: ch, pos: i })
      i++
      continue
    }
    if (ch === "=") throw new ExprParseError('Assignment is not supported; use "==" to compare', i)
    if (ch === ".") throw new ExprParseError("Property access is not supported", i)
    if (ch === "[" || ch === "]") throw new ExprParseError("Indexing is not supported", i)
    if (ch === "!" || ch === "&" || ch === "|") throw new ExprParseError(`Use "and", "or", "not" instead of "${ch}"`, i)
    throw new ExprParseError(`Unexpected character "${ch}"`, i)
  }
  out.push({ type: "eof", pos: src.length })
  return out
}
