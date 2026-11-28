/**
 * The backwards study plan (concept 4.4, principle 5: plan arithmetic is plain
 * code). Pure and deterministic: no DB, no clock, no randomness, no model.
 * Same input, byte-identical output; re-running with the same input changes
 * nothing. See backwards.test.ts for the properties that hold.
 *
 * ## Product rules
 *
 * Per exam (a course with a future exam date) the days before the exam day are
 * cut into phases BACKWARDS from the exam date, over the learner's days that
 * have study capacity:
 *
 *  1. Taper: the last T plan days (T = 2 with 10 or more plan days, 1 with 5
 *     to 9, else 0) carry only reviews, at half the day's capacity. No new
 *     material, no mock exam in the last days.
 *  2. Simulate: the stretch before the taper. Its length follows the minutes
 *     needed (at most 35 % of the plan days, at least one day) and holds mock
 *     exams (spaced, the last one right before the taper) plus exam-format
 *     practice units. `exam.format` weights it (FORMAT_WEIGHTS): how many
 *     minutes, and what share are full mock exams versus units.
 *  3. Learn: everything before that, from today. New topics in prerequisite
 *     order (a topic is never scheduled before its prerequisites), chunks of
 *     up to 30 minutes, spread over the days in proportion to each day's free
 *     capacity, so the load is even and a missed day only lengthens the others.
 *  4. Consolidate runs next to Learn and Simulate: spaced reviews are NOT
 *     planned one by one. Every day reserves a review budget from the FSRS
 *     forecast (due memory states plus the follow-up reviews of what the plan
 *     introduces, see review-forecast.ts), at most 60 % of the day. Reviews
 *     that do not fit carry to the next day. The budget goes first; learning
 *     gets the rest.
 *
 * Several exams compete for the same days: day by day, every course with
 * unmet need asks for the share of the day that its remaining minutes need
 * over its remaining capacity. If everybody fits, the day is split in
 * proportion to those rates. If not, nearest exam first, then the larger
 * remaining deficit, each course keeping a fairness floor (10 % of the day,
 * at least 15 minutes) so none starves.
 *
 * Infeasible plans are never truncated silently: whatever does not fit is
 * reported per course as a shortfall with the cheapest fixes (extra minutes
 * per day, or topics that could be dropped, lowest weight first).
 *
 * Done work is kept: done tasks (input `kept`) stay on their day and take
 * their minutes out of the day's capacity; the learn minutes in `topics` are
 * already net of done work. A rebalance is simply a re-run from today.
 */
import type { ExamFormat, PlanDayTaskKind } from "@/lib/model"
import { forecastReviewMinutes } from "./review-forecast"

export type PlanPhase = "learn" | "consolidate" | "simulate" | "taper"
export type PlannedTaskType = "learn_topic" | "review" | "unit" | "mock_exam"

/**
 * A task of `plan_day.tasks`. `kind` is the section-7.4 kind of the data model
 * (PlanDayTask); `type` is the finer product kind the screens render.
 */
export type PlannedTask = {
  /** Stable: `<moduleId>:<date>:<type>:<ref>`. */
  id: string
  kind: PlanDayTaskKind
  type: PlannedTaskType
  phase: PlanPhase
  moduleId: string
  goalId?: string | null
  topicId?: string | null
  unitId?: string | null
  mockExamId?: string | null
  title?: string | null
  minutes: number
  done: boolean
}

export type BackwardsTopic = {
  id: string
  title: string
  /** 1-10 importance (outline weight). */
  weight: number
  /** Topics to learn first (ids; unknown ids are ignored). */
  prerequisites: string[]
  /** Learner order (tie-break inside the prerequisite order). */
  order: number
  /** Minutes still to learn (0 = introduced already or nothing to learn). */
  learnMin: number
  /** Minutes of mock/unit practice this topic contributes. */
  simulateMin: number
  /** Elements the learn task introduces (drives the review forecast). */
  elementsToIntroduce: number
}

export type BackwardsCourse = {
  moduleId: string
  goalId: string | null
  title?: string
  /** Exam day (local); the exam day itself carries no tasks. */
  examDate: string
  format: ExamFormat | null
  /** Length of the exam sitting; the size of one mock exam. */
  mockMinutes: number | null
  topics: BackwardsTopic[]
  /** Existing memory states per due day (local day key). */
  dueCounts: Record<string, number>
  secondsPerReview: number
}

