import { describe, expect, it } from "vitest"
import {
  FORMAT_WEIGHTS,
  orderTopics,
  planBackwards,
  taskDate,
  type BackwardsCourse,
  type BackwardsInput,
  type BackwardsTopic,
  type PlannedTask,
} from "./backwards"
import { forecastReviewMinutes } from "./review-forecast"

const DAY = 86_400_000
const key = (n: number) => new Date(n * DAY).toISOString().slice(0, 10)
const base = Math.round(Date.parse("2026-03-02T00:00:00Z") / DAY) // a Monday
const day = (offset: number) => key(base + offset)

/** Deterministic pseudo-random numbers (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function topic(id: string, over: Partial<BackwardsTopic> = {}): BackwardsTopic {
  return { id, title: `T ${id}`, weight: 5, prerequisites: [], order: 0, learnMin: 60, simulateMin: 15, elementsToIntroduce: 12, ...over }
}

function course(over: Partial<BackwardsCourse> & { moduleId: string; examDate: string }): BackwardsCourse {
  return {
    goalId: `g-${over.moduleId}`,
    format: "written",
    mockMinutes: 60,
    topics: [topic("a"), topic("b", { prerequisites: ["a"], order: 1 }), topic("c", { prerequisites: ["b"], order: 2 })],
    dueCounts: {},
    secondsPerReview: 30,
    ...over,
  }
}

function days(n: number, minutes = 120, from = 0, skip: number[] = []) {
  return Array.from({ length: n }, (_, i) => ({ date: day(from + i), minutes: skip.includes(from + i) ? 0 : minutes }))
}

const input = (over: Partial<BackwardsInput> & Pick<BackwardsInput, "courses" | "days">): BackwardsInput => ({
  today: day(0),
  ...over,
})

const all = (plan: ReturnType<typeof planBackwards>) => plan.days.flatMap((d) => d.tasks.map((t) => ({ ...t, date: d.date })))

describe("orderTopics", () => {
  it("puts prerequisites first and breaks ties by learner order", () => {
    const o = orderTopics([
      topic("z", { prerequisites: ["a"], order: 0 }),
      topic("a", { order: 5 }),
      topic("m", { order: 1 }),
    ])
    expect(o.map((t) => t.id)).toEqual(["m", "a", "z"])
  })
  it("survives cycles and unknown prerequisites", () => {
    const o = orderTopics([topic("a", { prerequisites: ["b", "ghost"] }), topic("b", { prerequisites: ["a"], order: 1 })])
    expect(o.map((t) => t.id).sort()).toEqual(["a", "b"])
  })
})

describe("backwards plan: a simple course", () => {
  const plan = planBackwards(
    input({
      days: days(28),
      courses: [
        course({
          moduleId: "m1",
          examDate: day(28),
          topics: [topic("a", { simulateMin: 40 }), topic("b", { prerequisites: ["a"], order: 1, simulateMin: 40 }), topic("c", { prerequisites: ["b"], order: 2, simulateMin: 40 })],
        }),
      ],
    })
  )
  const tasks = all(plan)
  const cp = plan.courses[0]!

  it("is on track and reports phases from learn to taper", () => {
    expect(cp.status).not.toBe("infeasible")
    expect(cp.shortfall).toBeNull()
    expect(cp.phases.map((p) => p.phase)).toEqual(["learn", "consolidate", "simulate", "taper"])
    const [learn, , sim, taper] = cp.phases
    expect(learn!.from).toBe(day(0))
    expect(sim!.to < taper!.from).toBe(true)
    expect(taper!.to).toBe(day(27))
  })

  it("places all learn minutes and never plans the exam day", () => {
    const learn = tasks.filter((t) => t.type === "learn_topic").reduce((s, t) => s + t.minutes, 0)
    expect(learn).toBe(180)
    expect(tasks.every((t) => t.date < day(28))).toBe(true)
  })

  it("spreads learning evenly instead of piling it up before the exam", () => {
    const learnDays = new Set(tasks.filter((t) => t.type === "learn_topic").map((t) => t.date))
    expect(learnDays.size).toBeGreaterThanOrEqual(5)
    expect(cp.startTarget! <= day(5)).toBe(true)
  })

  it("keeps the last days for review only (taper) and mocks before that", () => {
    const lastTwo = tasks.filter((t) => t.date >= day(26))
    expect(lastTwo.every((t) => t.type === "review")).toBe(true)
    expect(tasks.some((t) => t.type === "mock_exam")).toBe(true)
    const lastMock = tasks.filter((t) => t.type === "mock_exam").map((t) => t.date).sort().pop()!
    expect(lastMock < day(26)).toBe(true)
  })

  it("keeps the task kinds of the data model", () => {
    for (const t of tasks) {
      if (t.type === "learn_topic") expect(t.kind).toBe("learn")
      if (t.type === "mock_exam" || t.type === "unit") expect(t.kind).toBe("simulate")
      if (t.type === "review") expect(["consolidate", "review"]).toContain(t.kind)
    }
  })
})

describe("backwards plan: properties", () => {
  function scenario(seed: number): BackwardsInput {
    const r = rng(seed)
    const nDays = 12 + Math.floor(r() * 40)
    const skip = Array.from({ length: Math.floor(r() * 6) }, () => Math.floor(r() * nDays))
    const nCourses = 1 + Math.floor(r() * 3)
    const courses: BackwardsCourse[] = []
    for (let c = 0; c < nCourses; c++) {
      const nTopics = 2 + Math.floor(r() * 8)
      const topics: BackwardsTopic[] = []
      for (let i = 0; i < nTopics; i++) {
        const prereqs: string[] = []
        if (i > 0 && r() < 0.6) prereqs.push(`t${c}-${Math.floor(r() * i)}`)
        topics.push(
          topic(`t${c}-${i}`, {
            prerequisites: prereqs,
            // The learner order is deliberately NOT the prerequisite order.
            order: Math.floor(r() * 20),
            weight: 1 + Math.floor(r() * 10),
            learnMin: [0, 20, 45, 60, 90][Math.floor(r() * 5)]!,
            simulateMin: Math.floor(r() * 30),
          })
        )
      }
      courses.push(
        course({
          moduleId: `m${c}`,
          examDate: day(8 + Math.floor(r() * (nDays - 7))),
          topics,
          format: (Object.keys(FORMAT_WEIGHTS) as (keyof typeof FORMAT_WEIGHTS)[])[Math.floor(r() * 7)]!,
          dueCounts: Object.fromEntries(Array.from({ length: 5 }, () => [day(Math.floor(r() * 20) - 3), 1 + Math.floor(r() * 30)])),
        })
      )
    }
    return { today: day(0), days: days(nDays + 8, 30 + Math.floor(r() * 150), 0, skip), courses }
  }

  const seeds = Array.from({ length: 60 }, (_, i) => i + 1)

  it("never schedules a topic before its prerequisites", () => {
    for (const seed of seeds) {
      const inp = scenario(seed)
      const plan = planBackwards(inp)
      const t = all(plan).filter((x) => x.type === "learn_topic")
      for (const c of inp.courses) {
        const byTopic = new Map<string, string[]>()
        for (const x of t.filter((y) => y.moduleId === c.moduleId)) {
          byTopic.set(x.topicId!, [...(byTopic.get(x.topicId!) ?? []), x.date])
        }
        for (const tp of orderTopics(c.topics)) {
          for (const pre of tp.prerequisites) {
            const a = byTopic.get(pre)
            const b = byTopic.get(tp.id)
            if (!a || !b) continue
            // Skip pairs inside a cycle (none are generated, prerequisites point backwards in index).
            expect(a.sort().at(-1)! <= b.sort()[0]!, `seed ${seed} ${pre} -> ${tp.id}`).toBe(true)
          }
        }
      }
    }
  })

  it("never uses a day without capacity and never exceeds a day's capacity", () => {
    for (const seed of seeds) {
      const inp = scenario(seed)
      const cap = new Map(inp.days.map((d) => [d.date, d.minutes]))
      for (const d of planBackwards(inp).days) {
        expect(d.plannedMin, `seed ${seed} ${d.date}`).toBeLessThanOrEqual(cap.get(d.date) ?? 0)
        if ((cap.get(d.date) ?? 0) === 0) expect(d.tasks).toHaveLength(0)
      }
    }
  })

  it("never schedules on or after the exam day of the course", () => {
    for (const seed of seeds) {
      const inp = scenario(seed)
      const exam = new Map(inp.courses.map((c) => [c.moduleId, c.examDate]))
      for (const t of all(planBackwards(inp))) expect(t.date < exam.get(t.moduleId)!).toBe(true)
    }
  })

  it("places every required minute or reports the shortfall", () => {
    for (const seed of seeds) {
      const inp = scenario(seed)
      const plan = planBackwards(inp)
      for (const c of plan.courses) {
        const mine = all(plan).filter((t) => t.moduleId === c.moduleId)
        const planned = (type: PlannedTask["type"]) => mine.filter((t) => t.type === type).reduce((s, t) => s + t.minutes, 0)
        if (c.status === "infeasible") {
          expect(c.shortfall, `seed ${seed}`).not.toBeNull()
          expect(c.shortfall!.minutes).toBeGreaterThan(0)
          expect(c.shortfall!.fixes.extraMinutesPerDay).toBeGreaterThan(0)
        } else {
          expect(c.shortfall).toBeNull()
          expect(planned("learn_topic"), `seed ${seed} ${c.moduleId}`).toBe(c.required.learn)
        }
        // What is planned plus what is reported missing accounts for the learn minutes.
        const missingLearn = c.shortfall?.learnMin ?? 0
        expect(planned("learn_topic") + missingLearn).toBe(c.required.learn)
      }
    }
  })

  it("is deterministic and stable under re-run", () => {
    for (const seed of seeds.slice(0, 20)) {
      const inp = scenario(seed)
      const a = planBackwards(inp)
      const b = planBackwards(structuredClone(inp))
      expect(JSON.stringify(b)).toBe(JSON.stringify(a))
    }
  })

  it("gives every competing course with need a share of the days (fairness floor)", () => {
    for (const seed of seeds) {
      const inp = scenario(seed)
      const plan = planBackwards(inp)
      for (const c of plan.courses) {
        if (c.status === "past" || c.required.total === 0) continue
        if (c.availableDays === 0) continue
        expect(c.plannedMin, `seed ${seed} ${c.moduleId} starved`).toBeGreaterThan(0)
      }
    }
  })
})

describe("backwards plan: competing exams", () => {
  const topics = (prefix: string, learnMin: number) =>
    [topic(`${prefix}1`, { learnMin }), topic(`${prefix}2`, { learnMin, order: 1 })]
  const inp = input({
    days: days(20, 90),
    courses: [
      course({ moduleId: "near", examDate: day(10), topics: topics("n", 120) }),
      course({ moduleId: "far", examDate: day(20), topics: topics("f", 300) }),
    ],
  })
  const plan = planBackwards(inp)

  it("serves the nearer exam first without starving the other", () => {
    const early = all(plan).filter((t) => t.date < day(5))
    const near = early.filter((t) => t.moduleId === "near").reduce((s, t) => s + t.minutes, 0)
    const far = early.filter((t) => t.moduleId === "far").reduce((s, t) => s + t.minutes, 0)
    expect(near).toBeGreaterThan(0)
    expect(far).toBeGreaterThan(0)
  })

  it("never double-books a day", () => {
    for (const d of plan.days) expect(d.plannedMin).toBeLessThanOrEqual(90)
  })

  it("the course with the exam first finishes learning before its exam", () => {
    const near = plan.courses.find((c) => c.moduleId === "near")!
    expect(near.shortfall).toBeNull()
    const lastLearn = all(plan).filter((t) => t.moduleId === "near" && t.type === "learn_topic").map((t) => t.date).sort().pop()!
    expect(lastLearn < day(10)).toBe(true)
  })

  it("gives a starving course its floor when the days are oversubscribed", () => {
    const heavy = planBackwards(
      input({
        days: days(12, 60),
        courses: [
          course({ moduleId: "a", examDate: day(6), topics: [topic("a1", { learnMin: 600 })] }),
          course({ moduleId: "b", examDate: day(12), topics: [topic("b1", { learnMin: 600 })] }),
        ],
      })
    )
    const b = all(heavy).filter((t) => t.moduleId === "b").reduce((s, t) => s + t.minutes, 0)
    expect(b).toBeGreaterThan(0)
    expect(heavy.courses.every((c) => c.status === "infeasible")).toBe(true)
  })
})

describe("backwards plan: infeasible", () => {
  const plan = planBackwards(
    input({
      days: days(7, 30),
      courses: [
        course({
          moduleId: "m",
          examDate: day(7),
          topics: [
            topic("a", { learnMin: 300, weight: 9 }),
            topic("b", { learnMin: 300, weight: 2, order: 1 }),
            topic("c", { learnMin: 300, weight: 5, order: 2 }),
          ],
        }),
      ],
    })
  )
  const cp = plan.courses[0]!

  it("reports the shortfall and is explicit about it", () => {
    expect(cp.status).toBe("infeasible")
    expect(cp.shortfall!.learnMin).toBeGreaterThan(0)
    expect(cp.shortfall!.unplacedTopicIds.length).toBeGreaterThan(0)
  })

  it("names the cheapest fixes: minutes per day and low-weight topics to drop", () => {
    const f = cp.shortfall!.fixes
    expect(f.extraMinutesPerDay).toBeGreaterThan(0)
    expect(f.availableDays).toBe(7)
    expect(f.dropTopics[0]!.id).toBe("b") // lowest weight first
    expect(f.dropTopics.reduce((s, t) => s + t.minutes, 0)).toBeGreaterThanOrEqual(cp.shortfall!.learnMin)
  })
})

describe("backwards plan: blackout, kept work, past exams", () => {
  it("plans nothing on a blackout day", () => {
    const plan = planBackwards(input({ days: days(20, 90, 0, [3, 4, 5]), courses: [course({ moduleId: "m", examDate: day(20) })] }))
    for (const d of plan.days) if ([3, 4, 5].map(day).includes(d.date)) throw new Error("planned on blackout")
  })

  it("keeps done work and takes its minutes out of the day", () => {
    const keptTask: PlannedTask = {
      id: `m:${day(2)}:learn_topic:a`,
      kind: "learn",
      type: "learn_topic",
      phase: "learn",
      moduleId: "m",
      topicId: "a",
      minutes: 60,
      done: true,
    }
    const plan = planBackwards(
      input({ days: days(20, 90), courses: [course({ moduleId: "m", examDate: day(20), topics: [topic("a", { learnMin: 0 })] })], kept: [keptTask] })
    )
    const d = plan.days.find((x) => x.date === day(2))!
    expect(d.tasks.find((t) => t.id === keptTask.id)?.done).toBe(true)
    expect(d.plannedMin).toBeLessThanOrEqual(90)
    expect(d.doneMin).toBe(60)
  })

  it("skips an exam that has passed", () => {
    const plan = planBackwards(input({ days: days(5), courses: [course({ moduleId: "m", examDate: day(0) })] }))
    expect(plan.days).toHaveLength(0)
    expect(plan.courses[0]!.status).toBe("past")
  })

  it("rebalance: after missing days each remaining day grows, nothing is dropped", () => {
    const courses = [course({ moduleId: "m", examDate: day(28), topics: [topic("a", { learnMin: 400 }), topic("b", { learnMin: 400, order: 1 })] })]
    const before = planBackwards(input({ days: days(28, 180), courses }))
    const after = planBackwards({ today: day(3), days: days(25, 180, 3), courses })
    const avg = (p: typeof before, from: string) => {
      const ds = p.days.filter((d) => d.date >= from)
      return ds.reduce((s, d) => s + d.plannedMin, 0) / ds.length
    }
    expect(avg(after, day(3))).toBeGreaterThan(avg(before, day(3)))
    expect(after.courses[0]!.shortfall).toBeNull()
    const learn = (p: typeof before) => all(p).filter((t) => t.type === "learn_topic").reduce((s, t) => s + t.minutes, 0)
    expect(learn(after)).toBe(learn(before))
  })
})

describe("backwards plan: the exam format weights the simulate phase", () => {
  const run = (format: BackwardsCourse["format"]) =>
    all(planBackwards(input({ days: days(30), courses: [course({ moduleId: "m", examDate: day(30), format, topics: [topic("a", { learnMin: 60, simulateMin: 120 })] })] })))
  it("written: mock exams; oral: practice units, hardly any mock; open book needs less", () => {
    const sim = (f: BackwardsCourse["format"]) => run(f).filter((t) => t.phase === "simulate")
    const mocks = (f: BackwardsCourse["format"]) => sim(f).filter((t) => t.type === "mock_exam").reduce((s, t) => s + t.minutes, 0)
    expect(mocks("written")).toBeGreaterThan(mocks("oral"))
    const total = (f: BackwardsCourse["format"]) => sim(f).reduce((s, t) => s + t.minutes, 0)
    expect(total("open_book")).toBeLessThan(total("written"))
  })
})

describe("review forecast", () => {
  it("counts due states on their day, overdue ones on the first day, and follow-ups", () => {
    const dates = [day(0), day(1), day(2), day(3), day(4), day(5)]
    const f = forecastReviewMinutes({
      dates,
      dueCounts: { [day(-4)]: 60, [day(2)]: 30 },
      introductions: {},
      secondsPerReview: 60,
    })
    expect(f[0]).toBe(60)
    expect(f[2]).toBe(30)
    expect(f[4]).toBe(60) // overdue state comes up again after 4 days
  })

  it("carries a review on a day without capacity to the next plan day and drops those after the exam", () => {
    const f = forecastReviewMinutes({ dates: [day(0), day(3)], dueCounts: { [day(1)]: 10, [day(9)]: 5 }, introductions: {}, secondsPerReview: 60 })
    expect(f).toEqual([0, 10])
  })

  it("introductions feed the next days", () => {
    const f = forecastReviewMinutes({ dates: [day(0), day(1), day(2)], dueCounts: {}, introductions: { [day(0)]: 20 }, secondsPerReview: 30 })
    expect(f[1]).toBe(10)
  })
})

describe("backwards plan: day boundaries are plain local day keys", () => {
  it("is unaffected by a DST change inside the horizon (days are calendar keys)", () => {
    // 2026-03-29 is the European spring-forward day.
    const start = "2026-03-25"
    const mk = (o: number) => new Date(Date.parse(`${start}T00:00:00Z`) + o * DAY).toISOString().slice(0, 10)
    const plan = planBackwards({
      today: start,
      days: Array.from({ length: 10 }, (_, i) => ({ date: mk(i), minutes: 60 })),
      courses: [course({ moduleId: "m", examDate: mk(10) })],
    })
    const ds = plan.days.map((d) => d.date)
    expect(ds).toContain("2026-03-29")
    expect(new Set(ds).size).toBe(ds.length)
    expect(ds.every((d) => d >= start && d < mk(10))).toBe(true)
    expect(taskDate(plan.days[0]!.tasks[0]!)).toBe(plan.days[0]!.date)
  })
})
