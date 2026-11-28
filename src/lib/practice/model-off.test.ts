import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

/**
 * Hard rule 3 (concept section 2): reviews, the plan and deterministic grading
 * must keep working with the model switched off. Nothing in the practice
 * model, the migration job or its entry points may import the LLM gateway or
 * an AI SDK.
 */
const ROOT = path.resolve(__dirname, "../../..")
const PATHS = [
  "src/lib/practice",
  "src/lib/migrate-v2",
  "src/lib/jobs/v2-migration.ts",
  "src/app/[locale]/(app)/practice-actions.ts",
  "src/app/api/today/route.ts",
]
const FORBIDDEN = [/from ["']@\/lib\/llm/, /from ["']@\/lib\/ai\//, /from ["']ai["']/, /from ["']@ai-sdk\//, /from ["']openai["']/, /from ["']@anthropic-ai\//, /import\(["']@\/lib\/(llm|ai)\//]

function files(p: string): string[] {
  const abs = path.join(ROOT, p)
  if (statSync(abs).isFile()) return [abs]
  return readdirSync(abs).flatMap((f) => files(path.join(p, f)))
}

describe("model-off rule", () => {
  it("no AI import in the practice/migration paths", () => {
    const offenders: string[] = []
    for (const f of PATHS.flatMap(files)) {
      if (f.endsWith(".test.ts")) continue
      const src = readFileSync(f, "utf8")
      for (const re of FORBIDDEN) if (re.test(src)) offenders.push(`${path.relative(ROOT, f)} ~ ${re}`)
    }
    expect(offenders).toEqual([])
  })
})
