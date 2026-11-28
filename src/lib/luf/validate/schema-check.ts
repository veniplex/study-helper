import type { z } from "zod"
import { unitSchema } from "../schema"
import type { LufUnit } from "../types"
import { formatPath, issue, type ValidationIssue } from "./issues"

type ZIssue = z.core.$ZodIssue

function codeFor(i: ZIssue): string {
  switch (i.code) {
    case "unrecognized_keys":
      return "unknown_property"
    case "invalid_union":
      return "note" in i && typeof i.note === "string" && i.note.includes("discriminator") ? "unknown_block_type" : "invalid_union"
    case "invalid_type":
      return "invalid_type"
    case "too_big":
      return "limit_exceeded"
    case "too_small":
      return "too_small"
    case "invalid_value":
      return "invalid_value"
    case "invalid_format":
      return "invalid_format"
    default:
      return "schema_invalid"
  }
}

function flatten(i: ZIssue, base: Array<string | number | symbol>, out: ValidationIssue[]): void {
  const path = [...base, ...i.path]
  if (i.code === "invalid_union" && Array.isArray((i as { errors?: unknown }).errors) && !("note" in i && i.note)) {
    // Report the branch closest to matching (fewest issues).
    const branches = (i as unknown as { errors: ZIssue[][] }).errors
    const best = branches.reduce((a, b) => (b.length < a.length ? b : a), branches[0] ?? [])
    if (best.length) {
      for (const sub of best) flatten(sub, path, out)
      return
    }
  }
  if (i.code === "unrecognized_keys") {
    for (const k of i.keys) out.push(issue("schema", formatPath([...path, k]), "unknown_property", `Unknown property "${k}"`))
    return
  }
  const message = i.message
  out.push(issue("schema", formatPath(path), codeFor(i), message))
}

/** Check 1: the zod schema. Returns the parsed unit when valid. */
export function checkSchema(input: unknown): { issues: ValidationIssue[]; unit?: LufUnit } {
  const r = unitSchema.safeParse(input)
  if (r.success) return { issues: [], unit: r.data }
  const issues: ValidationIssue[] = []
  for (const i of r.error.issues) flatten(i, [], issues)
  return { issues }
}
