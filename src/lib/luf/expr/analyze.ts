import { BLOCK_STATE_FUNCTIONS, FUNCTION_NAMES, type Expr } from "./ast"
import { ArityError, ExprError, UnknownFunctionError } from "./errors"
import { FUNCTION_ARITY } from "./evaluator"

function walk(ast: Expr, visit: (e: Expr) => void): void {
  visit(ast)
  switch (ast.kind) {
    case "unary":
      walk(ast.arg, visit)
      break
    case "binary":
      walk(ast.left, visit)
      walk(ast.right, visit)
      break
    case "call":
      for (const a of ast.args) walk(a, visit)
      break
    default:
  }
}

/** Names of variables an expression reads (function names are not identifiers). */
export function collectIdentifiers(ast: Expr): string[] {
  const out = new Set<string>()
  walk(ast, (e) => {
    if (e.kind === "ident") out.add(e.name)
  })
  return [...out]
}

export interface BlockRef {
  fn: (typeof BLOCK_STATE_FUNCTIONS)[number]
  id: string
}

/** Block ids named by `answer("id")`, `correct("id")`, `attempts("id")` (literal arguments only). */
export function collectBlockRefs(ast: Expr): BlockRef[] {
  const out: BlockRef[] = []
  walk(ast, (e) => {
    if (e.kind === "call" && (BLOCK_STATE_FUNCTIONS as readonly string[]).includes(e.name)) {
      const a = e.args[0]
      if (a && a.kind === "str") out.push({ fn: e.name as BlockRef["fn"], id: a.value })
    }
  })
  return out
}

/** Names of functions called. */
export function collectFunctions(ast: Expr): string[] {
  const out = new Set<string>()
  walk(ast, (e) => {
    if (e.kind === "call") out.add(e.name)
  })
  return [...out]
}

/** Static problems that do not need values: unknown functions, wrong arity, non-literal block refs. */
export function staticCheck(ast: Expr): ExprError[] {
  const errs: ExprError[] = []
  walk(ast, (e) => {
    if (e.kind !== "call") return
    if (!FUNCTION_NAMES.has(e.name)) {
      errs.push(new UnknownFunctionError(e.name, e.pos))
      return
    }
    const [min, max] = FUNCTION_ARITY[e.name] as readonly [number, number]
    if (e.args.length < min || e.args.length > max) {
      errs.push(new ArityError(e.name, min === max ? String(min) : `${min} to ${max === Infinity ? "many" : max}`, e.args.length, e.pos))
    } else if ((BLOCK_STATE_FUNCTIONS as readonly string[]).includes(e.name) && e.args[0]?.kind !== "str") {
      errs.push(new ExprError("block_ref_not_literal", `${e.name}() needs a block id as a string literal`, e.pos))
    }
  })
  return errs
}
