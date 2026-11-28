import "server-only"
import { createHash } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { db } from "@/db"
import { outlineTopic, studyModule } from "@/db/schema"
import {
  gatewayGroundingChecker,
  skipGroundingChecker,
  type GroundingChecker,
} from "@/lib/llm/functions/check-grounding"
import { extractKnowledgeElements } from "@/lib/llm/functions/extract-knowledge-elements"
import { loadPrompt } from "@/lib/llm/prompts"
import { inSmallModelMode } from "@/lib/llm/tiers"
import type { GatewayError } from "@/lib/llm/types"
import { getTopicChunks } from "@/lib/retrieval"
import { gatewayEmbedder, syncTopicElements, type EmbedTextsFn, type SyncReport } from "./elements"
import type { FunctionContext, PromptChunk } from "./types"

export type ExtractDeps = {
  /** Grounding check; default: tier S through the gateway, skipped in small-model mode. */
  checker?: GroundingChecker
  /** Embeddings for the duplicate check; default: the gateway's embedding model. */
  embed?: EmbedTextsFn | null
  smallModelMode?: () => Promise<boolean>
}

export type TopicExtractResult =
  | { state: "skipped"; reason: "no_chunks" | "not_active" | "unchanged" | "gone" }
  | { state: "done"; report: SyncReport; fingerprint: string; screenedOut: number; recited: number; windows: number }

/** What F03 for a topic depends on: the chunks, the prompt versions and whether the grounding check runs. */
export function topicFingerprint(
  chunks: Pick<PromptChunk, "id" | "text">[],
  parts: { extractVersion: string; groundingVersion: string | null; language: string }
): string {
  const h = createHash("sha256")
  for (const c of chunks) h.update(`${c.id}:${createHash("sha256").update(c.text).digest("hex")}|`)
  h.update(`F03@${parts.extractVersion}|check@${parts.groundingVersion ?? "off"}|${parts.language}`)
  return h.digest("hex")
}

/**
 * F03 for one topic, end to end: its chunks, extraction, validation and the
 * idempotent sync into `knowledge_element`. Skips a topic whose input did not
 * change since the last successful run (`force` overrides) and topics the learner
 * marked as not relevant or deleted.
 */
export async function runExtractElements(
  args: { userId: string; moduleId: string; topicId: string; force?: boolean },
  ctx: FunctionContext,
  deps: ExtractDeps = {}
): Promise<{ ok: true; value: TopicExtractResult } | { ok: false; error: GatewayError }> {
  const { userId, moduleId, topicId } = args
  const topic = await db.query.outlineTopic.findFirst({
    where: and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId), eq(outlineTopic.moduleId, moduleId)),
  })
  if (!topic) return { ok: true, value: { state: "skipped", reason: "gone" } }
  if (topic.learnerState !== "active" || topic.mergedIntoId) {
    return { ok: true, value: { state: "skipped", reason: "not_active" } }
  }
  const rows = await getTopicChunks(userId, topicId)
  if (rows.length === 0) return { ok: true, value: { state: "skipped", reason: "no_chunks" } }
  const chunks: PromptChunk[] = rows.map((c) => ({
    id: c.chunkId,
    text: c.text,
    materialId: c.materialId,
    materialName: c.materialName,
    locator: c.locator,
    headingPath: c.headingPath,
  }))

  const course = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { profile: true, language: true },
  })
  const small = await (deps.smallModelMode ?? inSmallModelMode)()
  const checker = deps.checker ?? (small ? skipGroundingChecker : gatewayGroundingChecker)
  const checkerOn = checker !== skipGroundingChecker
  const [f03, grounding] = await Promise.all([loadPrompt("F03"), loadPrompt("_checks/grounding")])
  const fingerprint = topicFingerprint(chunks, {
    extractVersion: f03.version,
    groundingVersion: checkerOn ? grounding.version : null,
    language: course?.language ?? "",
  })
  if (!args.force && topic.elementsFingerprint === fingerprint) {
    return { ok: true, value: { state: "skipped", reason: "unchanged" } }
  }

  const fctx: FunctionContext = { ...ctx, userId, moduleId, language: course?.language ?? undefined }
  const out = await extractKnowledgeElements(
    { topic: { id: topic.id, title: topic.title, summary: topic.summary }, chunks, profile: course?.profile ?? null },
    fctx
  )
  if (!out.ok) return { ok: false, error: out.error }
  const result = out.envelope.result

  const synced = await syncTopicElements({
    userId,
    moduleId,
    topicId,
    chunks,
    candidates: result.elements,
    screenedOut: result.rejected,
    promptVersion: `F03@${out.envelope.prompt_version}`,
    checker,
    embed: deps.embed === undefined ? gatewayEmbedder(fctx) : deps.embed,
    ctx: fctx,
  })
  if (!synced.ok) return { ok: false, error: synced.error }

  await db.update(outlineTopic).set({ elementsFingerprint: fingerprint }).where(eq(outlineTopic.id, topicId))
  return {
    ok: true,
    value: {
      state: "done",
      report: synced.report,
      fingerprint,
      screenedOut: result.rejected.length,
      recited: result.recited,
      windows: result.windows,
    },
  }
}
