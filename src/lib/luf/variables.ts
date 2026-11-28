import {
  ExprError,
  ExprParseError,
  collectIdentifiers,
  evaluate,
  parseExpression,
  type BlockStateReader,
  type Value,
} from "./expr"
import type { LufVariable } from "./types"

export type VariableIssueCode = "duplicate_variable" | "missing_variable" | "variable_cycle" | "parse_error"

export interface VariableIssue {
  code: VariableIssueCode
  /** The variable that has the problem. */
  variable: string
  /** The missing or cyclic variable, or the parse message. */
  detail: string
  message: string
}

export interface VariableOrder {
  /** All variable names, dependencies first. Variables in a cycle are left out. */
  order: string[]
  issues: VariableIssue[]
}

/** Variables an expression variable reads. Throws `ExprParseError`. */
export function variableDependencies(v: LufVariable): string[] {
  return v.expr === undefined ? [] : collectIdentifiers(parseExpression(v.expr))
}

/** Dependency order (declaration order is kept where there is no dependency), cycle and missing-reference detection. */
export function orderVariables(variables: readonly LufVariable[]): VariableOrder {
  const issues: VariableIssue[] = []
  const byName = new Map<string, LufVariable>()
  for (const v of variables) {
    if (byName.has(v.name)) {
      issues.push({ code: "duplicate_variable", variable: v.name, detail: v.name, message: `Variable "${v.name}" is declared twice` })
    } else byName.set(v.name, v)
  }
  const deps = new Map<string, string[]>()
  for (const v of byName.values()) {
    try {
      const d = variableDependencies(v)
      deps.set(v.name, d)
      for (const name of d) {
        if (!byName.has(name)) {
          issues.push({ code: "missing_variable", variable: v.name, detail: name, message: `Variable "${v.name}" uses unknown variable "${name}"` })
        }
      }
    } catch (e) {
      deps.set(v.name, [])
      issues.push({ code: "parse_error", variable: v.name, detail: (e as Error).message, message: `Variable "${v.name}": ${(e as Error).message}` })
    }
  }
  const order: string[] = []
  const state = new Map<string, "visiting" | "done">()
  const cyclic = new Set<string>()
  const visit = (name: string, stack: string[]): boolean => {
    const s = state.get(name)
    if (s === "done") return !cyclic.has(name)
    if (s === "visiting") {
      const cycle = stack.slice(stack.indexOf(name))
      for (const n of cycle) cyclic.add(n)
      issues.push({ code: "variable_cycle", variable: name, detail: [...cycle, name].join(" -> "), message: `Variables depend on each other in a cycle: ${[...cycle, name].join(" -> ")}` })
      return false
    }
    state.set(name, "visiting")
    let ok = true
    for (const d of deps.get(name) ?? []) {
      if (!byName.has(d)) continue
      if (!visit(d, [...stack, name])) ok = false
    }
    state.set(name, "done")
    if (!ok) cyclic.add(name)
    if (!cyclic.has(name)) order.push(name)
    return ok
  }
  for (const name of byName.keys()) visit(name, [])
  return { order, issues }
}

export interface ResolvedVariables {
  values: Record<string, Value>
  /** Variables that could not be computed, with the reason. */
  errors: Record<string, Error>
}

/**
 * Compute every variable. `inputs` overrides the `initial` value of variables bound to input blocks.
 * Never throws: failures are collected per variable, and dependents of a failed variable fail too.
 */
export function resolveVariables(
  variables: readonly LufVariable[] | undefined,
  inputs: Readonly<Record<string, Value>> = {},
  blocks?: BlockStateReader,
): ResolvedVariables {
  const values: Record<string, Value> = Object.create(null)
  const errors: Record<string, Error> = Object.create(null)
  const list = variables ?? []
  const { order, issues } = orderVariables(list)
  for (const i of issues) {
    if (errors[i.variable]) continue
    errors[i.variable] =
      i.code === "parse_error" ? new ExprParseError(i.detail) : new ExprError("dependency_failed", i.message)
  }
  const inOrder = new Set(order)
  for (const v of list) {
    if (!inOrder.has(v.name) && !errors[v.name]) errors[v.name] = new ExprError("dependency_failed", `"${v.name}" is part of a dependency cycle`)
  }
  const byName = new Map(list.map((v) => [v.name, v]))
  const scope = new Map<string, Value>()
  for (const name of order) {
    const v = byName.get(name) as LufVariable
    if (errors[name]) continue
    if (v.expr === undefined) {
      const given = Object.prototype.hasOwnProperty.call(inputs, name) ? inputs[name] : undefined
      const val = given ?? (v.initial as Value)
      values[name] = val
      scope.set(name, val)
      continue
    }
    try {
      const ast = parseExpression(v.expr)
      const failed = collectIdentifiers(ast).find((d) => errors[d])
      if (failed) throw new ExprError("dependency_failed", `"${name}" depends on "${failed}", which could not be computed`)
      const val = evaluate(ast, { vars: scope, blocks })
      values[name] = val
      scope.set(name, val)
    } catch (e) {
      errors[name] = e instanceof Error ? e : new Error(String(e))
    }
  }
  return { values, errors }
}