export type BackwardsConfig = {
  learnChunkMin: number
  minPieceMin: number
  reviewShareCap: number
  taperShare: number
  fairnessFloorShare: number
  fairnessFloorMin: number
  simShare: number
  defaultMockMinutes: number
  tightFrom: number
}

/** A simulate day is sized as if only this share of it went to simulating (reviews and breathing room take the rest). */
const SIM_DAY_SHARE = 0.6

export const BACKWARDS_DEFAULTS: BackwardsConfig = {
  learnChunkMin: 30,
  minPieceMin: 10,
  reviewShareCap: 0.6,
  taperShare: 0.5,
  fairnessFloorShare: 0.1,
  fairnessFloorMin: 15,
  simShare: 0.35,
  defaultMockMinutes: 60,
  tightFrom: 0.85,
}

/** How the exam format weights the simulate phase (concept section 3). */
export const FORMAT_WEIGHTS: Record<ExamFormat, { simulate: number; mockShare: number }> = {
  written: { simulate: 1, mockShare: 0.6 },
  multiple_choice: { simulate: 0.9, mockShare: 0.4 },
  oral: { simulate: 1, mockShare: 0.2 },
  open_book: { simulate: 0.6, mockShare: 0.5 },
  practical: { simulate: 1, mockShare: 0.3 },
  project_defence: { simulate: 0.8, mockShare: 0.2 },
  essay: { simulate: 1, mockShare: 0.5 },
}

export type BackwardsInput = {
  /** First plannable day (local). */
  today: string
  /** Capacity per day, minutes. Days not listed have none. */
  days: { date: string; minutes: number }[]
  courses: BackwardsCourse[]
  /** Done tasks on days >= today: kept as they are. */
  kept?: PlannedTask[]
  config?: Partial<BackwardsConfig>
}

export type PhaseWindow = {
  phase: PlanPhase
  from: string
  to: string
  plannedMin: number
  requiredMin: number
}

export type Shortfall = {
  /** Minutes that could not be placed. */
  minutes: number
  learnMin: number
  reviewMin: number
  simulateMin: number
  /** Topics (in plan order) whose learning did not fit, at least in part. */
  unplacedTopicIds: string[]
  fixes: {
    /** Extra minutes per available day that would close the gap. */
    extraMinutesPerDay: number
    availableDays: number
    /** Cheapest topics to drop (lowest weight first) to close the learn gap. */
    dropTopics: { id: string; title: string; weight: number; minutes: number }[]
  }
}

export type CoursePlan = {
  moduleId: string
  goalId: string | null
  examDate: string
  status: "on_track" | "tight" | "infeasible" | "past"
  /** First day with a task. */
  startTarget: string | null
  phases: PhaseWindow[]
  required: { learn: number; review: number; simulate: number; total: number }
  plannedMin: number
  /** Study capacity the course could use (before the other courses took their share). */
  availableMin: number
  availableDays: number
  shortfall: Shortfall | null
}

export type PlanDayOut = { date: string; tasks: PlannedTask[]; plannedMin: number; doneMin: number; capacityMin: number }

export type BackwardsPlan = { days: PlanDayOut[]; courses: CoursePlan[] }

// ---- small helpers ------------------------------------------------------------

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Prerequisite order, ties by learner order, weight (high first), id. Cycles are broken at the best candidate. */
export function orderTopics(topics: readonly BackwardsTopic[]): BackwardsTopic[] {
  const byId = new Map(topics.map((t) => [t.id, t]))
  const better = (a: BackwardsTopic, b: BackwardsTopic) =>
    a.order - b.order || b.weight - a.weight || cmp(a.id, b.id)
  const remaining = new Set(topics.map((t) => t.id))
  const out: BackwardsTopic[] = []
  while (remaining.size > 0) {
    const ready = [...remaining]
      .map((id) => byId.get(id)!)
      .filter((t) => t.prerequisites.every((p) => !remaining.has(p) || p === t.id || !byId.has(p)))
      .sort(better)
    const pick = ready[0] ?? [...remaining].map((id) => byId.get(id)!).sort(better)[0]!
    remaining.delete(pick.id)
    out.push(pick)
  }
  return out
}

