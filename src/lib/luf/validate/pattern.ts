import { isInputBlock, isScored, walkBlocks } from "../blocks"
import { PATTERNS, matchPatternSequence } from "../patterns"
import type { LufUnit } from "../types"
import { issue, type ValidationIssue } from "./issues"

const C = "pattern_rules" as const

/** Check 8: final check step with a scored block, step sequence and core blocks of the pattern. */
export function checkPatternRules(unit: LufUnit): ValidationIssue[] {
  const out: ValidationIssue[] = []
  const add = (path: string, code: string, message: string) => out.push(issue(C, path, code, message))

  const lastIdx = unit.steps.length - 1
  const last = unit.steps[lastIdx]
  if (!unit.steps.some((s) => s.kind === "check")) add("steps", "no_check_step", 'A unit needs a final step of kind "check"')
  else if (last?.kind !== "check") add(`steps[${lastIdx}].kind`, "final_step_not_check", 'The last step must be of kind "check"')
  if (last?.kind === "check" && !last.blocks.some((b) => isInputBlock(b) && isScored(b))) {
    add(`steps[${lastIdx}].blocks`, "no_scored_block", "The check step needs at least one scored block")
  }

  const seq = matchPatternSequence(unit.pattern, unit.steps.map((s) => s.kind))
  if (!seq.ok) add("steps", "pattern_sequence", `Step sequence does not fit pattern "${unit.pattern}": ${seq.reason}`)

  const core = PATTERNS[unit.pattern].coreBlocks
  if (!walkBlocks(unit).some((l) => (core as readonly string[]).includes(l.block.type))) {
    add("pattern", "pattern_core_block_missing", `Pattern "${unit.pattern}" needs at least one of: ${core.join(", ")}`)
  }
  return out
}
