/**
 * Evaluation of F02 (topic map) and F03 (knowledge elements) on the golden
 * mini-courses (concept 9.1) against a REAL configured model. Prints the
 * 9.1 metrics per course: schema pass rate (with and without repair), topics
 * found vs expected, share of elements that pass the code screen and the
 * grounding check, elements per topic, tokens and latency.
 *
 * It only runs when EVAL_AI=1 (it spends tokens). It needs the app's
 * environment (DATABASE_URL, the encryption key for stored provider keys, ...)
 * and the id of an existing user whose AI settings (tier mapping, BYOK keys) it
 * should use. Nothing is written to the knowledge tables; the gateway's usage
 * ledger records the calls as for any user.
 *
 *   EVAL_AI=1 EVAL_USER_ID=<user id> \
 *     NODE_OPTIONS=--conditions=react-server npx tsx scripts/eval/knowledge.mjs
 *
 * Options (environment):
 *   EVAL_COURSES=economics,law      only these fields (match on the field name)
 *   EVAL_JSON=1                     print the raw metrics as JSON as well
 *
 * `NODE_OPTIONS=--conditions=react-server` makes `server-only` a no-op, as in the
 * `worker` npm script. On Windows set the variables with `$env:NAME = "value"`.
 *
 * The same code path is covered by `src/lib/knowledge/golden/eval.test.ts` with a
 * scripted model; this script is the part that needs a real one.
 */

if (process.env.EVAL_AI !== "1") {
  console.log("[eval:knowledge] skipped: set EVAL_AI=1 (and EVAL_USER_ID) to run against the configured model.")
  process.exit(0)
}

const userId = process.env.EVAL_USER_ID
if (!userId) {
  console.error("[eval:knowledge] EVAL_USER_ID is required: the id of a user whose AI settings should be used.")
  process.exit(1)
}

const { GOLDEN_COURSES } = await import("../../src/lib/knowledge/golden/index.ts")
const { evaluateCourse, formatEval } = await import("../../src/lib/knowledge/golden/eval.ts")
const { buildTopicMap } = await import("../../src/lib/llm/functions/build-topic-map.ts")
const { extractKnowledgeElements } = await import("../../src/lib/llm/functions/extract-knowledge-elements.ts")
const { gatewayGroundingChecker } = await import("../../src/lib/llm/functions/check-grounding.ts")
const { functionAvailability } = await import("../../src/lib/llm/gateway.ts")

for (const fn of ["F02", "F03"]) {
  const a = await functionAvailability(fn, userId)
  if (!a.available) {
    console.error(`[eval:knowledge] ${fn} is not available for this user: ${a.error.message}`)
    process.exit(1)
  }
}

const only = (process.env.EVAL_COURSES ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)
const courses = GOLDEN_COURSES.filter((c) => only.length === 0 || only.some((o) => c.field.toLowerCase().includes(o)))

const results = []
for (const course of courses) {
  console.log(`[eval:knowledge] ${course.field} ...`)
  // `cache: bypass` is not needed: each golden course is evaluated once per run and the
  // gateway's cache is in-process, so a repeat run in a new process hits the model again.
  results.push(
    await evaluateCourse(
      course,
      { buildTopicMap, extractKnowledgeElements, checker: gatewayGroundingChecker },
      { userId, language: course.language }
    )
  )
}

console.log("")
console.log(formatEval(results))
if (process.env.EVAL_JSON === "1") console.log("\n" + JSON.stringify(results, null, 2))
process.exit(results.some((r) => r.errors.length > 0) ? 2 : 0)