type Piece = { topicId: string; minutes: number; elements: number }

/** Learn chunks of up to `chunk` minutes; a small tail is merged into the last chunk. */
function chunkTopics(ordered: readonly BackwardsTopic[], chunk: number): Piece[] {
  const out: Piece[] = []
  for (const t of ordered) {
    if (t.learnMin <= 0) continue
    const perMin = t.elementsToIntroduce / t.learnMin
    let left = Math.round(t.learnMin)
    const start = out.length
    while (left > 0) {
      const m = Math.min(chunk, left)
      out.push({ topicId: t.id, minutes: m, elements: m * perMin })
      left -= m
    }
    const last = out[out.length - 1]!
    const prev = out[out.length - 2]
    if (out.length - start >= 2 && last.minutes < 10 && prev) {
      prev.minutes += last.minutes
      prev.elements += last.elements
      out.pop()
    }
  }
  return out
}

type Placement = { chunk: number; day: number; minutes: number }

/**
 * Places chunks in order over `room` (minutes per index): proportional to the
 * room inside [0..windowEnd], overflowing into later indices up to `last`.
 * Monotone: a chunk never lands on an earlier index than the one before it,
 * which is what keeps prerequisites first. Splits a chunk when a day's rest is
 * smaller than the chunk. Returns the pieces and the unplaced remainders.
 */
function placeLearn(
  chunks: readonly Piece[],
  room: readonly number[],
  windowEnd: number,
  last: number,
  minPiece: number
): { placed: Placement[]; unplaced: { chunk: number; minutes: number }[]; used: number[] } {
  const used = new Array<number>(room.length).fill(0)
  const placed: Placement[] = []
  const unplaced: { chunk: number; minutes: number }[] = []
  if (chunks.length === 0 || last < 0) return { placed, unplaced, used }
  const total = chunks.reduce((s, c) => s + c.minutes, 0)
  let winRoom = 0
  for (let i = 0; i <= Math.min(windowEnd, last); i++) winRoom += room[i]!
  const cumTarget: number[] = []
  let run = 0
  for (let i = 0; i <= last; i++) {
    if (i <= windowEnd) run += room[i]!
    cumTarget.push(winRoom > 0 ? (total * run) / winRoom : Infinity)
  }
  let cum = 0
  let minIdx = 0
  let exhausted = false
  chunks.forEach((c, j) => {
    let left = c.minutes
    if (!exhausted) {
      const mid = cum + c.minutes / 2
      let i = minIdx
      while (i < windowEnd && i < last && cumTarget[i]! < mid) i++
      while (left > 0 && i <= last) {
        const avail = room[i]! - used[i]!
        if (avail >= Math.min(left, minPiece)) {
          const piece = Math.min(left, avail)
          placed.push({ chunk: j, day: i, minutes: piece })
          used[i]! += piece
          left -= piece
          minIdx = i
        } else i++
      }
      if (left > 0) exhausted = true
    }
    if (left > 0) unplaced.push({ chunk: j, minutes: left })
    cum += c.minutes
  })
  return { placed, unplaced, used }
}

const KIND_OF: Record<PlannedTaskType, (phase: PlanPhase) => PlanDayTaskKind> = {
  learn_topic: () => "learn",
  review: (p) => (p === "taper" ? "review" : "consolidate"),
  unit: () => "simulate",
  mock_exam: () => "simulate",
}

function task(
  c: BackwardsCourse,
  date: string,
  type: PlannedTaskType,
  phase: PlanPhase,
  ref: string,
  minutes: number,
  topic?: BackwardsTopic
): PlannedTask {
  return {
    id: `${c.moduleId}:${date}:${type}:${ref}`,
    kind: KIND_OF[type](phase),
    type,
    phase,
    moduleId: c.moduleId,
    goalId: c.goalId,
    topicId: topic?.id ?? null,
    unitId: null,
    mockExamId: null,
    title: topic?.title ?? null,
    minutes,
    done: false,
  }
}

// ---- one course -------------------------------------------------------------------

type CourseRun = { tasks: PlannedTask[]; plan: CoursePlan }

