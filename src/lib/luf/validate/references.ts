import { isInputBlock, isOpenBlock, walkBlocks } from "../blocks"
import { RESERVED_NAMES, collectBlockRefs, collectIdentifiers, parseExpression } from "../expr"
import type { LufUnit } from "../types"
import { orderVariables } from "../variables"
import { issue, type ValidateOptions, type ValidationIssue } from "./issues"
import { collectExprSites } from "./sites"

const C = "references" as const

/** Check 2: ids, variable and block references, figure and chunk ids. */
export function checkReferences(unit: LufUnit, opts: ValidateOptions = {}): ValidationIssue[] {
  const out: ValidationIssue[] = []
  const add = (path: string, code: string, message: string) => out.push(issue(C, path, code, message))

  // --- duplicate ids
  const stepIds = new Set<string>()
  unit.steps.forEach((s, i) => {
    if (stepIds.has(s.id)) add(`steps[${i}].id`, "duplicate_id", `Step id "${s.id}" is used twice`)
    stepIds.add(s.id)
  })
  const locs = walkBlocks(unit)
  const blockById = new Map<string, (typeof locs)[number]>()
  for (const loc of locs) {
    const id = loc.block.id
    if (blockById.has(id)) add(`${loc.path}.id`, "duplicate_id", `Block id "${id}" is used twice`)
    else blockById.set(id, loc)
  }
  for (const { block: b, path } of locs) {
    const dupes = (items: ReadonlyArray<{ id: string }>, field: string) => {
      const seen = new Set<string>()
      items.forEach((x, i) => {
        if (seen.has(x.id)) add(`${path}.${field}[${i}].id`, "duplicate_id", `Id "${x.id}" is used twice in ${field} of block "${b.id}"`)
        seen.add(x.id)
      })
    }
    switch (b.type) {
      case "choice": dupes(b.options, "options"); break
      case "true_false": dupes(b.statements, "statements"); break
      case "order": dupes(b.items, "items"); break
      case "timeline": dupes(b.events, "events"); break
      case "match": dupes(b.left, "left"); dupes(b.right, "right"); break
      case "categorize": dupes(b.buckets, "buckets"); dupes(b.items, "items"); break
      case "label": dupes(b.regions, "regions"); break
      case "table_fill": dupes(b.blanks, "blanks"); break
      default:
    }
    if (isOpenBlock(b)) dupes(b.rubric, "rubric")
  }

  // --- variables
  const names = new Map<string, number>()
  unit.variables?.forEach((v, i) => {
    if (RESERVED_NAMES.has(v.name)) add(`variables[${i}].name`, "reserved_variable_name", `"${v.name}" is a keyword or function name and cannot be a variable`)
    if (names.has(v.name)) add(`variables[${i}].name`, "duplicate_variable", `Variable "${v.name}" is declared twice`)
    else names.set(v.name, i)
  })
  const { issues: varIssues } = orderVariables(unit.variables ?? [])
  for (const vi of varIssues) {
    const idx = names.get(vi.variable) ?? 0
    if (vi.code === "missing_variable") add(`variables[${idx}].expr`, "unknown_variable", vi.message)
    else if (vi.code === "variable_cycle") add(`variables[${idx}].expr`, "variable_cycle", vi.message)
  }
  const variableByName = new Map((unit.variables ?? []).map((v) => [v.name, v]))

  // --- expressions: identifiers and block references (parse errors are reported by the expressions check)
  for (const site of collectExprSites(unit)) {
    let ast
    try {
      ast = parseExpression(site.source)
    } catch {
      continue
    }
    if (site.role !== "variable") {
      for (const name of collectIdentifiers(ast)) {
        if (!names.has(name)) add(site.path, "unknown_variable", `Expression uses unknown variable "${name}"`)
      }
    }
    for (const ref of collectBlockRefs(ast)) {
      const target = blockById.get(ref.id)
      if (!target || target.nested) {
        add(site.path, "unknown_block", `${ref.fn}("${ref.id}") names a block that does not exist`)
      } else if (!isInputBlock(target.block) && target.block.type !== "slider") {
        add(site.path, "block_ref_not_input", `${ref.fn}("${ref.id}") names a ${target.block.type} block, which takes no answer`)
      }
    }
  }

  // --- blocks that name variables, figures, knowledge elements, chunks
  const bound = new Map<string, string>()
  const keIds = new Set(unit.knowledge_element_ids)
  const checkSources = (path: string, srcs: ReadonlyArray<{ chunk_id: string }> | undefined) => {
    if (!srcs || !opts.knownChunkIds) return
    srcs.forEach((s, i) => {
      if (!opts.knownChunkIds?.has(s.chunk_id)) add(`${path}[${i}].chunk_id`, "unknown_chunk", `Unknown chunk id "${s.chunk_id}"`)
    })
  }
  checkSources("sources", unit.sources)
  for (const { block: b, path } of locs) {
    if ("sources" in b) checkSources(`${path}.sources`, b.sources)
    if (isOpenBlock(b)) b.rubric.forEach((r, i) => checkSources(`${path}.rubric[${i}].sources`, r.sources))
    if ("knowledge_element_id" in b && b.knowledge_element_id !== undefined && !keIds.has(b.knowledge_element_id)) {
      add(`${path}.knowledge_element_id`, "unknown_knowledge_element", `"${b.knowledge_element_id}" is not in knowledge_element_ids of the unit`)
    }
    if ((b.type === "figure" || b.type === "label") && opts.knownFigureIds && !opts.knownFigureIds.has(b.figure_id)) {
      add(`${path}.figure_id`, "unknown_figure", `Unknown figure id "${b.figure_id}"`)
    }
    if (b.type === "slider") {
      const v = variableByName.get(b.bind)
      if (!v) add(`${path}.bind`, "unknown_variable", `Slider binds unknown variable "${b.bind}"`)
      else if (v.expr !== undefined) add(`${path}.bind`, "bind_computed_variable", `Slider binds "${b.bind}", which is computed; bind a variable with an initial value`)
      const prev = bound.get(b.bind)
      if (prev) add(`${path}.bind`, "duplicate_bind", `Variable "${b.bind}" is already bound by block "${prev}"`)
      else bound.set(b.bind, b.id)
    }
    if (b.type === "plot") {
      const v = variableByName.get(b.x.var)
      if (!v) add(`${path}.x.var`, "unknown_variable", `Plot uses unknown variable "${b.x.var}"`)
      else if (v.expr !== undefined) add(`${path}.x.var`, "plot_variable_computed", `Plot varies "${b.x.var}", which is computed; use a variable with an initial value`)
    }
  }
  return out
}
