import "server-only"
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm"
import { db } from "@/db"
import { aiJob, attempt, item, itemElement, knowledgeElement, material, outlineTopic, unit } from "@/db/schema"
import {
  diagnoseMistakes,
  MAX_DIAGNOSED_ATTEMPTS,
  type DiagnosisResult,
  type Misconception,
  type MistakeCause,
  type RemedialRequest,
} from "@/lib/llm/functions/diagnose-mistakes"
import type { GatewayError } from "@/lib/llm/types"
import { walkBlocks, type LufUnit } from "@/lib/luf"
import type { QuestionPayload } from "@/lib/model"
import { loadProfile } from "./context"
import { blockPrompt, describeAnswer, describeKey } from "./describe"

/**
 * Mistake list and diagnosis (F18, spec 7.4: "wrong answers go to the mistake
 * list with block id, answer and the misconception from F18 once diagnosed").
 *
 * A wrong attempt is a graded attempt on an item or unit block that earned less
 * than half of its points (the `again` zone of 7.4). Diagnoses are kept as
 * completed `ai_job` rows (function F18, `input_ref` = the topic, the diagnosis
 * in `input_ref.params.diagnosis`): no schema change was possible, and the
 * job table is already the audit of every AI function run. A stored diagnosis
 * is reused while the topic's wrong attempts are the same set.
 */

export const WRONG_BELOW = 0.5

export type MistakeScope = { topicId: string } | { moduleId: string }

type AttemptRow = typeof attempt.$inferSelect

async function elementIdsOf(userId: string, scope: MistakeScope): Promise<string[]> {
  const where =
    "topicId" in scope
      ? and(eq(knowledgeElement.userId, userId), eq(knowledgeElement.topicId, scope.topicId))
      : and(eq(knowledgeElement.userId, userId), eq(knowledgeElement.moduleId, scope.moduleId))
  return (await db.select({ id: knowledgeElement.id }).from(knowledgeElement).where(where)).map((r) => r.id)
}

/** Newest wrong attempts of the scope (a topic or a course). */
export async function wrongAttempts(userId: string, scope: MistakeScope, limit = MAX_DIAGNOSED_ATTEMPTS): Promise<AttemptRow[]> {
  const ids = await elementIdsOf(userId, scope)
  if (ids.length === 0) return []
  const list = sql.join(ids.map((i) => sql`${i}`), sql`, `)
  return db
    .select()
    .from(attempt)
    .where(
      and(
        eq(attempt.userId, userId),
        inArray(attempt.ownerType, ["item", "unit"]),
        isNotNull(attempt.score),
        sql`${attempt.maxScore} > 0 AND ${attempt.score} < ${attempt.maxScore} * ${WRONG_BELOW}`,
        sql`NOT (${attempt.ownerType} = 'unit' AND ${attempt.blockId} IS NULL)`,
        or(
          inArray(attempt.knowledgeElementId, ids),
          sql`EXISTS (SELECT 1 FROM ${itemElement} ie WHERE ie.knowledge_element_id IN (${list}) AND (
            (${attempt.ownerType} = 'item' AND ie.item_id = ${attempt.ownerId}) OR
            (${attempt.ownerType} = 'unit' AND ie.unit_id = ${attempt.ownerId} AND ie.block_id = ${attempt.blockId})))`
        )
      )
    )
    .orderBy(desc(attempt.attemptedAt), desc(attempt.id))
    .limit(limit)
}

type BlockInfo = {
  blockType: string
  prompt: string
  key: string
  sources: { chunk_id: string; material_id: string; locator?: string }[]
  elementIds: string[]
}

async function blockInfos(userId: string, rows: AttemptRow[]): Promise<Map<string, BlockInfo>> {
  const itemIds = [...new Set(rows.filter((r) => r.ownerType === "item").map((r) => r.ownerId))]
  const unitIds = [...new Set(rows.filter((r) => r.ownerType === "unit").map((r) => r.ownerId))]
  const items = itemIds.length ? await db.select().from(item).where(and(eq(item.userId, userId), inArray(item.id, itemIds))) : []
  const units = unitIds.length ? await db.select().from(unit).where(and(eq(unit.userId, userId), inArray(unit.id, unitIds))) : []
  const links = await db
    .select()
    .from(itemElement)
    .where(or(itemIds.length ? inArray(itemElement.itemId, itemIds) : undefined, unitIds.length ? inArray(itemElement.unitId, unitIds) : undefined))
  const itemById = new Map(items.map((i) => [i.id, i]))
  const unitById = new Map(units.map((u) => [u.id, u]))
  const out = new Map<string, BlockInfo>()
  for (const r of rows) {
    let block: Record<string, unknown> | undefined
    let elementIds: string[] = []
    if (r.ownerType === "item") {
      const i = itemById.get(r.ownerId)
      block = i && i.kind === "question" ? ((i.payload as QuestionPayload).block as Record<string, unknown>) : undefined
      elementIds = links.filter((l) => l.itemId === r.ownerId).map((l) => l.knowledgeElementId)
    } else {
      const u = unitById.get(r.ownerId)
      if (u?.luf) block = walkBlocks(u.luf as unknown as LufUnit).find((l) => l.block.id === r.blockId)?.block as Record<string, unknown> | undefined
      elementIds = links.filter((l) => l.unitId === r.ownerId && l.blockId === r.blockId).map((l) => l.knowledgeElementId)
    }
    if (!block) continue
    if (elementIds.length === 0 && r.knowledgeElementId) elementIds = [r.knowledgeElementId]
    out.set(r.id, {
      blockType: String(block.type ?? "block"),
      prompt: blockPrompt(block),
      key: describeKey(block),
      sources: Array.isArray(block.sources) ? (block.sources as BlockInfo["sources"]) : [],
      elementIds: [...new Set(elementIds)].sort(),
    })
  }
  return out
}