function planCourse(
  c: BackwardsCourse,
  dates: readonly string[],
  cap: readonly number[],
  rawAvailable: { minutes: number; days: number },
  cfg: BackwardsConfig
): CourseRun {
  const n = dates.length
  const ordered = orderTopics(c.topics)
  const fw = FORMAT_WEIGHTS[c.format ?? "written"]
  const learnTotal = ordered.reduce((s, t) => s + Math.max(0, Math.round(t.learnMin)), 0)
  const simTotal = Math.round(ordered.reduce((s, t) => s + Math.max(0, t.simulateMin), 0) * fw.simulate)

  const T = n >= 10 ? 2 : n >= 5 ? 1 : 0
  const usable = cap.map((m, i) => (i >= n - T ? Math.floor(m * cfg.taperShare) : m))
  const preTaper = n - T

  // Windows (indices into dates).
  let simDays = 0
  if (simTotal > 0 && preTaper > 0) {
    const avg = usable.slice(0, preTaper).reduce((s, x) => s + x, 0) / preTaper
    simDays = clamp(Math.ceil(simTotal / Math.max(avg * SIM_DAY_SHARE, 1)), 1, Math.max(1, Math.floor(preTaper * cfg.simShare)))
    if (learnTotal > 0 && preTaper > 1 && preTaper - simDays < 1) simDays = preTaper - 1
  }
  const simStart = preTaper - simDays
  const learnEnd = simDays > 0 && simStart >= 1 ? simStart - 1 : preTaper - 1

  const chunks = chunkTopics(ordered, cfg.learnChunkMin)
  const topicById = new Map(ordered.map((t) => [t.id, t]))

  // Pass 1: where would the introductions fall (no review reserved)? Feeds the review forecast.
  const pass1 = placeLearn(chunks, usable.slice(0, preTaper), learnEnd, preTaper - 1, cfg.minPieceMin)
  const intro: Record<string, number> = {}
  for (const p of pass1.placed) {
    const d = dates[p.day]!
    intro[d] = (intro[d] ?? 0) + (chunks[p.chunk]!.elements * p.minutes) / chunks[p.chunk]!.minutes
  }
  const forecast = forecastReviewMinutes({
    dates,
    dueCounts: c.dueCounts,
    introductions: intro,
    secondsPerReview: c.secondsPerReview,
  })

  // Daily review budget with carry-over.
  const review = new Array<number>(n).fill(0)
  let carry = 0
  for (let i = 0; i < n; i++) {
    const demand = forecast[i]! + carry
    const lim = i >= n - T ? usable[i]! : Math.floor(usable[i]! * cfg.reviewShareCap)
    const b = demand < 0.5 ? 0 : Math.min(lim, Math.round(demand))
    review[i] = b
    carry = Math.max(0, demand - b)
  }
  const reviewRequired = Math.round(forecast.reduce((s, x) => s + x, 0))
  const reviewShort = Math.round(carry)

  const room = usable.map((u, i) => u - review[i]!)
  const out: PlannedTask[] = []
  let simShort = 0

  // Simulate: mock exams spaced from the back, the rest as exam-format units.
  if (simTotal > 0 && simDays > 0) {
    const mockLen = c.mockMinutes && c.mockMinutes > 0 ? c.mockMinutes : cfg.defaultMockMinutes
    const mockBudget = simTotal * fw.mockShare
    const nMocks = mockBudget >= mockLen * 0.5 ? clamp(Math.round(mockBudget / mockLen), 1, simDays) : 0
    const simEnd = preTaper - 1
    const mockDays = new Set<number>()
    for (let k = 0; k < nMocks; k++) {
      mockDays.add(simEnd - (nMocks === 1 ? 0 : Math.round((k * (simDays - 1)) / (nMocks - 1))))
    }
    let placedSim = 0
    let k = 0
    for (const di of [...mockDays].sort((a, b) => a - b)) {
      const m = Math.min(mockLen, room[di]!)
      if (m < cfg.minPieceMin) continue
      out.push(task(c, dates[di]!, "mock_exam", "simulate", String(k++), m))
      room[di]! -= m
      placedSim += m
    }
    // Practice units for the rest, heavy topics first, spread over the window.
    const rest = Math.max(0, simTotal - placedSim)
    const unitTopics = ordered
      .filter((t) => t.simulateMin > 0)
      .sort((a, b) => b.weight - a.weight || a.order - b.order || cmp(a.id, b.id))
    if (rest > 0 && unitTopics.length > 0) {
      const winRoom = room.slice(simStart, preTaper).reduce((s, x) => s + Math.max(0, x), 0)
      let toPlace = rest
      let cursor = 0
      for (let di = simStart; di < preTaper && toPlace > 0; di++) {
        const share = winRoom > 0 ? Math.round((rest * Math.max(0, room[di]!)) / winRoom) : 0
        let m = Math.min(di === preTaper - 1 ? room[di]! : share, room[di]!, toPlace)
        while (m >= cfg.minPieceMin) {
          const piece = Math.min(m, cfg.learnChunkMin)
          const t = unitTopics[cursor++ % unitTopics.length]!
          const same = out.find((x) => x.id === `${c.moduleId}:${dates[di]}:unit:${t.id}`)
          if (same) same.minutes += piece
          else out.push(task(c, dates[di]!, "unit", "simulate", t.id, piece, t))
          room[di]! -= piece
          toPlace -= piece
          placedSim += piece
          m -= piece
        }
      }
    }
    simShort = Math.max(0, simTotal - placedSim)
  } else if (simTotal > 0) {
    simShort = simTotal
  }

  // Learn, final: proportional to what the review budget and simulate left, overflowing into the simulate days.
  const pass2 = placeLearn(chunks, room, learnEnd, preTaper - 1, cfg.minPieceMin)
  const learnByKey = new Map<string, PlannedTask>()
  for (const p of pass2.placed) {
    const t = topicById.get(chunks[p.chunk]!.topicId)!
    const d = dates[p.day]!
    const key = `${d}:${t.id}`
    const existing = learnByKey.get(key)
    if (existing) existing.minutes += p.minutes
    else {
      const made = task(c, d, "learn_topic", "learn", t.id, p.minutes, t)
      learnByKey.set(key, made)
      out.push(made)
    }
  }
  const unplacedByTopic = new Map<string, number>()
  for (const u of pass2.unplaced) {
    const id = chunks[u.chunk]!.topicId
    unplacedByTopic.set(id, (unplacedByTopic.get(id) ?? 0) + u.minutes)
  }
  const learnShort = [...unplacedByTopic.values()].reduce((s, x) => s + x, 0)

  // Review tasks.
  for (let i = 0; i < n; i++) {
    if (review[i]! > 0) {
      out.push(task(c, dates[i]!, "review", i >= n - T ? "taper" : "consolidate", "daily", review[i]!))
    }
  }

  // Phase windows.
  const sumPhase = (phase: PlanPhase) => out.filter((t) => t.phase === phase).reduce((s, t) => s + t.minutes, 0)
  const phases: PhaseWindow[] = []
  if (n > 0) {
    if (learnTotal > 0 && learnEnd >= 0) {
      phases.push({ phase: "learn", from: dates[0]!, to: dates[Math.min(preTaper - 1, Math.max(learnEnd, ...pass2.placed.map((p) => p.day)))]!, plannedMin: sumPhase("learn"), requiredMin: learnTotal })
    }
    const firstReview = review.findIndex((x, i) => x > 0 && i < preTaper)
    if (firstReview >= 0) {
      phases.push({ phase: "consolidate", from: dates[firstReview]!, to: dates[preTaper - 1]!, plannedMin: sumPhase("consolidate"), requiredMin: reviewRequired })
    }
    if (simDays > 0) {
      phases.push({ phase: "simulate", from: dates[simStart]!, to: dates[preTaper - 1]!, plannedMin: sumPhase("simulate"), requiredMin: simTotal })
    }
    if (T > 0) {
      phases.push({ phase: "taper", from: dates[n - T]!, to: dates[n - 1]!, plannedMin: sumPhase("taper"), requiredMin: sumPhase("taper") })
    }
  }

  const planned = out.reduce((s, t) => s + t.minutes, 0)
  const short = learnShort + simShort + reviewShort
  let shortfall: Shortfall | null = null
  if (short > 0) {
    const gap = learnShort
    const drop: Shortfall["fixes"]["dropTopics"] = []
    if (gap > 0) {
      let acc = 0
      const cheapest = [...ordered]
        .filter((t) => t.learnMin > 0)
        .sort((a, b) => a.weight - b.weight || b.learnMin - a.learnMin || cmp(a.id, b.id))
      for (const t of cheapest) {
        if (acc >= gap) break
        drop.push({ id: t.id, title: t.title, weight: t.weight, minutes: Math.round(t.learnMin) })
        acc += t.learnMin
      }
    }
    shortfall = {
      minutes: short,
      learnMin: learnShort,
      reviewMin: reviewShort,
      simulateMin: simShort,
      unplacedTopicIds: ordered.filter((t) => unplacedByTopic.has(t.id)).map((t) => t.id),
      fixes: {
        extraMinutesPerDay: Math.ceil(short / Math.max(1, rawAvailable.days)),
        availableDays: rawAvailable.days,
        dropTopics: drop,
      },
    }
  }
  const firstTaskDay = out.map(taskDate).sort(cmp)[0] ?? null
  const util = rawAvailable.minutes > 0 ? planned / rawAvailable.minutes : short > 0 ? 1 : 0
  return {
    tasks: out,
    plan: {
      moduleId: c.moduleId,
      goalId: c.goalId,
      examDate: c.examDate,
      status: short > 0 ? "infeasible" : util >= cfg.tightFrom ? "tight" : "on_track",
      startTarget: firstTaskDay,
      phases,
      required: {
        learn: learnTotal,
        review: reviewRequired,
        simulate: simTotal,
        total: learnTotal + reviewRequired + simTotal,
      },
      plannedMin: planned,
      availableMin: rawAvailable.minutes,
      availableDays: rawAvailable.days,
      shortfall,
    },
  }
}

