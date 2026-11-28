export type Value = number | string | boolean

export type BinaryOp = "+" | "-" | "*" | "/" | "%" | "^" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "and" | "or"
export type UnaryOp = "-" | "+" | "not"

export type Expr =
  | { kind: "num"; value: number; pos: number }
  | { kind: "str"; value: string; pos: number }
  | { kind: "bool"; value: boolean; pos: number }
  | { kind: "ident"; name: string; pos: number }
  | { kind: "unary"; op: UnaryOp; arg: Expr; pos: number }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr; pos: number }
  | { kind: "call"; name: string; args: Expr[]; pos: number }

export const KEYWORDS: ReadonlySet<string> = new Set(["and", "or", "not", "true", "false"])
export const MATH_FUNCTIONS = [
  "min", "max", "abs", "round", "floor", "ceil", "sqrt", "exp", "ln", "log10", "sin", "cos", "tan", "if", "clamp",
] as const
export const BLOCK_STATE_FUNCTIONS = ["answer", "correct", "attempts"] as const
export const FUNCTION_NAMES: ReadonlySet<string> = new Set<string>([...MATH_FUNCTIONS, ...BLOCK_STATE_FUNCTIONS])
/** Names a variable may not use. */
export const RESERVED_NAMES: ReadonlySet<string> = new Set<string>([...KEYWORDS, ...FUNCTION_NAMES])
