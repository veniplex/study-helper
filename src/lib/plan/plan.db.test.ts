/**
 * DB tests of the backwards plan, the unified read model, the Today queue
 * integration and the stats on the new model. Skipped unless RUN_DB_TESTS=1
 * and DATABASE_URL point at a migrated Postgres:
 *   RUN_DB_TESTS=1 DATABASE_URL=postgres://study:study@localhost:55491/study \
 *     npx vitest run src/lib/plan/plan.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { and, asc, eq } from "drizzle-orm"

vi.mock("server-only", () => ({}))

const RUN = process.env.RUN_DB_TESTS === "1"
const DAY = 86_400_000
const TZ = "Europe/Berlin"
// Monday 2026-03-02, 10:00 in Berlin.
const NOW = new Date("2026-03-02T09:00:00Z")

describe.skipIf(!RUN)("backwards plan (DB)", () => {
  let db: typeof import("@/db").db
  let s: typeof import("@/db/schema")
  let server: typeof import("./backwards-server")
  let unified: typeof import("./unified-server")
  let todayServer: typeof import("@/lib/today-server")
  let stats: typeof import("@/lib/learning/stats-server")
  let statsPure: typeof import("@/lib/learning/stats")
  let dayLib: typeof import("@/lib/practice/day")
  const uid = "shp1-user"
  const sem = "shp1-sem"
  const legacyMod = "shp1-legacy"
  const conceptMod = "shp1-concept"
  const day = (n: number) => new Date(Date.parse("2026-03-02T00:00:00Z") + n * DAY).toISOString().slice(0, 10)

  async function topic(id: string, i: number, over: Partial<typeof import("@/db/schema").outlineTopic.$inferInsert> = {}) {
    await db.insert(s.outlineTopic).values({
      id,
      moduleId: conceptMod,
      userId: uid,
      version: 1,
      title: `Topic ${id}`,
      titleKey: id,
      weight: 5,
      sortOrder: i,
      effortLearnMin: 90,
      effortConsolidateMin: 30,
      effortSimulateMin: 30,
      ...over,
    })
  }
  async function element(id: string, topicId: string, mem?: { introduced?: boolean; dueDays?: number }) {
    await db.insert(s.knowledgeElement).values({
      id,
      userId: uid,
      moduleId: conceptMod,
      topicId,
      type: "concept",
      title: id,
      statement: id,
      status: "ready",
      origin: "manual",
      difficulty: 3,
    })
    if (mem) {
      await db.insert(s.memoryState).values({
        userId: uid,
        knowledgeElementId: id,
        due: new Date(NOW.getTime() + (mem.dueDays ?? 0) * DAY),
        state: mem.introduced ? 2 : 0,
        reps: mem.introduced ? 2 : 0,
        stability: 5,
        lastReview: mem.introduced ? new Date(NOW.getTime() - 2 * DAY) : null,
        introducedAt: mem.introduced ? new Date(NOW.getTime() - 3 * DAY) : null,
      })
    }
  }
  const planDays = () => db.select().from(s.planDay).where(eq(s.planDay.userId, uid)).orderBy(asc(s.planDay.date))

  beforeAll(async () => {
    db = (await import("@/db")).db
    s = await import("@/db/schema")
    server = await import("./backwards-server")
    unified = await import("./unified-server")
    todayServer = await import("@/lib/today-server")
    stats = await import("@/lib/learning/stats-server")
    statsPure = await import("@/lib/learning/stats")
    dayLib = await import("@/lib/practice/day")
    await db.delete(s.user).where(eq(s.user.id, uid))
    await db.insert(s.user).values({ id: uid, name: "P1", email: "shp1@example.com", emailVerified: true })
    await db.insert(s.userPrefs).values({ userId: uid, timeZone: TZ })
    await db.insert(s.degreeProgram).values({ id: "shp1-prog", userId: uid, name: "P" })
    await db.insert(s.semester).values({ id: sem, programId: "shp1-prog", name: "S" })
    await db.insert(s.studyModule).values([
      { id: legacyMod, semesterId: sem, name: "Legacy course" },
      { id: conceptMod, semesterId: sem, name: "Concept course" },
    ])
    // Two hours every evening, all week.
    await db.insert(s.semesterPlan).values({
      id: "shp1-plan",
      userId: uid,
      semesterId: sem,
      availability: { weekly: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, from: "18:00", to: "20:00" })), blackouts: [{ from: day(5), to: day(6) }] },
    })
    // Legacy course: exam goal, a 1.x task and a 1.x session with it.
    await db.insert(s.moduleGoal).values([
      { id: "shp1-g-legacy", moduleId: legacyMod, type: "exam", dueDate: day(18) },
      { id: "shp1-g-concept", moduleId: conceptMod, type: "exam", dueDate: day(25), format: "written", durationMin: 60 },
    ])
    await db.insert(s.planSession).values({ id: "shp1-sess", semesterPlanId: "shp1-plan", moduleId: legacyMod, date: day(1), startTime: "18:00", durationMinutes: 60 })
    await db.insert(s.planTask).values({ id: "shp1-task", moduleId: legacyMod, sessionId: "shp1-sess", title: "Legacy task", estimatedMinutes: 60, source: { kind: "manual" } })
    // Concept course: three topics in a chain, a few elements, one topic partly introduced.
    await db.insert(s.moduleOutline).values({ moduleId: conceptMod, userId: uid, version: 1, status: "ready", topicCount: 3 })
    await topic("shp1-ta", 0)
    await topic("shp1-tb", 1, { prerequisites: ["shp1-ta"] })
    await topic("shp1-tc", 2, { prerequisites: ["shp1-tb"] })
    for (const [t, n] of [["shp1-ta", 4], ["shp1-tb", 4], ["shp1-tc", 4]] as const) {
      for (let i = 0; i < n; i++) await element(`${t}-e${i}`, t, t === "shp1-ta" && i < 2 ? { introduced: true, dueDays: i } : undefined)
    }
    // A card practises the element that is due today, so it shows up as a review in the queue.
    await db.insert(s.item).values({ id: "shp1-item", userId: uid, moduleId: conceptMod, kind: "card", payload: { front: "f", back: "b" }, status: "ready", origin: "manual" })
    await db.insert(s.itemElement).values({ itemId: "shp1-item", knowledgeElementId: "shp1-ta-e0" })
  })

  afterAll(async () => {
    await db.delete(s.user).where(eq(s.user.id, uid))
  })

  it("generates plan_day for the concept course and leaves the legacy course on the 1.x plan", async () => {
    const res = await server.generateConceptPlan(uid, sem, { now: NOW })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.conceptModuleIds).toEqual([conceptMod])
    const rows = await planDays()
    expect(rows.length).toBeGreaterThan(5)
    const tasks = rows.flatMap((r) => r.tasks.map((t) => ({ ...t, date: r.date })))
    expect(tasks.every((t) => t.moduleId === conceptMod)).toBe(true)
    expect(tasks.every((t) => t.date >= day(0) && t.date < day(25))).toBe(true)
    // Blackout day (day 5) has no plan.
    expect(rows.find((r) => r.date === day(5))).toBeUndefined()
    // Capacity: two hours a day.
    for (const r of rows) expect(r.plannedMin).toBeLessThanOrEqual(120)
    // Topic order follows the prerequisites; the partly learned topic needs only its rest.
    const learn = tasks.filter((t) => (t as { type?: string }).type === "learn_topic")
    const last = (id: string) => learn.filter((t) => t.topicId === id).map((t) => t.date).sort().at(-1)!
    const first = (id: string) => learn.filter((t) => t.topicId === id).map((t) => t.date).sort()[0]!
    expect(last("shp1-ta") <= first("shp1-tb")).toBe(true)
    expect(last("shp1-tb") <= first("shp1-tc")).toBe(true)
    expect(learn.filter((t) => t.topicId === "shp1-ta").reduce((a, t) => a + t.minutes, 0)).toBe(45) // 90 min x 2 of 4 elements still new
    // Calendar projection for the 1.x screens; legacy session untouched.
    const sessions = await db.select().from(s.planSession).where(eq(s.planSession.semesterPlanId, "shp1-plan"))
    expect(sessions.some((x) => x.origin === "backwards" && x.moduleId === conceptMod)).toBe(true)
    expect(sessions.find((x) => x.id === "shp1-sess")?.origin).toBe("sessions")
    const [meta] = await db.select().from(s.planMeta).where(and(eq(s.planMeta.userId, uid), eq(s.planMeta.kind, "plan")))
    expect(meta?.data.kind === "plan" && meta.data.courses[0]?.phases.length).toBeGreaterThan(1)
  })

  it("is idempotent: running again rewrites the same rows and reports nothing changed", async () => {
    const before = JSON.stringify((await planDays()).map((r) => [r.date, r.tasks, r.plannedMin]))
    const nBefore = (await db.select().from(s.planSession).where(eq(s.planSession.origin, "backwards"))).length
    const res = await server.generateConceptPlan(uid, sem, { now: NOW })
    expect(res.ok && res.rebalance.code).toBe("nothing_changed")
    expect(JSON.stringify((await planDays()).map((r) => [r.date, r.tasks, r.plannedMin]))).toBe(before)
    expect((await db.select().from(s.planSession).where(eq(s.planSession.origin, "backwards"))).length).toBe(nBefore)
  })

  /** A day of the plan with learn tasks, as an instant at 10:00 local. */
  const learnDay = async () => {
    const row = (await planDays()).find((r) => r.tasks.some((t) => (t as { type?: string }).type === "learn_topic"))!
    return { date: row.date, now: new Date(Date.parse(`${row.date}T09:00:00Z`)), row }
  }

  it("the Today queue contains what the plan scheduled for today", async () => {
    const { date, now, row } = await learnDay()
    const planned = await todayServer.getPlannedForToday(uid, { now })
    const expected = row.tasks.filter((t) => (t as { type?: string }).type === "learn_topic" || (t as { type?: string }).type === "unit")
    expect(planned).toHaveLength(expected.length)
    expect(planned.every((p) => p.moduleId === conceptMod && p.topicId)).toBe(true)
    const queue = await todayServer.getTodayQueueWithPlan(uid, { now })
    expect(queue.day).toBe(date)
    expect(queue.totals.new).toBe(expected.length)
    // The element due today is a review.
    expect(queue.totals.reviews).toBeGreaterThan(0)
    const newMinutes = queue.groups.flatMap((g) => g.topics.flatMap((t) => t.entries)).filter((e) => e.kind === "new").reduce((a, e) => a + e.seconds / 60, 0)
    expect(newMinutes).toBe(expected.reduce((a, t) => a + t.minutes, 0))
  })

  it("the unified plan lists the concept course and the legacy course side by side", async () => {
    const plan = await unified.getUnifiedPlan(uid, { from: day(0), days: 14, now: NOW })
    const kinds = new Set(plan.days.flatMap((d) => d.tasks.map((t) => t.kind)))
    expect(kinds.has("learn_topic")).toBe(true)
    expect(kinds.has("legacy_session")).toBe(true)
    // Backwards calendar blocks are not listed a second time.
    expect(plan.days.flatMap((d) => d.tasks).filter((t) => t.source === "plan_session").every((t) => t.moduleId === legacyMod)).toBe(true)
    const concept = plan.courses.find((c) => c.kind === "concept")!
    expect(concept.moduleId).toBe(conceptMod)
    expect(concept.phases.map((p) => p.phase)).toContain("learn")
    expect(concept.phases[0]!.state).toBe("current")
    const legacy = plan.courses.find((c) => c.kind === "legacy")!
    expect(legacy.moduleId).toBe(legacyMod)
    expect(legacy.examDate).toBe(day(18))
    expect(plan.weeks[0]!.bars).toHaveLength(7)
    expect(plan.weeks[0]!.bars[0]!.date).toBe(day(0))
  })

  it("checking off a task keeps done_min and the calendar block in step", async () => {
    const { date, row: todayRow } = await learnDay()
    const mod = todayRow.tasks[0]!.moduleId
    const res = await server.setPlanDayTasksDone(uid, date, { moduleId: mod }, true)
    expect(res.updated).toBe(todayRow.tasks.length)
    const after = (await planDays()).find((r) => r.date === date)!
    expect(after.doneMin).toBe(after.plannedMin)
    const blocks = await db.select().from(s.planSession).where(and(eq(s.planSession.moduleId, mod), eq(s.planSession.date, date), eq(s.planSession.origin, "backwards")))
    expect(blocks.length).toBeGreaterThan(0)
    expect(blocks.every((b) => b.done)).toBe(true)
    // Done work survives a rebalance and takes its minutes out of the day.
    await server.generateConceptPlan(uid, sem, { now: NOW })
    const kept = (await planDays()).find((r) => r.date === date)!
    expect(kept.tasks.filter((t) => t.done)).toHaveLength(todayRow.tasks.length)
    expect(kept.plannedMin).toBeLessThanOrEqual(120)
    await server.setPlanDayTasksDone(uid, date, { moduleId: mod }, false)
  })

  it("rebalances after three missed days: done work kept, summary says what changed", async () => {
    // The plan was made three days ago and nothing was done since.
    const then = new Date(NOW.getTime() - 3 * DAY)
    await db.delete(s.planDay).where(eq(s.planDay.userId, uid))
    await db.delete(s.planMeta).where(eq(s.planMeta.userId, uid))
    await db.delete(s.planSession).where(eq(s.planSession.origin, "backwards"))
    const first = await server.generateConceptPlan(uid, sem, { now: then })
    expect(first.ok).toBe(true)
    const pastDays = (await planDays()).filter((r) => r.date < day(0))
    expect(pastDays.length).toBeGreaterThan(0)
    const res = await server.generateConceptPlan(uid, sem, { now: NOW })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const sum = res.rebalance
    expect(sum.reason).toBe("missed_days")
    expect(sum.missedDays).toBe(pastDays.filter((r) => r.plannedMin > r.doneMin).length)
    expect(sum.missedDays).toBeGreaterThan(0)
    expect(sum.nothingDropped).toBe(true)
    expect(["days_longer", "rescheduled", "nothing_changed"]).toContain(sum.code)
    // Past days were not touched.
    const pastAfter = (await planDays()).filter((r) => r.date < day(0))
    expect(pastAfter.map((r) => r.tasks)).toEqual(pastDays.map((r) => r.tasks))
  })

  it("an infeasible exam reports the shortfall and its fixes", async () => {
    await db.insert(s.studyModule).values({ id: "shp1-tight", semesterId: sem, name: "Tight" })
    await db.insert(s.moduleGoal).values({ id: "shp1-g-tight", moduleId: "shp1-tight", type: "exam", dueDate: day(4) })
    await db.insert(s.outlineTopic).values({ id: "shp1-big", moduleId: "shp1-tight", userId: uid, version: 1, title: "Big", titleKey: "big", weight: 3, effortLearnMin: 900, effortConsolidateMin: 60, effortSimulateMin: 60 })
    await db.insert(s.knowledgeElement).values({ id: "shp1-big-e", userId: uid, moduleId: "shp1-tight", topicId: "shp1-big", type: "concept", title: "e", statement: "e", status: "ready", origin: "manual" })
    const res = await server.generateConceptPlan(uid, sem, { now: NOW })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const tight = res.plan.courses.find((c) => c.moduleId === "shp1-tight")!
    expect(tight.status).toBe("infeasible")
    expect(tight.shortfall!.learnMin).toBeGreaterThan(0)
    expect(tight.shortfall!.fixes.extraMinutesPerDay).toBeGreaterThan(0)
    expect(tight.shortfall!.fixes.dropTopics.map((t) => t.id)).toContain("shp1-big")
    expect(res.rebalance.shortfallMin).toBeGreaterThan(0)
    expect(res.rebalance.code).toBe("shortfall")
    // The other course is not starved by the tight one.
    const other = res.plan.courses.find((c) => c.moduleId === conceptMod)!
    expect(other.plannedMin).toBeGreaterThan(0)
    // The traffic light of the course tile follows the plan.
    const readiness = await import("@/lib/dashboard/readiness")
    expect((await readiness.getPlanReadiness("shp1-tight", sem, day(4), day(0)))?.status).toBe("unreachable")
  })

  it("stats from SQL equal the 1.x JS aggregation on the same rows", async () => {
    // Legacy-only activity of a second user, around local midnight and across DST-free winter days.
    const u2 = "shp1-stats"
    await db.delete(s.user).where(eq(s.user.id, u2))
    await db.insert(s.user).values({ id: u2, name: "S", email: "shp1s@example.com", emailVerified: true })
    await db.insert(s.userPrefs).values({ userId: u2, timeZone: TZ })
    await db.insert(s.degreeProgram).values({ id: "shp1-p2", userId: u2, name: "P" })
    await db.insert(s.semester).values({ id: "shp1-s2", programId: "shp1-p2", name: "S" })
    await db.insert(s.studyModule).values([
      { id: "shp1-m2a", semesterId: "shp1-s2", name: "A" },
      { id: "shp1-m2b", semesterId: "shp1-s2", name: "B" },
    ])
    await db.insert(s.deck).values({ id: "shp1-d2", userId: u2, moduleId: "shp1-m2a", name: "D" })
    const now = new Date()
    const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000)
    const reviewTimes = [0.2, 1, 5, 23.9, 24.1, 30, 47, 49, 72, 100, 150, 200, 300, 500, 900, 4000].map(at)
    await db.insert(s.flashcard).values([
      { id: "shp1-c1", deckId: "shp1-d2", front: "f", back: "b", due: at(5) },
      { id: "shp1-c2", deckId: "shp1-d2", front: "f", back: "b", due: new Date(now.getTime() + 3 * DAY) },
      { id: "shp1-c3", deckId: "shp1-d2", front: "f", back: "b", due: at(1) },
    ])
    await db.insert(s.reviewLog).values(reviewTimes.map((t) => ({ cardId: "shp1-c1", userId: u2, rating: 3, reviewedAt: t })))
    const sessionRows = [
      { m: "shp1-m2a", min: 25, h: 3 },
      { m: "shp1-m2b", min: 50, h: 20 },
      { m: "shp1-m2b", min: 30, h: 26 },
      { m: "shp1-m2a", min: 45, h: 60 },
      { m: "shp1-m2a", min: 10, h: 300 },
      { m: null, min: 15, h: 400 },
    ]
    await db.insert(s.studySession).values(sessionRows.map((r) => ({ userId: u2, moduleId: r.m, durationMinutes: r.min, startedAt: at(r.h) })))
    await db.insert(s.quiz).values({ id: "shp1-q2", userId: u2, moduleId: "shp1-m2a", title: "Q" })
    const quizTimes = [
      { h: 10, score: "80", done: true },
      { h: 40, score: "55.5", done: true },
      { h: 100, score: null, done: false },
      { h: 700, score: "90", done: true },
    ]
    await db.insert(s.quizAttempt).values(quizTimes.map((q) => ({ quizId: "shp1-q2", userId: u2, score: q.score, startedAt: at(q.h), finishedAt: q.done ? at(q.h - 0.1) : null })))

    const got = await stats.getDashboardStats(u2)

    // The 1.x implementation, replayed on the same rows.
    const keyOf = (d: Date) => dayLib.localDayKey(d, TZ)
    const today = keyOf(now)
    const since7 = new Date(now.getTime() - 7 * DAY)
    const since30 = new Date(now.getTime() - 30 * DAY)
    const sessions = sessionRows.map((r) => ({ startedAt: at(r.h), durationMinutes: r.min, moduleId: r.m }))
    const counts = statsPure.mergeDayCounts(
      statsPure.countByDay(reviewTimes, keyOf),
      statsPure.countByDay(quizTimes.filter((q) => q.done).map((q) => at(q.h)), keyOf),
      statsPure.countByDay(sessions.map((x) => x.startedAt), keyOf)
    )
    expect(got.streak).toBe(statsPure.computeStreak(counts.keys(), today))
    expect(got.heatmap).toEqual(statsPure.buildHeatmap(counts, today, 26))
    expect(got.weekMinutes).toBe(statsPure.minutesLast7Days(sessions, today, keyOf))
    expect(got.weekByDay).toEqual(statsPure.weekMinutesByDay(sessions, today, keyOf))
    expect(got.weekReviews).toBe(reviewTimes.filter((t) => t >= since7).length)
    expect(got.monthMinutes).toBe(sessions.filter((x) => x.startedAt >= since30).reduce((a, x) => a + x.durationMinutes, 0))
    expect(got.weekSessions).toBe(sessions.filter((x) => x.startedAt >= since7).length)
    const done30 = quizTimes.filter((q) => q.done && at(q.h) >= since30).map((q) => Number(q.score))
    expect(got.avgQuizScore30d).toBe(done30.length ? Math.round(done30.reduce((a, b) => a + b, 0) / done30.length) : null)
    const byModule = new Map<string, number>()
    for (const x of sessions) if (x.moduleId && x.startedAt >= since30) byModule.set(x.moduleId, (byModule.get(x.moduleId) ?? 0) + x.durationMinutes)
    const top = [...byModule.entries()].sort((a, b) => b[1] - a[1])[0]
    expect(got.topModule?.id).toBe(top?.[0])
    expect(got.topModule?.minutes).toBe(top?.[1])
    expect(got.dueToday).toBe(2) // cards due now: c1, c3
    await db.delete(s.user).where(eq(s.user.id, u2))
  })

  it("the insights endpoint data works without a model and in both languages", async () => {
    const insights = await import("@/lib/dashboard/insights")
    const de = await insights.getInsights(uid, { language: "de", now: NOW })
    expect(de.narrative.source).toBe("template")
    expect(de.narrative.statements).toHaveLength(3)
    expect(de.narrative.statements[0]!.text).toMatch(/Lerneinheit|gelernt/)
    const en = await insights.getInsights(uid, { language: "en", now: NOW })
    expect(en.narrative.statements[0]!.text).toMatch(/study|session/i)
    // Facts are numbers, ids and titles only (the strict schema accepted them).
    expect(en.facts.courses.length).toBeGreaterThan(0)
  })
})