// ---- Stored diagnoses -----------------------------------------------------------------

export type StoredDiagnosis = {
  jobId: string
  diagnosedAt: Date
  signature: string
  diagnosis: DiagnosisResult
}

const signatureOf = (ids: string[]) => [...ids].sort().join(",")

function toStored(row: typeof aiJob.$inferSelect): StoredDiagnosis | null {
  const params = row.inputRef.params as { diagnosis?: DiagnosisResult; signature?: string } | undefined
  if (!params?.diagnosis) return null
  return { jobId: row.id, diagnosedAt: row.finishedAt ?? row.createdAt, signature: params.signature ?? "", diagnosis: params.diagnosis }
}

async function storedDiagnoses(userId: string, scope: MistakeScope): Promise<StoredDiagnosis[]> {
  const where =
    "topicId" in scope
      ? sql`${aiJob.inputRef}->'ids'->>0 = ${scope.topicId}`
      : eq(aiJob.moduleId, scope.moduleId)
  const rows = await db
    .select()
    .from(aiJob)
    .where(and(eq(aiJob.userId, userId), eq(aiJob.function, "F18"), eq(aiJob.status, "completed"), sql`${aiJob.inputRef}->>'kind' = 'topic'`, where))
    .orderBy(desc(aiJob.createdAt))
    .limit(50)
  return rows.map(toStored).filter((s): s is StoredDiagnosis => s !== null)
}

// ---- Diagnose ---------------------------------------------------------------------------

export type DiagnoseTopicResult =
  | { ok: true; empty: true }
  | { ok: true; empty: false; cached: boolean; diagnosis: DiagnosisResult; diagnosedAt: string; jobId: string }
  | { ok: false; error: GatewayError }

export type DiagnoseTopicOptions = {
  force?: boolean
  diagnose?: typeof diagnoseMistakes
}

/** Null for an unknown topic or one of another user. */
export async function diagnoseTopic(userId: string, topicId: string, opts: DiagnoseTopicOptions = {}): Promise<DiagnoseTopicResult | null> {
  const [topic] = await db
    .select({ id: outlineTopic.id, title: outlineTopic.title, moduleId: outlineTopic.moduleId })
    .from(outlineTopic)
    .where(and(eq(outlineTopic.id, topicId), eq(outlineTopic.userId, userId)))
  if (!topic) return null
  const rows = await wrongAttempts(userId, { topicId })
  if (rows.length === 0) return { ok: true, empty: true }
  const signature = signatureOf(rows.map((r) => r.id))

  if (!opts.force) {
    const [latest] = await storedDiagnoses(userId, { topicId })
    if (latest && latest.signature === signature) {
      return { ok: true, empty: false, cached: true, diagnosis: latest.diagnosis, diagnosedAt: latest.diagnosedAt.toISOString(), jobId: latest.jobId }
    }
  }

  const infos = await blockInfos(userId, rows)
  const elements = await db
    .select({ id: knowledgeElement.id, title: knowledgeElement.title })
    .from(knowledgeElement)
    .where(and(eq(knowledgeElement.userId, userId), eq(knowledgeElement.topicId, topicId)))
    .orderBy(knowledgeElement.title)
  const profile = await loadProfile(topic.moduleId)
  const run = opts.diagnose ?? diagnoseMistakes
  const out = await run(
    {
      topicId,
      topicTitle: topic.title,
      elements,
      profile,
      attempts: rows.flatMap((r) => {
        const info = infos.get(r.id)
        return info
          ? [{ attemptId: r.id, blockType: info.blockType, question: info.prompt, learnerAnswer: describeAnswer(r.answer), key: info.key, elementIds: info.elementIds }]
          : []
      }),
    },
    { userId, moduleId: topic.moduleId }
  )
  if (!out.ok) return { ok: false, error: out.error }

  const now = new Date()
  const [job] = await db
    .insert(aiJob)
    .values({
      userId,
      moduleId: topic.moduleId,
      function: "F18",
      inputRef: {
        kind: "topic",
        ids: [topicId],
        params: { handler: "diagnose-mistakes", signature, attemptIds: rows.map((r) => r.id), diagnosis: out.envelope.result },
      },
      status: "completed",
      progress: { done: 1, total: 1, stage: "done" },
      usage: { inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, calls: out.usage.calls },
      promptVersion: `F18@${out.envelope.prompt_version}`,
      model: out.envelope.usage.model,
      startedAt: now,
      finishedAt: now,
    })
    .returning({ id: aiJob.id })
  return { ok: true, empty: false, cached: false, diagnosis: out.envelope.result, diagnosedAt: now.toISOString(), jobId: job!.id }
}

