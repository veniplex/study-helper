import { CLOSED_BLOCK_TYPES, DISPLAY_BLOCK_TYPES, DYNAMIC_BLOCK_TYPES, LIMITS, OPEN_BLOCK_TYPES } from "./limits"
import type { BlockType, ClosedBlock, InputBlock, LufBlock, LufUnit, OpenBlock, StepperInputBlock } from "./types"

export const isClosedBlock = (b: { type: string }): b is ClosedBlock => (CLOSED_BLOCK_TYPES as readonly string[]).includes(b.type)
export const isOpenBlock = (b: { type: string }): b is OpenBlock => (OPEN_BLOCK_TYPES as readonly string[]).includes(b.type)
export const isInputBlock = (b: { type: string }): b is InputBlock => isClosedBlock(b) || isOpenBlock(b)
export const isDisplayBlock = (b: { type: string }): boolean => (DISPLAY_BLOCK_TYPES as readonly string[]).includes(b.type)
export const isDynamicBlock = (b: { type: string }): boolean => (DYNAMIC_BLOCK_TYPES as readonly string[]).includes(b.type)

/**
 * Whether the block counts for the score and the schedule. Default is true for every input block except
 * `self_explain` (spec 6.3), which defaults to false.
 */
export function isScored(b: InputBlock): boolean {
  return b.scored ?? b.type !== "self_explain"
}
export const pointsOf = (b: InputBlock): number => b.points ?? LIMITS.defaultPoints
/** Open blocks are graded once; there is no retry. */
export const maxAttemptsOf = (b: InputBlock): number => (isOpenBlock(b) ? 1 : (b.max_attempts ?? LIMITS.defaultAttempts))

/** Maximum score of a block: its points for closed blocks, the rubric total for open blocks. */
export function maxScoreOf(b: InputBlock): number {
  return isOpenBlock(b) ? b.rubric.reduce((s, c) => s + c.points, 0) : pointsOf(b)
}

export interface BlockLocation {
  block: LufBlock | StepperInputBlock
  /** JSON-path style, such as `steps[1].blocks[0]` or `steps[0].blocks[2].blocks[1]`. */
  path: string
  stepIndex: number
  /** True for blocks inside `reveal.blocks` or `stepper.steps[].input`. */
  nested: boolean
}

/** Every block of the unit including nested ones (reveal content, stepper inputs), in document order. */
export function walkBlocks(unit: LufUnit): BlockLocation[] {
  const out: BlockLocation[] = []
  unit.steps.forEach((step, si) => {
    step.blocks.forEach((b, bi) => {
      const path = `steps[${si}].blocks[${bi}]`
      out.push({ block: b, path, stepIndex: si, nested: false })
      if (b.type === "reveal") {
        b.blocks.forEach((nb, ni) => out.push({ block: nb, path: `${path}.blocks[${ni}]`, stepIndex: si, nested: true }))
      } else if (b.type === "stepper") {
        b.steps.forEach((st, ti) => {
          if ("input" in st) out.push({ block: st.input, path: `${path}.steps[${ti}].input`, stepIndex: si, nested: true })
        })
      }
    })
  })
  return out
}

export function blockTypeOf(b: { type: string }): BlockType {
  return b.type as BlockType
}
