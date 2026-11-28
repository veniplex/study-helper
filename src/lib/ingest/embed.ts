import "server-only"
import { embedMany } from "ai"
import { getEmbeddingModel } from "@/lib/ai/registry"
import { recordAiAudit, runAi } from "@/lib/ai/run"
import type { Chunk } from "./types"

/** Embeds a batch of texts; the one seam tests replace with a fake. */
export type EmbedFn = (
  values: string[]
) => Promise<{ embeddings: number[][]; inputTokens: number }>

/** How many chunks go into one provider call. */
export const EMBED_BATCH = 96

/**
 * The text that is embedded for a chunk: document context, heading trail and the
 * chunk itself. The stored `content` stays the raw chunk.
 */
export function embedInputFor(chunk: Pick<Chunk, "content" | "headingPath">, contextHeader: string): string {
  const head = [contextHeader, chunk.headingPath.join(" > ")].filter(Boolean).join("\n")
  return head ? `${head}\n\n${chunk.content}` : chunk.content
}

/**
 * The production embedding path: the user's configured embedding model through
 * `runAi`, so every call lands in the usage ledger like any other AI call
 * (audit is written once per material by `recordEmbeddingAudit`).
 */
export async function defaultEmbedFn(
  userId: string,
  materialId: string,
  embeddingRef: string
): Promise<EmbedFn> {
  const model = await getEmbeddingModel(embeddingRef, userId)
  return async (values) => {
    const { embeddings, aiUsage } = await runAi(
      {
        userId,
        model: embeddingRef,
        feature: "embedding",
        operation: "ai_embed",
        entityType: "material",
        entityId: materialId,
        audit: false,
      },
      () => embedMany({ model, values })
    )
    return { embeddings, inputTokens: aiUsage.inputTokens }
  }
}

export async function recordEmbeddingAudit(
  userId: string,
  materialId: string,
  embeddingRef: string,
  itemCount: number,
  inputTokens: number
): Promise<void> {
  if (itemCount === 0) return
  await recordAiAudit(
    {
      userId,
      model: embeddingRef,
      feature: "embedding",
      operation: "ai_embed",
      entityType: "material",
      entityId: materialId,
      itemCount,
    },
    { inputTokens, outputTokens: 0, totalTokens: inputTokens }
  )
}
