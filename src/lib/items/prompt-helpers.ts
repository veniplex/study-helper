import type { CourseProfile, ExamFormat } from "@/lib/model"
import type { LufSource } from "@/lib/luf"
import type { PromptChunk } from "@/lib/knowledge/types"
import type { LlmMessage } from "@/lib/llm/types"

/** Shared helpers of the item functions (F06, F07, F10, F11, F12): prompt blocks, chunk tags, repair messages. */

export type ExamInfo = { format?: ExamFormat | null; questionStyles?: string[]; aidsAllowed?: boolean | null }

const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max)

/** The "settings" block of the prompts; `(none)` when there is nothing to say. */
export function settingsBlock(profile: CourseProfile | null | undefined, exam?: ExamInfo | null): string {
  const parts = [
    profile?.notations?.length ? `Notations in use: ${profile.notations.join(", ")}${profile.notations.includes("latex") ? " (LaTeX is in use)" : ""}` : "",
    profile?.terminologyStrictness ? `Terminology strictness: ${profile.terminologyStrictness}` : "",
    profile?.answerConventions ? `Answer conventions: ${oneLine(profile.answerConventions, 300)}` : "",
    exam?.format ? `Exam format: ${exam.format}` : "",
    exam?.questionStyles?.length ? `Exam question styles to imitate: ${exam.questionStyles.map((s) => oneLine(s, 60)).join(", ")}` : "",
  ].filter(Boolean)
  return parts.join("\n") || "(none)"
}

/** Chunk tags C1..Cn in the order given; a call only ever cites the chunks it shows. */
export function tagChunks(chunks: PromptChunk[]): { tagged: { tag: string; chunk: PromptChunk }[]; byTag: Map<string, PromptChunk>; tagOf: Map<string, string> } {
  const tagged = chunks.map((chunk, i) => ({ tag: `C${i + 1}`, chunk }))
  return {
    tagged,
    byTag: new Map(tagged.map((t) => [t.tag, t.chunk])),
    tagOf: new Map(tagged.map((t) => [t.chunk.id, t.tag])),
  }
}

export function lufSource(chunk: PromptChunk): LufSource {
  return {
    chunk_id: chunk.id,
    material_id: chunk.materialId,
    ...(chunk.locator?.label ? { locator: chunk.locator.label.slice(0, 120) } : {}),
  }
}

/**
 * The chunk ids an item may cite and the ones it ends up with: the tags the model
 * named, intersected with the chunks of the item's own element(s); when none of
 * the named tags is usable, the element's own chunks (the statement was taken
 * from there) and `fallback` is true so the record can say so.
 */
export function resolveCitedChunks(
  tags: readonly string[] | undefined,
  byTag: ReadonlyMap<string, PromptChunk>,
  allowed: ReadonlySet<string>
): { chunkIds: string[]; fallback: boolean } {
  const ids: string[] = []
  for (const t of tags ?? []) {
    const c = byTag.get(String(t).trim())
    if (c && allowed.has(c.id) && !ids.includes(c.id)) ids.push(c.id)
  }
  if (ids.length > 0) return { chunkIds: ids, fallback: false }
  return { chunkIds: [...allowed], fallback: true }
}

/**
 * The repair conversation of the gateway (one more call with the errors), but
 * about validation failures the code found in otherwise well-formed output. The
 * model sees its own answer and what was wrong with which entry, and returns
 * only the corrected entries in the same shape.
 */
export function repairMessages(task: string, previousJson: unknown, failures: string[], shape: string): LlmMessage[] {
  return [
    { role: "user", content: task },
    { role: "assistant", content: JSON.stringify(previousJson) },
    {
      role: "user",
      content: `Some entries failed the checks:\n${failures.map((f) => `- ${f}`).join("\n")}\nReply again with ONLY the corrected versions of the failed entries, as a JSON object of the same shape (${shape}), using the same ${shape.includes("slot") ? "slot tags" : "element tags"}. Do not repeat entries that passed.`,
    },
  ]
}
