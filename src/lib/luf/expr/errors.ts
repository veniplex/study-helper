export type ExprErrorCode =
  | "parse_error"
  | "expression_too_long"
  | "expression_too_deep"
  | "unknown_identifier"
  | "unknown_function"
  | "wrong_arity"
  | "division_by_zero"
  | "non_finite"
  | "type_error"
  | "invalid_argument"
  | "block_ref_not_literal"
  | "block_state_unavailable"
  | "dependency_failed"

/** Base class of every error the expression engine throws. */
export class ExprError extends Error {
  readonly code: ExprErrorCode
  /** Character offset in the source, when known. */
  readonly pos: number | undefined
  constructor(code: ExprErrorCode, message: string, pos?: number) {
    super(message)
    this.name = "ExprError"
    this.code = code
    this.pos = pos
  }
}

export class ExprParseError extends ExprError {
  constructor(message: string, pos?: number, code: ExprErrorCode = "parse_error") {
    super(code, message, pos)
    this.name = "ExprParseError"
  }
}
export class UnknownIdentifierError extends ExprError {
  readonly identifier: string
  constructor(identifier: string, pos?: number) {
    super("unknown_identifier", `Unknown identifier "${identifier}"`, pos)
    this.name = "UnknownIdentifierError"
    this.identifier = identifier
  }
}
export class UnknownFunctionError extends ExprError {
  readonly fn: string
  constructor(fn: string, pos?: number) {
    super("unknown_function", `Unknown function "${fn}"`, pos)
    this.name = "UnknownFunctionError"
    this.fn = fn
  }
}
export class ArityError extends ExprError {
  constructor(fn: string, expected: string, got: number, pos?: number) {
    super("wrong_arity", `${fn}() takes ${expected} argument(s), got ${got}`, pos)
    this.name = "ArityError"
  }
}
export class DivisionByZeroError extends ExprError {
  constructor(pos?: number) {
    super("division_by_zero", "Division by zero", pos)
    this.name = "DivisionByZeroError"
  }
}
export class NonFiniteError extends ExprError {
  constructor(what: string, pos?: number) {
    super("non_finite", `${what} is not a finite number`, pos)
    this.name = "NonFiniteError"
  }
}
export class ExprTypeError extends ExprError {
  constructor(message: string, pos?: number) {
    super("type_error", message, pos)
    this.name = "ExprTypeError"
  }
}