// ---- all courses ------------------------------------------------------------------

export function planBackwards(input: BackwardsInput): BackwardsPlan {
  const cfg: BackwardsConfig = { ...BACKWARDS_DEFAULTS, ...input.config }
  const kept = input.kept ?? []
  const keptByDate = new Map<string, PlannedTask[]>()
  for (const t of kept) {
    const date = taskDate(t)
    const list = keptByDate.get(date) ?? []
    list.push(t)
    keptByDate.set(date, list)
  }
  const rawByDate = new Map<string, number>()
  for (const d of input.days) {
    if (d.date < input.today) continue
    rawByDate.set(d.date, Math.max(0, Math.floor(d.minutes)))
  }
  const capByDate = new Map<string, number>()
  for (const [date, m] of rawByDate) {
    const keptMin = (keptByDate.get(date) ?? []).reduce((s, t) => s + t.minutes, 0)
    capByDate.set(date, Math.max(0, m - keptMin))
  }
  const allDates = [...rawByDate.keys()].sort(cmp)

  const courses = [...input.courses].sort(
    (a, b) => cmp(a.examDate, b.examDate) || cmp(a.moduleId, b.moduleId) || cmp(a.goalId ?? "", b.goalId ?? "")
  )
  const past: CoursePlan[] = []
  type Active = { c: BackwardsCourse; dates: string[]; need: number; rem: number; raw: { minutes: number; days: number } }
  const actives: Active[] = []
  for (const c of courses) {
    if (c.examDate <= input.today) {
      past.push(emptyPlan(c, "past"))
      continue
    }
    const dates = allDates.filter((d) => d < c.examDate && (capByDate.get(d) ?? 0) > 0)
    const raw = { minutes: dates.reduce((s, d) => s + capByDate.get(d)!, 0), days: dates.length }
    // Isolated run on the whole capacity: the minutes this course needs.
    const iso = planCourse(c, dates, dates.map((d) => capByDate.get(d)!), raw, cfg)
    const need = iso.plan.required.total
    actives.push({ c, dates, need, rem: need, raw })
  }

  // Stage A: who gets how much of each day.
  const alloc = new Map<Active, Map<string, number>>()
  for (const a of actives) alloc.set(a, new Map())
  const capFrom = (a: Active, date: string) =>
    a.dates.reduce((s, d) => (d >= date ? s + (capByDate.get(d) ?? 0) : s), 0)
  for (const date of allDates) {
    const cDay = capByDate.get(date) ?? 0
    if (cDay <= 0) continue
    const act = actives.filter((a) => a.c.examDate > date && a.rem > 0.5 && a.dates.includes(date))
    if (act.length === 0) continue
    const rate = new Map<Active, number>()
    for (const a of act) {
      const left = capFrom(a, date)
      rate.set(a, left <= 0 ? 1 : Math.min(1, a.rem / left))
    }
    const prio = [...act].sort(
      (x, y) => cmp(x.c.examDate, y.c.examDate) || y.rem - x.rem || cmp(x.c.moduleId, y.c.moduleId) || cmp(x.c.goalId ?? "", y.c.goalId ?? "")
    )
    const sumRate = prio.reduce((s, a) => s + rate.get(a)!, 0)
    const share = new Map<Active, number>()
    if (sumRate <= 1) {
      let given = 0
      for (const a of prio) {
        const s = Math.floor((cDay * rate.get(a)!) / sumRate)
        share.set(a, s)
        given += s
      }
      for (let i = 0; given < cDay; i = (i + 1) % prio.length) {
        share.set(prio[i]!, share.get(prio[i]!)! + 1)
        given++
      }
    } else {
      let left = cDay
      const floorEach = Math.min(
        Math.max(Math.min(cfg.fairnessFloorMin, cDay), Math.ceil(cDay * cfg.fairnessFloorShare)),
        Math.floor(cDay / prio.length)
      )
      const demand = new Map<Active, number>()
      for (const a of prio) {
        const d = Math.min(cDay, Math.max(1, Math.floor(rate.get(a)! * cDay)))
        demand.set(a, d)
        const f = Math.min(d, floorEach)
        share.set(a, f)
        left -= f
      }
      for (const a of prio) {
        if (left <= 0) break
        const more = Math.min(left, demand.get(a)! - share.get(a)!)
        if (more > 0) {
          share.set(a, share.get(a)! + more)
          left -= more
        }
      }
    }
    for (const a of prio) {
      const s = share.get(a) ?? 0
      if (s > 0) alloc.get(a)!.set(date, s)
      a.rem -= Math.min(s, rate.get(a)! * cDay)
    }
  }

  // Stage B: each course plans inside its share.
  const plans: CoursePlan[] = [...past]
  const byDate = new Map<string, PlannedTask[]>()
  for (const [date, list] of keptByDate) byDate.set(date, [...list])
  for (const a of actives) {
    const mine = alloc.get(a)!
    const dates = a.dates.filter((d) => (mine.get(d) ?? 0) > 0)
    const run = planCourse(a.c, dates, dates.map((d) => mine.get(d)!), a.raw, cfg)
    plans.push(run.plan)
    for (const t of run.tasks) {
      const date = taskDate(t)
      byDate.set(date, [...(byDate.get(date) ?? []), t])
    }
  }

  const rank: Record<PlannedTaskType, number> = { review: 0, learn_topic: 1, unit: 2, mock_exam: 3 }
  const days: PlanDayOut[] = [...byDate.entries()]
    .sort((x, y) => cmp(x[0], y[0]))
    .map(([date, tasks]) => {
      // Stable on purpose: learn tasks keep their prerequisite order inside a day.
      const sorted = [...tasks].sort(
        (x, y) => Number(y.done) - Number(x.done) || rank[x.type] - rank[y.type] || cmp(x.moduleId, y.moduleId)
      )
      return {
        date,
        tasks: sorted,
        plannedMin: sorted.reduce((s, t) => s + t.minutes, 0),
        doneMin: sorted.filter((t) => t.done).reduce((s, t) => s + t.minutes, 0),
        capacityMin: rawByDate.get(date) ?? 0,
      }
    })
  plans.sort((x, y) => cmp(x.examDate, y.examDate) || cmp(x.moduleId, y.moduleId))
  return { days, courses: plans }
}

function emptyPlan(c: BackwardsCourse, status: CoursePlan["status"]): CoursePlan {
  return {
    moduleId: c.moduleId,
    goalId: c.goalId,
    examDate: c.examDate,
    status,
    startTarget: null,
    phases: [],
    required: { learn: 0, review: 0, simulate: 0, total: 0 },
    plannedMin: 0,
    availableMin: 0,
    availableDays: 0,
    shortfall: null,
  }
}

/** Day key of a task id (`<moduleId>:<date>:...`). */
export function taskDate(t: Pick<PlannedTask, "id">): string {
  return /:(\d{4}-\d{2}-\d{2}):/.exec(t.id)?.[1] ?? ""
}
