import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

/**
 * Prompt files (spec 8.3): one folder per function under `prompts/`:
 *
 *   prompts/_shared/system-preamble.md   shared role/untrusted-data/language rules
 *   prompts/_shared/version
 *   prompts/<Fxx>/system.md              function-specific system part
 *   prompts/<Fxx>/task.md                the task message template
 *   prompts/<Fxx>/schema.json            optional JSON Schema (when not defined in code)
 *   prompts/<Fxx>/examples/*             optional few-shot examples
 *   prompts/<Fxx>/version                integer-like version, bumped on every change
 *
 * Templates use `{{placeholder}}` only. Where the files live at runtime:
 * `PROMPTS_DIR`, else `<cwd>/prompts` (repo root in dev and for the worker,
 * `/app/prompts` in the Docker image — the Dockerfile must copy the folder).
 */

export class PromptError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PromptError"
  }
}

export type PromptExample = { name: string; content: string }

export type LoadedPrompt = {
  functionId: string
  version: string
  system: string
  task: string
  schema?: Record<string, unknown>
  examples: PromptExample[]
}

export type SharedPreamble = { version: string; text: string }

const cache = new Map<string, unknown>()

export function clearPromptCache(): void {
  cache.clear()
}

/** Candidate roots, first existing wins. */
function promptsRoot(): string {
  const candidates = [
    process.env.PROMPTS_DIR,
    path.join(process.cwd(), "prompts"),
    path.join("/app", "prompts"),
  ].filter((c): c is string => Boolean(c))
  const found = candidates.find((c) => existsSync(path.join(c, "_shared")))
  if (!found) {
    throw new PromptError(
      `prompts directory not found (looked in: ${candidates.join(", ")}). Set PROMPTS_DIR or ship the prompts/ folder next to the server.`
    )
  }
  return found
}

const cachingEnabled = () => process.env.NODE_ENV === "production"

async function readText(file: string): Promise<string> {
  try {
    return (await readFile(file, "utf8")).replace(/^﻿/, "").replace(/\r\n/g, "\n")
  } catch {
    throw new PromptError(`missing prompt file: ${file}`)
  }
}

function parseVersion(raw: string, where: string): string {
  const version = raw.trim()
  if (!/^[0-9A-Za-z._-]+$/.test(version)) throw new PromptError(`invalid prompt version in ${where}`)
  return version
}

/**
 * `F02`, a sub-prompt of a function (`F02/reduce`) or a shared check
 * (`_checks/grounding`): folders under `prompts/`.
 */
const ID_PATTERN = /^(F\d{2}(\/[a-z][a-z-]*)?|_checks\/[a-z][a-z-]*)$/

export async function loadPrompt(functionId: string): Promise<LoadedPrompt> {
  if (!ID_PATTERN.test(functionId)) throw new PromptError(`invalid function id: ${functionId}`)
  const hit = cache.get(functionId) as LoadedPrompt | undefined
  if (hit && cachingEnabled()) return hit

  const dir = path.join(promptsRoot(), functionId)
  const [version, system, task] = await Promise.all([
    readText(path.join(dir, "version")),
    readText(path.join(dir, "system.md")),
    readText(path.join(dir, "task.md")),
  ])
  let schema: Record<string, unknown> | undefined
  if (existsSync(path.join(dir, "schema.json"))) {
    try {
      schema = JSON.parse(await readText(path.join(dir, "schema.json"))) as Record<string, unknown>
    } catch {
      throw new PromptError(`${functionId}/schema.json is not valid JSON`)
    }
  }
  const examples: PromptExample[] = []
  const exDir = path.join(dir, "examples")
  if (existsSync(exDir)) {
    for (const name of (await readdir(exDir)).sort()) {
      examples.push({ name, content: await readText(path.join(exDir, name)) })
    }
  }
  const loaded: LoadedPrompt = {
    functionId,
    version: parseVersion(version, `${functionId}/version`),
    system: system.trim(),
    task: task.trim(),
    schema,
    examples,
  }
  cache.set(functionId, loaded)
  return loaded
}

export async function loadSharedPreamble(): Promise<SharedPreamble> {
  const hit = cache.get("_shared") as SharedPreamble | undefined
  if (hit && cachingEnabled()) return hit
  const dir = path.join(promptsRoot(), "_shared")
  const loaded: SharedPreamble = {
    version: parseVersion(await readText(path.join(dir, "version")), "_shared/version"),
    text: (await readText(path.join(dir, "system-preamble.md"))).trim(),
  }
  cache.set("_shared", loaded)
  return loaded
}

// ---- Templating ---------------------------------------------------------------

export type TemplateVars = Record<string, string | number | boolean | null | undefined>

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g

/**
 * Replaces `{{name}}` in one pass (substituted values are never re-scanned, so
 * data containing `{{x}}` stays literal). A placeholder without a value throws:
 * a silently empty slot in a prompt is a bug, not a default.
 */
export function renderTemplate(template: string, vars: TemplateVars): string {
  return template.replace(PLACEHOLDER, (_m, name: string) => {
    const value = vars[name]
    if (value === undefined || value === null) {
      throw new PromptError(`missing value for placeholder {{${name}}}`)
    }
    return String(value)
  })
}

/** Placeholders a template uses, for tests and lint-style checks. */
export function templatePlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]!))]
}

// ---- Composition ----------------------------------------------------------------

/** Output-language rule (principle 8). `language` is a BCP-47/ISO code or undefined. */
export function languageRule(language?: string): string {
  return language
    ? `Write all free-text output in the language "${language}" (ISO code). Keep identifiers, enum values and JSON keys exactly as the schema defines them.`
    : "Write all free-text output in the language of the learner's material. If the material mixes languages, use the dominant one. Keep identifiers, enum values and JSON keys exactly as the schema defines them."
}

export type ComposedPrompt = {
  functionId: string
  version: string
  sharedVersion: string
  system: string
  task: string
}

/**
 * Builds the system text (shared preamble + function system part) and the task
 * message for one call. `nonce` is the data wrapper's nonce (untrusted.ts).
 */
export async function composePrompt(
  functionId: string,
  opts: { nonce: string; language?: string; vars?: TemplateVars }
): Promise<ComposedPrompt> {
  const [prompt, preamble] = await Promise.all([loadPrompt(functionId), loadSharedPreamble()])
  const vars: TemplateVars = { ...opts.vars, data_nonce: opts.nonce, language_rule: languageRule(opts.language) }
  return {
    functionId,
    version: prompt.version,
    sharedVersion: preamble.version,
    system: `${renderTemplate(preamble.text, vars)}\n\n${renderTemplate(prompt.system, vars)}`,
    task: renderTemplate(prompt.task, vars),
  }
}
