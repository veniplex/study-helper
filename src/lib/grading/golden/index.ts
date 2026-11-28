import { computerScienceCase } from "./computer-science"
import { economicsCase } from "./economics"
import { lawCase } from "./law"
import type { GoldenCase } from "./types"

export { computerScienceCase, economicsCase, lawCase }
export const GOLDEN_GRADING_CASES: GoldenCase[] = [economicsCase, lawCase, computerScienceCase]
export * from "./types"
export * from "./eval"
export * from "./scripted"
