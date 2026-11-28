import "server-only"
import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm"
import { db } from "@/db"
import { moduleGoal, outlineTopic, planDay } from "@/db/schema"
import { estimateEffort, MAX_TOPICS_PER_CALL, type EffortTopicInput } from "@/lib/llm/functions/estimate-effort"
import * as gateway from "@/lib/llm"
import { localDayWindow, shiftDayKey } from "@/lib/practice/day"
import { getUserTimeZoneSetting } from "@/lib/practice/readiness-server"
import { loadEffortTopics } from "./backwards-server"
import {
  effortEditedByLearner,
  fallbackEffort,
  writableEstimates,
  type Effort,
  type Pace,
} from "./effort-estimate"

/** The learner's pace so far, from attempt durations and planned-vs-done plan minutes. */
export async function loadPace(userId: string, now: Date = new Date()): Promise<Pace> {
  const since = new Date(now.getTime() - 90 * 86_400_000)
  const rows = (await db.execute(sql`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY a.duration_ms) AS median, count(*)::int AS n
    FROM attempt a
    WHERE a.user_id = ${userId} AND a.attempted_at >= ${since.toISOString()}::timestamptz
      AND a.duration_ms > 0 AND a.duration_ms <= 600000
  `)) as unknown as { median: number | null; n: number }[]
  const win = localDayWindow(await getUserTimeZoneSetting(userId), now)
  const past = (
    await db.select({ date: planDay.date, planned: planDay.plannedMin, done: planDay.doneMin }).from(planDay).where(and(eq(planDay.userId, userId), gte(planDay.date, shiftDayKey(win.dayKey, -28))))
  ).filter((d) => d.date < win.dayKey && d.planned > 0)
  const planned = past.reduce((s, d) => s + d.planned, 0)
  const done = past.reduce((s, d) => s + d.done, 0)
  const r = rows[0]
  return {
    secondsPerReview: r?.median != null ? Number(r.median) / 1000 : null,
    reviewSamples: r?.n ?? 0,
    doneRatio: planned > 0 ? done / planned : null,
    doneDays: past.length,
  }
}

export type RefreshEffortResult = {
  source: "model" | "formula" | "none"
  updated: number
  topics: number
}

/**
 * Brings a course's `effort_*_min` columns up to date. With a model, F19's
 * numbers (clamped to a band around the formula) are written for every topic
 * the learner has not edited. Without one the volume-based estimate of F02 is
 * kept; only topics that have none yet get the formula's minutes. Never throws
 * for a missing or failing model: the plan works without it.
 */
export async function refreshEffortEstimates(userId: string, moduleId: string): Promise<RefreshEffortResult> {
  const topics = await db
    .select({
      id: outlineTopic.id,
      title: outlineTopic.title,
      weight: outlineTopic.weight,
      edited: outlineTopic.edited,
      l: outlineTopic.effortLearnMin,
      c: outlineTopic.effortConsolidateMin,
      s: outlineTopic.effortSimulateMin,
    })
    .from(outlineTopic)
    .where(
      and(
        eq(outlineTopic.userId, userId),
        eq(outlineTopic.moduleId, moduleId),
        eq(outlineTopic.learnerState, "active"),
        isNull(outlineTopic.mergedIntoId)
      )
    )
  if (topics.length === 0) return { source: "none", updated: 0, topics: 0 }
  const el = await loadEffortTopics(userId, topics.map((t) => t.id))
  const pace = await loadPace(userId)
  const rows = topics.map((t) => {
    const e = el.get(t.id)!
    const formula = fallbackEffort(e, pace)
    const current: Effort | null = t.l == null && t.c == null && t.s == null ? null : { learn: t.l ?? 0, consolidate: t.c ?? 0, simulate: t.s ?? 0 }
    return { t, e, formula, current }
  })
  const withElements = rows.filter((r) => Object.keys(r.e.byType).length > 0)
  if (withElements.length === 0) return { source: "none", updated: 0, topics: topics.length }

  const estimates = new Map<string, Effort>()
  let source: RefreshEffortResult["source"] = "formula"
  const avail = await gateway.functionAvailability("F19", userId)
  if (avail.available) {
    const [goal] = await db
      .select({ format: moduleGoal.format })
      .from(moduleGoal)
      .where(and(eq(moduleGoal.moduleId, moduleId), inArray(moduleGoal.type, ["exam", "oral_exam"])))
      .limit(1)
    for (let i = 0; i < withElements.length; i += MAX_TOPICS_PER_CALL) {
      const batch = withElements.slice(i, i + MAX_TOPICS_PER_CALL)
      const input: EffortTopicInput[] = batch.map((r) => ({
        id: r.t.id,
        title: r.t.title,
        weight: r.t.weight,
        elements: r.e.byType,
        difficulty: r.e.difficulty.counts,
        formula: r.formula,
        current: r.current,
      }))
      const res = await estimateEffort({ topics: input, pace, examFormat: goal?.format ?? null }, { userId, moduleId })
      if (!res.ok) continue
      source = "model"
      for (const x of res.envelope.result.estimates) estimates.set(x.id, x.effort)
    }
  }
  if (source === "formula") {
    // No model: keep F02's volume estimate, fill in only what is missing.
    for (const r of withElements) if (r.current == null) estimates.set(r.t.id, r.formula)
  }

  const writable = writableEstimates(
    withElements.map((r) => ({ id: r.t.id, edited: r.t.edited, current: r.current })),
    estimates
  ).filter((w) => !effortEditedByLearner(topics.find((t) => t.id === w.id)?.edited ?? []))
  for (const w of writable) {
    await db
      .update(outlineTopic)
      .set({ effortLearnMin: w.effort.learn, effortConsolidateMin: w.effort.consolidate, effortSimulateMin: w.effort.simulate })
      .where(eq(outlineTopic.id, w.id))
  }
  return { source, updated: writable.length, topics: topics.length }
}
