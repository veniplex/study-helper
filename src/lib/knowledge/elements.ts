import "server-only"
import { and, eq, inArray, ne } from "drizzle-orm"
import { db } from "@/db"
import { knowledgeElement, material, materialChunk, sourceRef } from "@/db/schema"
import * as gateway from "@/lib/llm/gateway"
import type {
  CandidateElement,
  RejectedElement,
} from "@/lib/llm/functions/extract-knowledge-elements"
import type { GroundingChecker, GroundingVerdict } from "@/lib/llm/functions/check-grounding"
import type { GatewayError } from "@/lib/llm/types"
import type { KnowledgeElementDetails } from "@/lib/model"
import { cosine, normalizeTitleKey } from "./text"
import type { FunctionContext, PromptChunk } from "./types"

/**
 * Persistence and the later validation stages of F03 (concept 2: "no AI
 * function writes to learner-visible tables directly; it writes a draft, and
 * validators promote it to `ready`").
 *
 * Per topic, `syncTopicElements` runs the stages that need the database:
 *
 *   3b  course check     every cited chunk exists and belongs to THIS course
 *   4   de-duplication   against the course's elements, by normalised title and
 *                        by embedding similarity (new elements only)
 *   5   draft write      new elements are inserted as `draft` with their sources
 *   6   grounding check  pluggable (tier S); skipped -> `unverified`
 *   7   promotion        `draft` -> `ready`; a failed element stays `draft`
 *
 * and keeps the topic's elements idempotent: an element whose normalised title
 * matches an existing one keeps its id (so memory state survives), new ones are
 * added, ones that vanished are `retired` (never deleted). Elements with
 * `origin` legacy or manual are never read for update and never touched.
 */

/** Embedding similarity at which a new element counts as a duplicate of an existing one. */
export const DUPLICATE_SIMILARITY = 0.92

export type EmbedTextsFn = (
  texts: string[]
) => Promise<{ vectors: number[][]; model: string } | null>

/** Default: the gateway's embedding model; null (= skip the similarity check) when there is none. */
export function gatewayEmbedder(ctx: FunctionContext): EmbedTextsFn {
  return async (texts) => {
    if (texts.length === 0) return { vectors: [], model: "" }
    const res = await gateway.embed(texts, { userId: ctx.userId, moduleId: ctx.moduleId, jobId: ctx.jobId })
    await ctx.onUsage?.(res.usage, res.model)
    if (!res.ok || res.embeddings.length !== texts.length) return null
    return { vectors: res.embeddings, model: res.model }
  }
}

export type RejectStage = "source" | "lexical" | "duplicate" | "grounding" | "schema"

export type SyncReport = {
  created: number
  /** Existing ready elements whose wording changed and passed the checks again. */
  updated: number
  unchanged: number
  /** Retired elements that came back with the same title. */
  revived: number
  retired: number
  /** Promoted without a grounding verdict (check skipped or failed). */
  unverified: number
  /** Elements the model produced that were not accepted, with the stage that rejected them. */
  rejected: { title: string; stage: RejectStage; reason: string }[]
  /** Ids of the topic's elements that are `ready` afterwards. */
  readyIds: string[]
  /** An empty model answer is never taken as "everything vanished". */
  skippedRetireOnEmpty: boolean
}

export type SyncArgs = {
  userId: string
  moduleId: string
  topicId: string
  /** The chunks the topic was extracted from (reading order). */
  chunks: PromptChunk[]
  candidates: CandidateElement[]
  /** Elements the model produced but the code screen dropped (their titles still count as "produced"). */
  screenedOut: RejectedElement[]
  promptVersion: string
  checker: GroundingChecker
  embed?: EmbedTextsFn | null
  ctx: FunctionContext
}

type ExistingRow = typeof knowledgeElement.$inferSelect

type Plan = {
  cand: CandidateElement
  existing: ExistingRow | null
  kind: "fresh" | "pending" | "revive" | "changed" | "unchanged"
  id: string
  vector: number[] | null
}

function sameStatement(a: string, b: string): boolean {
  return a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim()
}

const RESERVED_DETAIL_KEYS = new Set(["verification", "rejected"])

function detailsFor(
  cand: CandidateElement,
  mark: { verification?: "verified" | "unverified"; rejected?: { stage: string; reason: string } }
): KnowledgeElementDetails {
  const out: KnowledgeElementDetails = {}
  for (const [k, v] of Object.entries(cand.details)) if (!RESERVED_DETAIL_KEYS.has(k)) out[k] = v
  if (mark.verification) out.verification = mark.verification
  if (mark.rejected) out.rejected = mark.rejected
  return out
}

