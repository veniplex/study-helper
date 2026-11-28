/**
 * Grading consistency of F13 (concept 9.1) against a REAL configured model:
 * runs the golden rubric+answer pairs of `src/lib/grading/golden/` (three
 * fields) through `gradeOpenAnswer` and reports, per field and overall,
 *   - agreement within one point with the human scores (target >= 85 %),
 *   - agreement per criterion status,
 *   - repeat-run stability (the same answer graded EVAL_REPEATS times gives the
 *     same score),
 *   - answers that ended in a self-grade offer (low confidence, unreliable
 *     evidence) instead of a score, and tokens.
 *
 * It only runs when EVAL_AI=1 (it spends tokens). It needs the app's
 * environment (DATABASE_URL, the encryption key for stored provider keys, ...)
 * and the id of an existing user whose AI settings (tier mapping, BYOK keys) it
 * should use. Nothing is written to the database (no attempts, no gradings); the
 * gateway's usage ledger records the calls as for any user. The gateway cache is
 * bypassed by the grading function itself (`cache: "off"`), so repeats are real
 * model calls.
 *
 *   EVAL_AI=1 EVAL_USER_ID=<user id> \
 *     NODE_OPTIONS=--conditions=react-server npx tsx scripts/eval/grading.mjs
 *
 * Options (environment):
 *   EVAL_FIELDS=law,economics   only these fields (match on the field name)
 *   EVAL_REPEATS=3              repeat runs per answer for the stability metric (default 3)
 *   EVAL_JSON=1                 print the raw metrics as JSON as well
 *
 * `NODE_OPTIONS=--conditions=react-server` makes `server-only` a no-op, as in the
 * `worker` npm script. On Windows set the variables with `$env:NAME = "value"`.
 *
 * The same code path is covered by `src/lib/grading/golden/golden.test.ts` with
 * scripted models; this script is the part that needs a real one. It exits with
 * status 3 when the agreement target is missed, 2 on errors.
 */

if (process.env.EVAL_AI !== "1") {
  console.log("[eval:grading] skipped: set EVAL_AI=1 (and EVAL_USER_ID) to run against the configured model.")
  process.exit(0)
}

const userId = process.env.EVAL_USER_ID
if (!userId) {
  console.error("[eval:grading] EVAL_USER_ID is required: the id of a user whose AI settings should be used.")
  process.exit(1)
}

const { GOLDEN_GRADING_CASES, evaluateGrading, formatGradingEval, AGREEMENT_TARGET } = await import(
  "../../src/lib/grading/golden/index.ts"
)
const { gradeOpenAnswer, getGradingCapability } = await import("../../src/lib/llm/functions/grade-open-answer.ts")

const capability = await getGradingCapability(userId)
if (capability.mode !== "ai") {
  console.error(`[eval:grading] open answers cannot be graded by a model for this user (${capability.reason}).`)
  process.exit(1)
}

const only = (process.env.EVAL_FIELDS ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)
const cases = GOLDEN_GRADING_CASES.filter((c) => only.length === 0 || only.some((o) => c.field.toLowerCase().includes(o)))
const repeats = Math.max(1, Number(process.env.EVAL_REPEATS ?? 3) || 3)

const errors = []
const grade = async (c, a) => {
  const out = await gradeOpenAnswer(
    {
      blockId: `eval-${a.id}`,
      blockType: c.blockType,
      prompt: c.prompt,
      rubric: c.rubric,
      answer: a.answer,
      chunks: c.chunks,
      profile: c.profile,
      ...(c.code ? { code: c.code } : {}),
    },
    { userId, force: true }
  )
  if (out.kind === "graded") {
    return { score: out.result.score, criteria: out.result.criteria, tokens: out.usage.totalTokens }
  }
  if (out.error) errors.push(`${a.id}: ${out.error.kind} ${out.error.message}`)
  return { score: null, tokens: out.usage.totalTokens }
}

console.log(`[eval:grading] ${cases.map((c) => c.field).join(", ")} x ${repeats} run(s) ...`)
const result = await evaluateGrading(cases, grade, { repeats })
console.log("")
console.log(formatGradingEval(result))
if (errors.length > 0) console.log(`\nerrors:\n${[...new Set(errors)].map((e) => `  ${e}`).join("\n")}`)
if (process.env.EVAL_JSON === "1") console.log("\n" + JSON.stringify(result, null, 2))
if (errors.length > 0) process.exit(2)
process.exit(result.withinOneRate >= AGREEMENT_TARGET ? 0 : 3)
