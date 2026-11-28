import type { LufUnit } from "../types"
import { codeReviewUnit } from "./code-review"
import { contractUnit } from "./contract"
import { elasticityUnit } from "./elasticity"
import { gasLawUnit } from "./gas-law"
import { networkStackUnit } from "./network-stack"
import { productRuleUnit } from "./product-rule"
import { recursionUnit } from "./recursion"
import { subjunctiveUnit } from "./subjunctive"

export { codeReviewUnit, contractUnit, elasticityUnit, gasLawUnit, networkStackUnit, productRuleUnit, recursionUnit, subjunctiveUnit }

/** Golden examples. Together they use all 28 block types. */
export const GOLDEN_UNITS: ReadonlyArray<{ name: string; field: string; unit: LufUnit }> = [
  { name: "elasticity", field: "Economics", unit: elasticityUnit },
  { name: "recursion", field: "Computer science", unit: recursionUnit },
  { name: "subjunctive", field: "Languages", unit: subjunctiveUnit },
  { name: "contract", field: "Law", unit: contractUnit },
  { name: "network-stack", field: "Computer networks", unit: networkStackUnit },
  { name: "gas-law", field: "Physics", unit: gasLawUnit },
  { name: "product-rule", field: "Mathematics", unit: productRuleUnit },
  { name: "code-review", field: "Computer science", unit: codeReviewUnit },
]