/** Hard check: the cited chunks exist and belong to this user's course. */
async function chunksOfCourse(userId: string, moduleId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await db
    .select({ id: materialChunk.id })
    .from(materialChunk)
    .innerJoin(material, eq(materialChunk.materialId, material.id))
    .where(
      and(
        inArray(materialChunk.id, ids),
        eq(material.userId, userId),
        eq(material.moduleId, moduleId),
        eq(materialChunk.level, 0)
      )
    )
  return new Set(rows.map((r) => r.id))
}

export async function syncTopicElements(
  args: SyncArgs
): Promise<{ ok: true; report: SyncReport } | { ok: false; error: GatewayError; report: SyncReport }> {
  const { userId, moduleId, topicId, ctx } = args
  const chunkById = new Map(args.chunks.map((c) => [c.id, c]))
  const report: SyncReport = {
    created: 0,
    updated: 0,
    unchanged: 0,
    revived: 0,
    retired: 0,
    unverified: 0,
    rejected: [],
    readyIds: [],
    skippedRetireOnEmpty: false,
  }
  const reject = (title: string, stage: RejectStage, reason: string) =>
    report.rejected.push({ title, stage, reason })
  for (const r of args.screenedOut) {
    reject(r.title, r.reason === "lexical_unsupported" ? "lexical" : r.reason === "duplicate_title" ? "duplicate" : "source", r.reason + (r.detail ? ` (${r.detail})` : ""))
  }

  // ---- Stage 3b: cited chunks must belong to this course -----------------------
  const valid = await chunksOfCourse(userId, moduleId, [
    ...new Set(args.candidates.flatMap((c) => c.sources.map((s) => s.chunkId))),
  ])
  const candidates: CandidateElement[] = []
  for (const cand of args.candidates) {
    const sources = cand.sources.filter((s) => valid.has(s.chunkId) && chunkById.has(s.chunkId))
    if (sources.length === 0) reject(cand.title, "source", "no cited chunk belongs to this course")
    else candidates.push({ ...cand, sources })
  }

  // ---- Existing rows --------------------------------------------------------------
  const own = await db
    .select()
    .from(knowledgeElement)
    .where(
      and(
        eq(knowledgeElement.topicId, topicId),
        eq(knowledgeElement.userId, userId),
        // Only generated elements are ever matched, updated or retired here.
        eq(knowledgeElement.origin, "generated")
      )
    )
  const ownByKey = new Map<string, ExistingRow>()
  // A live row wins over a retired one with the same title.
  for (const row of [...own].sort((a, b) => Number(a.status === "retired") - Number(b.status === "retired"))) {
    const key = normalizeTitleKey(row.title)
    if (!ownByKey.has(key)) ownByKey.set(key, row)
  }
  const course = await db
    .select({
      id: knowledgeElement.id,
      topicId: knowledgeElement.topicId,
      title: knowledgeElement.title,
      status: knowledgeElement.status,
      embedding: knowledgeElement.embedding,
      embeddingModel: knowledgeElement.embeddingModel,
    })
    .from(knowledgeElement)
    .where(
      and(
        eq(knowledgeElement.moduleId, moduleId),
        eq(knowledgeElement.userId, userId),
        ne(knowledgeElement.status, "retired")
      )
    )

  // ---- Embeddings of the candidates (for the duplicate check and storage) ----------
  const embedded = args.embed
    ? await args.embed(candidates.map((c) => `${c.title}: ${c.statement}`)).catch(() => null)
    : null

  // ---- Stage 4: classify, de-duplicate new elements --------------------------------
  const plans: Plan[] = []
  const claimed = new Set<string>() // existing rows the model still produces (directly or as a duplicate)
  const acceptedKeys = new Set<string>()
  const acceptedVectors: { id: string; v: number[] }[] = []
  const taken = new Map<string, { id: string; v: number[] | null }>()
  for (const row of course) {
    taken.set(normalizeTitleKey(row.title), { id: row.id, v: null })
  }
  candidates.forEach((cand, i) => {
    const vector = embedded?.vectors[i] ?? null
    const existing = ownByKey.get(cand.titleKey) ?? null
    if (existing && !claimed.has(existing.id)) {
      claimed.add(existing.id)
      acceptedKeys.add(cand.titleKey)
      const kind: Plan["kind"] =
        existing.status === "retired"
          ? "revive"
          : existing.status === "draft"
            ? "pending"
            : existing.type === cand.type && sameStatement(existing.statement, cand.statement)
              ? "unchanged"
              : "changed"
      plans.push({ cand, existing, kind, id: existing.id, vector })
      if (vector) acceptedVectors.push({ id: existing.id, v: vector })
      return
    }
    // New element: not a duplicate of anything the course already holds.
    const sameTitle = taken.get(cand.titleKey)
    if (sameTitle || acceptedKeys.has(cand.titleKey)) {
      if (sameTitle) claimed.add(sameTitle.id)
      reject(cand.title, "duplicate", sameTitle ? `same title as element ${sameTitle.id}` : "same title as another new element")
      return
    }
    if (vector && embedded) {
      const pool = [
        ...course
          .filter((r) => r.embedding && r.embeddingModel === embedded.model)
          .map((r) => ({ id: r.id, v: r.embedding! })),
        ...acceptedVectors,
      ]
      const dup = pool.find((p) => cosine(p.v, vector) >= DUPLICATE_SIMILARITY)
      if (dup) {
        claimed.add(dup.id)
        reject(cand.title, "duplicate", `very similar to element ${dup.id}`)
        return
      }
    }
    acceptedKeys.add(cand.titleKey)
    const id = crypto.randomUUID()
    plans.push({ cand, existing: null, kind: "fresh", id, vector })
    if (vector) acceptedVectors.push({ id, v: vector })
  })
  // Rejected-by-screen titles are still "produced": they must not retire a live element.
  for (const r of args.screenedOut) {
    const row = ownByKey.get(normalizeTitleKey(r.title))
    if (row) claimed.add(row.id)
  }

  // ---- Stage 5: drafts and sources -----------------------------------------------
  const refRows = (p: Plan) =>
    p.cand.sources.map((s) => {
      const chunk = chunkById.get(s.chunkId)!
      return {
        userId,
        moduleId,
        ownerType: "knowledge_element" as const,
        ownerId: p.id,
        chunkId: s.chunkId,
        materialId: s.materialId,
        locator: chunk.locator,
        materialName: chunk.materialName,
        quote: s.quote || null,
      }
    })
  const replaceRefs = async (tx: Pick<typeof db, "delete" | "insert">, p: Plan) => {
    await tx
      .delete(sourceRef)
      .where(and(eq(sourceRef.ownerType, "knowledge_element"), eq(sourceRef.ownerId, p.id)))
    const rows = refRows(p)
    if (rows.length > 0) await tx.insert(sourceRef).values(rows)
  }
  const embeddingFor = (p: Plan) =>
    p.vector && embedded ? { embedding: p.vector, embeddingModel: embedded.model } : {}

  await db.transaction(async (tx) => {
    for (const p of plans) {
      const base = {
        type: p.cand.type,
        title: p.cand.title,
        statement: p.cand.statement,
        difficulty: p.cand.difficulty,
        promptVersion: args.promptVersion,
      }
      if (p.kind === "fresh") {
        await tx.insert(knowledgeElement).values({
          id: p.id,
          userId,
          moduleId,
          topicId,
          origin: "generated",
          status: "draft",
          details: detailsFor(p.cand, {}),
          ...base,
          ...embeddingFor(p),
        })
        await replaceRefs(tx, p)
      } else if (p.kind === "pending") {
        await tx
          .update(knowledgeElement)
          .set({ ...base, details: detailsFor(p.cand, {}), ...embeddingFor(p) })
          .where(eq(knowledgeElement.id, p.id))
        await replaceRefs(tx, p)
      } else if (p.kind === "unchanged") {
        // Same wording, so the earlier verdict stands; only metadata and sources move.
        const verification = (p.existing!.details as { verification?: "verified" | "unverified" }).verification
        await tx
          .update(knowledgeElement)
          .set({
            difficulty: p.cand.difficulty,
            promptVersion: args.promptVersion,
            details: detailsFor(p.cand, { verification }),
            ...embeddingFor(p),
          })
          .where(eq(knowledgeElement.id, p.id))
        await replaceRefs(tx, p)
        report.unchanged++
      }
    }
  })

  // ---- Stage 6: grounding check ---------------------------------------------------
  const toCheck = plans.filter((p) => p.kind !== "unchanged")
  let verdicts = new Map<string, GroundingVerdict>()
  let error: GatewayError | null = null
  if (toCheck.length > 0) {
    const out = await args.checker.check(
      toCheck.map((p) => ({
        id: p.id,
        statement: p.cand.statement,
        chunks: p.cand.sources.map((s) => ({
          id: s.chunkId,
          text: chunkById.get(s.chunkId)!.text,
          locator: chunkById.get(s.chunkId)!.locator?.label,
        })),
      })),
      ctx
    )
    if (out.ok) verdicts = new Map(out.verdicts.map((v) => [v.id, v]))
    else error = out.error
  }

  // ---- Stage 7: promotion ---------------------------------------------------------
  if (!error) {
    await db.transaction(async (tx) => {
      for (const p of toCheck) {
        const v = verdicts.get(p.id) ?? { id: p.id, verdict: "unverified" as const }
        const failed = v.verdict === "unsupported" || v.verdict === "contradicted"
        const reason = `${v.verdict}${v.note ? `: ${v.note}` : ""}`
        if (failed) {
          reject(p.cand.title, "grounding", reason)
          // A failed new element stays a draft (with the reason); a live one keeps its old content.
          if (p.kind === "fresh" || p.kind === "pending") {
            await tx
              .update(knowledgeElement)
              .set({ details: detailsFor(p.cand, { rejected: { stage: "grounding", reason } }) })
              .where(eq(knowledgeElement.id, p.id))
          }
          continue
        }
        const verification = v.verdict === "supported" ? ("verified" as const) : ("unverified" as const)
        if (verification === "unverified") report.unverified++
        const content = {
          type: p.cand.type,
          title: p.cand.title,
          statement: p.cand.statement,
          difficulty: p.cand.difficulty,
          promptVersion: args.promptVersion,
          details: detailsFor(p.cand, { verification }),
          ...embeddingFor(p),
        }
        if (p.kind === "fresh" || p.kind === "pending") {
          await tx
            .update(knowledgeElement)
            .set({ ...content, status: "ready" })
            .where(eq(knowledgeElement.id, p.id))
          report.created++
        } else {
          // revive or changed: new content and sources replace the old only now.
          await tx
            .update(knowledgeElement)
            .set({ ...content, status: "ready" })
            .where(eq(knowledgeElement.id, p.id))
          await replaceRefs(tx, p)
          if (p.kind === "revive") report.revived++
          else report.updated++
        }
      }
    })
  }

  // ---- Vanished elements: retire, never delete -------------------------------------
  const producedAnything = args.candidates.length > 0 || args.screenedOut.length > 0
  if (!error) {
    const live = own.filter((r) => r.status !== "retired")
    if (!producedAnything && live.some((r) => r.status === "ready")) {
      report.skippedRetireOnEmpty = true
    } else {
      const vanished = live.filter((r) => !claimed.has(r.id)).map((r) => r.id)
      if (vanished.length > 0) {
        await db
          .update(knowledgeElement)
          .set({ status: "retired" })
          .where(and(inArray(knowledgeElement.id, vanished), eq(knowledgeElement.origin, "generated")))
        report.retired = vanished.length
      }
    }

    // ---- Prerequisites between elements (titles -> ids), cycle-free ------------------
    await writePrerequisites(userId, moduleId, topicId, plans)
  }

  const ready = await db
    .select({ id: knowledgeElement.id })
    .from(knowledgeElement)
    .where(and(eq(knowledgeElement.topicId, topicId), eq(knowledgeElement.status, "ready")))
  report.readyIds = ready.map((r) => r.id)
  return error ? { ok: false, error, report } : { ok: true, report }
}

