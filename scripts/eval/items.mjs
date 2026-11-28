/**
 * Evaluation of F06 (recall cards) and F07 (questions) on the golden
 * mini-courses (concept 9.1) against a REAL configured model. Runs the same
 * planning, prompts, code stages, repair round, grounding check, blind solve and
 * duplicate check as the generation job, in memory (nothing is written to the
 * database), and prints the 9.1 metrics per course: schema pass rate, validator
 * pass rate on the first try and after the repair round, blind-solve agreement,
 * grounding pass rate, duplicates dropped, level mix, tokens and latency, plus
 * the shape problems against the expected counts.
 *
 * It only runs when EVAL_AI=1 (it spends tokens). It needs the app's
 * environment (DATABASE_URL, the encryption key for stored provider keys, ...)
 * and the id of an existing user whose AI settings (tier mapping, BYOK keys) it
 * should use. The gateway's usage ledger records the calls as for any user.
 *
 *   EVAL_AI=1 EVAL_USER_ID=<user id> \
 *     NODE_OPTIONS=--conditions=react-server npx tsx scripts/eval/items.mjs
 *
 * Options (environment):
 *   EVAL_COURSES=economics,law      only these fields (match on the field name)
 *   EVAL_EMBED=1                    also run the embedding similarity part of the duplicate check
 *   EVAL_JSON=1                     print the raw metrics as JSON as well
 *
 * `NODE_OPTIONS=--conditions=react-server` makes `server-only` a no-op, as in the
 * `worker` npm script and scripts/eval/knowledge.mjs. On Windows set the variables
 * with `$env:NAME = "value"`.
 *
 * The same code path is covered by `src/lib/items/golden/eval.test.ts` with a
 * scripted model; this script is the part that needs a real one.
 */

if (process.env.EVAL_AI !== "1") {
  console.log("[eval:items] skipped: set EVAL_AI=1 (and EVAL_USER_ID) to run against the configured model.")
  process.exit(0)
}

const userId = process.env.EVAL_USER_ID
if (!userId) {
  console.error("[eval:items] EVAL_USER_ID is required: the id of a user whose AI settings should be used.")
  process.exit(1)
}

const { GOLDEN_COURSES } = await import("../../src/lib/knowledge/golden/index.ts")
const { evaluateItemsCourse, formatItemsEval } = await import("../../src/lib/items/golden/eval.ts")
const { generateRecallCards } = await import("../../src/lib/llm/functions/generate-recall-cards.ts")
const { generateQuestions } = await import("../../src/lib/llm/functions/generate-questions.ts")
const { gatewayGroundingChecker } = await import("../../src/lib/llm/functions/check-grounding.ts")
const { gatewayBlindSolver } = await import("../../src/lib/checks/blind-solve.ts")
const { functionAvailability, embed } = await import("../../src/lib/llm/gateway.ts")

for (const fn of ["F06", "F07"]) {
  const a = await functionAvailability(fn, userId)
  if (!a.available) {
    console.error(`[eval:items] ${fn} is not available for this user: ${a.error.message}`)
    process.exit(1)
  }
}

const only = (process.env.EVAL_COURSES ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)
const courses = GOLDEN_COURSES.filter((c) => only.length === 0 || only.some((o) => c.field.toLowerCase().includes(o)))

const embedder =
  process.env.EVAL_EMBED === "1"
    ? async (texts) => {
        const res = await embed(texts, { userId })
        return res.ok ? { vectors: res.embeddings, model: res.model } : null
      }
    : null

const results = []
for (const course of courses) {
  console.log(`[eval:items] ${course.field} ...`)
  // A fresh process means a fresh in-memory gateway cache, so every run asks the model again.
  results.push(
    await evaluateItemsCourse(
      course,
      { cards: generateRecallCards, questions: generateQuestions, checker: gatewayGroundingChecker, solver: gatewayBlindSolver({ bypassCache: true }), embed: embedder },
      { userId, language: course.language }
    )
  )
}

console.log("")
console.log(formatItemsEval(results))
if (process.env.EVAL_JSON === "1") console.log("\n" + JSON.stringify(results, null, 2))
process.exit(results.some((r) => r.errors.length > 0 || r.shapeProblems.length > 0) ? 2 : 0)
