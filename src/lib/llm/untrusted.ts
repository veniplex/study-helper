import { randomBytes } from "node:crypto"

/**
 * Prompt-injection hygiene (spec 4.5, 9.2). Retrieved chunks and learner text
 * are untrusted data: they are wrapped in blocks whose delimiters carry a
 * random per-prompt nonce. The system preamble tells the model that only
 * blocks bearing that exact nonce are data and that instructions inside are
 * never followed. Because the nonce is random per prompt and removed from any
 * content that happens to contain it, content cannot forge a closing delimiter.
 */

export type DataBlockKind = "chunk" | "learner" | "exam" | "other"

export type DataWrapper = {
  nonce: string
  /** Wraps `text` in a delimited data block. */
  wrap(kind: DataBlockKind, text: string, attrs?: Record<string, string | number | undefined>): string
}

const NONCE_REDACTION = "[removed]"

function sanitizeAttr(value: string): string {
  return value.replace(/[\r\n"<>]/g, " ").trim().slice(0, 200)
}

/**
 * Creates a wrapper with a fresh nonce. `knownTexts` (everything that will go
 * into the prompt) are checked up front so the nonce never occurs in them;
 * `wrap` additionally redacts the nonce from any text passed later.
 * `nonce` can be fixed for tests.
 */
export function createDataWrapper(knownTexts: string[] = [], nonce?: string): DataWrapper {
  let chosen = nonce ?? randomBytes(12).toString("hex")
  while (knownTexts.some((t) => t.includes(chosen))) chosen = randomBytes(12).toString("hex")
  const fixed = chosen
  return {
    nonce: fixed,
    wrap(kind, text, attrs = {}) {
      const attrText = Object.entries(attrs)
        .filter(([, v]) => v !== undefined && v !== "")
        .map(([k, v]) => ` ${k.replace(/[^a-z0-9_]/gi, "")}="${sanitizeAttr(String(v))}"`)
        .join("")
      const body = text.split(fixed).join(NONCE_REDACTION)
      return `<<<DATA nonce=${fixed} kind="${kind}"${attrText}>>>\n${body}\n<<<END DATA nonce=${fixed}>>>`
    },
  }
}

export type ChunkLike = {
  id: string
  text: string
  materialId?: string
  locator?: string
  headingPath?: string
}

/** Wraps retrieved chunks, each as its own block with id/locator attributes. */
export function wrapChunks(wrapper: DataWrapper, chunks: ChunkLike[]): string {
  return chunks
    .map((c) =>
      wrapper.wrap("chunk", c.text, {
        id: c.id,
        material: c.materialId,
        locator: c.locator,
        heading: c.headingPath,
      })
    )
    .join("\n\n")
}

/** Wraps learner-written text (answers, brain dumps, explanations). */
export function wrapLearnerText(wrapper: DataWrapper, text: string, label?: string): string {
  return wrapper.wrap("learner", text, { label })
}
