import { walkBlocks } from "../blocks"
import type { LufUnit } from "../types"

export type ExprRole = "variable" | "show_if" | "meter" | "value" | "plot_series" | "plot_marker" | "state_when" | "answer_expr"

export interface ExprSite {
  path: string
  source: string
  role: ExprRole
  /** Index into the unit's variables, for role "variable". */
  variableIndex?: number
  /** The block holding the expression. */
  blockId?: string
}

/** Every expression in a unit with its location and role. */
export function collectExprSites(unit: LufUnit): ExprSite[] {
  const out: ExprSite[] = []
  unit.variables?.forEach((v, i) => {
    if (v.expr !== undefined) out.push({ path: `variables[${i}].expr`, source: v.expr, role: "variable", variableIndex: i })
  })
  for (const { block: b, path } of walkBlocks(unit)) {
    const add = (suffix: string, source: string, role: ExprRole) => out.push({ path: `${path}.${suffix}`, source, role, blockId: b.id })
    if ("show_if" in b && b.show_if !== undefined) add("show_if", b.show_if, "show_if")
    switch (b.type) {
      case "meter":
        add("expr", b.expr, "meter")
        break
      case "value":
        add("expr", b.expr, "value")
        break
      case "plot":
        b.series.forEach((s, i) => add(`series[${i}].expr`, s.expr, "plot_series"))
        if (b.marker_expr !== undefined) add("marker_expr", b.marker_expr, "plot_marker")
        break
      case "state_text":
        b.cases.forEach((c, i) => add(`cases[${i}].when`, c.when, "state_when"))
        break
      case "numeric":
        if (b.answer_expr !== undefined) add("answer_expr", b.answer_expr, "answer_expr")
        break
      default:
    }
  }
  return out
}