// ---- Mistake list -------------------------------------------------------------------------

export type MistakeSource = { chunkId: string; materialId: string; materialName: string | null; locator: string | null }

export type MistakeEntry = {
  attemptId: string
  ownerType: "item" | "unit"
  ownerId: string
  blockId: string | null
  blockType: string
  /** The question. */
  prompt: string
  /** What the learner answered. */
  answer: string
  /** What a correct answer looks like. */
  key: string
  score: number
  maxScore: number
  attemptedAt: string
  elementIds: string[]
  sources: MistakeSource[]
}

export type MistakeGroup = {
  /** Null for mistakes no diagnosis explains (yet). */
  misconception: Pick<Misconception, "title" | "cause" | "explanation" | "remedyFocus"> | null
  cause: MistakeCause | null
  attempts: MistakeEntry[]
}

export type MistakeList = {
  total: number
  groups: MistakeGroup[]
  /** When the newest diagnosis behind the groups was made. */
  diagnosedAt: string | null
  /** From the newest diagnosis, for its top cause only. */
  remedialRequest: RemedialRequest | null
}

/** Wrong attempts grouped by diagnosed misconception, with block, answer and sources. */
export async function listMistakes(userId: string, scope: MistakeScope, opts: { limit?: number } = {}): Promise<MistakeList> {
  const rows = await wrongAttempts(userId, scope, opts.limit ?? 50)
  if (rows.length === 0) return { total: 0, groups: [], diagnosedAt: null, remedialRequest: null }
  const infos = await blockInfos(userId, rows)
  const materialIds = [...new Set([...infos.values()].flatMap((i) => i.sources.map((s) => s.material_id)))]
  const names = materialIds.length
    ? new Map((await db.select({ id: material.id, name: material.name }).from(material).where(and(eq(material.userId, userId), inArray(material.id, materialIds)))).map((m) => [m.id, m.name]))
    : new Map<string, string>()

  const entries = new Map<string, MistakeEntry>()
  for (const r of rows) {
    const info = infos.get(r.id)
    if (!info) continue
    entries.set(r.id, {
      attemptId: r.id,
      ownerType: r.ownerType as "item" | "unit",
      ownerId: r.ownerId,
      blockId: r.blockId,
      blockType: info.blockType,
      prompt: info.prompt,
      answer: describeAnswer(r.answer),
      key: info.key,
      score: r.score!,
      maxScore: r.maxScore!,
      attemptedAt: r.attemptedAt.toISOString(),
      elementIds: info.elementIds,
      sources: info.sources.map((s) => ({ chunkId: s.chunk_id, materialId: s.material_id, materialName: names.get(s.material_id) ?? null, locator: s.locator ?? null })),
    })
  }

  // Newest diagnosis first; an attempt belongs to the first misconception that claims it.
  const diagnoses = await storedDiagnoses(userId, scope)
  const claimed = new Set<string>()
  const groups: MistakeGroup[] = []
  for (const d of diagnoses) {
    for (const m of d.diagnosis.misconceptions) {
      const mine = m.attemptIds.filter((id) => entries.has(id) && !claimed.has(id))
      if (mine.length === 0) continue
      mine.forEach((id) => claimed.add(id))
      groups.push({
        misconception: { title: m.title, cause: m.cause, explanation: m.explanation, remedyFocus: m.remedyFocus },
        cause: m.cause,
        attempts: mine.map((id) => entries.get(id)!),
      })
    }
  }
  const rest = [...entries.values()].filter((e) => !claimed.has(e.attemptId))
  if (rest.length > 0) groups.push({ misconception: null, cause: null, attempts: rest })
  return {
    total: entries.size,
    groups,
    diagnosedAt: diagnoses[0]?.diagnosedAt.toISOString() ?? null,
    remedialRequest: diagnoses[0]?.diagnosis.remedialRequest ?? null,
  }
}