/** Resolves `prerequisiteTitles` to element ids of the course and stores them; cycles are cut. */
async function writePrerequisites(
  userId: string,
  moduleId: string,
  topicId: string,
  plans: Plan[]
): Promise<void> {
  const live = await db
    .select({ id: knowledgeElement.id, title: knowledgeElement.title, topicId: knowledgeElement.topicId, prerequisites: knowledgeElement.prerequisites })
    .from(knowledgeElement)
    .where(
      and(
        eq(knowledgeElement.moduleId, moduleId),
        eq(knowledgeElement.userId, userId),
        ne(knowledgeElement.status, "retired")
      )
    )
  // Titles of this topic win over the same title elsewhere.
  const byKey = new Map<string, string>()
  for (const r of [...live].sort((a, b) => Number(a.topicId === topicId) - Number(b.topicId === topicId))) {
    byKey.set(normalizeTitleKey(r.title), r.id)
  }
  const edges = new Map(live.map((r) => [r.id, r.prerequisites] as [string, string[]]))
  const wanted = new Map<string, string[]>()
  for (const p of plans) {
    const row = live.find((r) => r.id === p.id)
    if (!row) continue
    const ids = [...new Set(p.cand.prerequisiteTitles.map((t) => byKey.get(normalizeTitleKey(t))))].filter(
      (id): id is string => Boolean(id) && id !== p.id
    )
    wanted.set(p.id, ids)
  }
  // Cut edges that would close a cycle with what is already stored.
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    return (edges.get(from) ?? []).some((n) => reaches(n, to, seen))
  }
  for (const [id, ids] of wanted) {
    const kept: string[] = []
    edges.set(id, [])
    for (const dep of ids) {
      if (reaches(dep, id)) continue
      kept.push(dep)
      edges.set(id, kept)
    }
    const row = live.find((r) => r.id === id)!
    if (JSON.stringify(row.prerequisites) !== JSON.stringify(kept)) {
      await db.update(knowledgeElement).set({ prerequisites: kept }).where(eq(knowledgeElement.id, id))
    }
  }
}
