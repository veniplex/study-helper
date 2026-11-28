/**
 * Test support only (never imported by app code): builds the SQL for a large,
 * realistic 1.x dataset that is loaded on top of the genuine 1.2.4 schema and
 * seed (see migration.db.test.ts for the procedure).
 *
 * Card histories are simulated with the app's own FSRS scheduler
 * (`scheduleReview`, fuzz on), so every flashcard's FSRS columns are exactly
 * what 1.x would have stored after its review_log — not invented numbers.
 * Deterministic for a given seed and anchor time.
 */
import { scheduleReview, type CardSchedulingFields, type ReviewRating } from "@/lib/learning/fsrs"

export const FIXTURE_USER_ID = "k2-heavy-user"
export const FIXTURE_IDS = {
  program: "k2-prog",
  semester: "k2-sem",
  moduleA: "k2-mod-a",
  moduleB: "k2-mod-b",
  deckModule: "k2-deck-module",
  deckNoModule: "k2-deck-nomodule",
  deckMistakes: "k2-deck-mistakes",
  deckAnki: "k2-deck-anki",
  quizModule: "k2-quiz-module",
  quizNoModule: "k2-quiz-nomodule",
  goalExam: "k2-goal-exam",
  goalOral: "k2-goal-oral",
} as const

/** Mulberry32: tiny seeded PRNG, enough for test data. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const q = (v: string | null) => (v == null ? "NULL" : `'${v.replace(/'/g, "''")}'`)
const ts = (d: Date | null) => (d == null ? "NULL" : `'${d.toISOString()}'`)

type Card = { id: string; deckId: string; front: string; back: string; createdAt: Date } & CardSchedulingFields
type Review = { id: string; cardId: string; rating: number; at: Date }

const EMPTY = (due: Date): CardSchedulingFields => ({
  due,
  stability: 0,
  difficulty: 0,
  elapsedDays: 0,
  scheduledDays: 0,
  learningSteps: 0,
  reps: 0,
  lapses: 0,
  state: 0,
  lastReview: null,
})

export type FixtureStats = {
  cards: number
  reviews: number
  byState: Record<number, number>
  questions: number
  quizAttempts: number
  answers: number
}

export function buildLegacyFixtureSql(anchor: Date, seed = 42): { sql: string; stats: FixtureStats } {
  const rand = rng(seed)
  const DAY = 86_400_000
  const out: string[] = []
  const U = FIXTURE_USER_ID
  const I = FIXTURE_IDS
  let n = 0
  const id = (p: string) => `${p}-${(++n).toString(36).padStart(6, "0")}`

  out.push(
    `INSERT INTO "user" (id, name, email, email_verified, role) VALUES (${q(U)}, 'K2 Heavy', 'k2-heavy@example.com', true, 'user');`,
    `INSERT INTO degree_program (id, user_id, name) VALUES (${q(I.program)}, ${q(U)}, 'Informatik B.Sc.');`,
    `INSERT INTO semester (id, program_id, name) VALUES (${q(I.semester)}, ${q(I.program)}, 'WS 26/27');`,
    `INSERT INTO module (id, semester_id, name) VALUES (${q(I.moduleA)}, ${q(I.semester)}, 'Lineare Algebra'), (${q(I.moduleB)}, ${q(I.semester)}, 'Japanisch I');`,
    `INSERT INTO module_goal (id, module_id, type, due_date) VALUES (${q(I.goalExam)}, ${q(I.moduleA)}, 'exam', ${q(new Date(anchor.getTime() + 20 * DAY).toISOString().slice(0, 10))}), (${q(I.goalOral)}, ${q(I.moduleB)}, 'oral_exam', ${q(new Date(anchor.getTime() + 60 * DAY).toISOString().slice(0, 10))});`,
    `INSERT INTO deck (id, user_id, module_id, name, kind) VALUES
      (${q(I.deckModule)}, ${q(U)}, ${q(I.moduleA)}, 'LA Definitionen', 'normal'),
      (${q(I.deckNoModule)}, ${q(U)}, NULL, 'Allgemeinwissen', 'normal'),
      (${q(I.deckMistakes)}, ${q(U)}, ${q(I.moduleA)}, 'Fehler', 'mistakes'),
      (${q(I.deckAnki)}, ${q(U)}, ${q(I.moduleB)}, 'Kanji (Anki)', 'normal');`
  )

  const cards: Card[] = []
  const reviews: Review[] = []
  const ankiCreated = new Date(anchor.getTime() - 150 * DAY)

  function simulate(deckId: string, count: number, opts: { createdAt?: Date; front?: (i: number) => string }) {
    for (let i = 0; i < count; i++) {
      const createdAt = opts.createdAt ?? new Date(anchor.getTime() - (10 + rand() * 200) * DAY)
      let fields = EMPTY(createdAt)
      const cardId = id("card")
      // 15 % never reviewed, a long tail of heavily reviewed cards.
      const r = rand()
      const reviewsWanted = r < 0.15 ? 0 : r < 0.9 ? 1 + Math.floor(rand() * 12) : 20 + Math.floor(rand() * 50)
      let t = createdAt.getTime() + rand() * DAY
      for (let k = 0; k < reviewsWanted; k++) {
        if (t > anchor.getTime() - 60_000) break
        const roll = rand()
        const rating = (roll < 0.15 ? 1 : roll < 0.3 ? 2 : roll < 0.93 ? 3 : 4) as ReviewRating
        const at = new Date(t)
        fields = scheduleReview(fields, rating, at)
        reviews.push({ id: id("rl"), cardId, rating, at })
        // Next review roughly at the due date, sometimes early, sometimes late.
        const dueMs = fields.due.getTime()
        t = dueMs + (rand() - 0.3) * Math.max(10 * 60_000, (dueMs - at.getTime()) * 0.5)
        if (t <= at.getTime()) t = at.getTime() + 60_000
      }
      const front = opts.front ? opts.front(i) : `Frage ${cards.length + 1}: ${"Begriff ".repeat(1 + Math.floor(rand() * 3))}?`
      cards.push({ id: cardId, deckId, front, back: `Antwort ${cards.length + 1} — "Zitat" & 'Apostroph' ✓`, createdAt, ...fields })
    }
  }

  simulate(I.deckModule, 700, {
    front: (i) => (i === 0 ? `Sehr lange Frage ${"x".repeat(400)}` : `LA ${i}: Was ist ein Vektorraum (${i})?`),
  })
  simulate(I.deckNoModule, 400, {})
  simulate(I.deckMistakes, 30, { front: (i) => `Fehlerfrage ${i}` })
  simulate(I.deckAnki, 250, { createdAt: ankiCreated, front: (i) => `漢字 ${i}` })

  // Guarantee the rarer FSRS states exist: force a lapse on a few review cards
  // (review → again = relearning) and keep a couple in learning.
  let forcedRelearn = 0
  for (const c of cards) {
    if (forcedRelearn >= 25) break
    if (c.state === 2 && c.lastReview && c.deckId === I.deckNoModule) {
      const at = new Date(Math.max(c.lastReview.getTime() + 60_000, anchor.getTime() - 2 * 3600_000))
      if (at.getTime() >= anchor.getTime()) continue
      Object.assign(c, scheduleReview(c, 1, at))
      reviews.push({ id: id("rl"), cardId: c.id, rating: 1, at })
      forcedRelearn++
    }
  }
  let forcedLearn = 0
  for (const c of cards) {
    if (forcedLearn >= 10) break
    if (c.state === 0 && c.deckId === I.deckNoModule) {
      const at = new Date(anchor.getTime() - 3600_000)
      Object.assign(c, scheduleReview(c, 3, at))
      reviews.push({ id: id("rl"), cardId: c.id, rating: 3, at })
      forcedLearn++
    }
  }

  const byState: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 }
  for (const c of cards) byState[c.state] = (byState[c.state] ?? 0) + 1

  for (let i = 0; i < cards.length; i += 500) {
    const rows = cards.slice(i, i + 500).map(
      (c) =>
        `(${q(c.id)}, ${q(c.deckId)}, ${q(c.front)}, ${q(c.back)}, ${ts(c.due)}, ${c.stability}, ${c.difficulty}, ${c.elapsedDays}, ${c.scheduledDays}, ${c.learningSteps}, ${c.reps}, ${c.lapses}, ${c.state}, ${ts(c.lastReview)}, ${ts(c.createdAt)}, ${ts(c.createdAt)})`
    )
    out.push(
      `INSERT INTO flashcard (id, deck_id, front, back, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, created_at, updated_at) VALUES\n${rows.join(",\n")};`
    )
  }
  for (let i = 0; i < reviews.length; i += 1000) {
    const rows = reviews
      .slice(i, i + 1000)
      .map((r) => `(${q(r.id)}, ${q(r.cardId)}, ${q(U)}, ${r.rating}, ${ts(r.at)})`)
    out.push(`INSERT INTO review_log (id, card_id, user_id, rating, reviewed_at) VALUES\n${rows.join(",\n")};`)
  }

  // The Anki import: one INSERT (same created_at) followed by the audit entry
  // `importAnkiDeck` writes ("<deck> (+N Anki)").
  out.push(
    `INSERT INTO audit_log (id, user_id, actor, operation, entity_type, entity_id, entity_label, created_at) VALUES (${q(id("audit"))}, ${q(U)}, 'user', 'create', 'deck', ${q(I.deckAnki)}, 'Kanji (Anki) (+250 Anki)', ${ts(new Date(ankiCreated.getTime() + 180))});`
  )

  // Quizzes: MC and free text, attempts with every 1.x answer shape.
  out.push(
    `INSERT INTO quiz (id, user_id, module_id, title) VALUES (${q(I.quizModule)}, ${q(U)}, ${q(I.moduleA)}, 'LA Quiz'), (${q(I.quizNoModule)}, ${q(U)}, NULL, 'Allgemein Quiz');`
  )
  const questions: { id: string; quizId: string; kind: "multiple_choice" | "free_text"; correctIndex: number | null }[] = []
  const qRows: string[] = []
  for (const [quizId, mc, ft] of [
    [I.quizModule, 10, 5],
    [I.quizNoModule, 5, 0],
  ] as const) {
    for (let i = 0; i < mc + ft; i++) {
      const qid = id("q")
      const isMc = i < mc
      const correctIndex = isMc ? Math.floor(rand() * 4) : null
      questions.push({ id: qid, quizId, kind: isMc ? "multiple_choice" : "free_text", correctIndex })
      qRows.push(
        isMc
          ? `(${q(qid)}, ${q(quizId)}, 'multiple_choice', ${q(`MC ${i}: Welche Aussage stimmt?`)}, '["A","B","C","D"]'::jsonb, ${correctIndex}, NULL, ${i % 2 ? q("Weil B.") : "NULL"}, ${i})`
          : `(${q(qid)}, ${q(quizId)}, 'free_text', ${q(`Erkläre ${i}`)}, NULL, NULL, ${q(`Referenz ${i}`)}, NULL, ${i})`
      )
    }
  }
  out.push(
    `INSERT INTO question (id, quiz_id, kind, prompt, options, correct_index, reference_answer, explanation, sort_order) VALUES\n${qRows.join(",\n")};`
  )
  let quizAttempts = 0
  let answers = 0
  const aRows: string[] = []
  const qaRows: string[] = []
  for (let k = 0; k < 40; k++) {
    const quizId = k % 3 === 0 ? I.quizNoModule : I.quizModule
    const at = new Date(anchor.getTime() - (1 + rand() * 120) * DAY)
    const attemptId = id("qa")
    quizAttempts++
    qaRows.push(`(${q(attemptId)}, ${q(quizId)}, ${q(U)}, ${Math.round(rand() * 100)}, ${ts(at)}, ${ts(at)})`)
    for (const question of questions.filter((x) => x.quizId === quizId)) {
      answers++
      if (question.kind === "multiple_choice") {
        const pick = rand() < 0.7 ? question.correctIndex! : (question.correctIndex! + 1) % 4
        aRows.push(`(${q(id("al"))}, ${q(attemptId)}, ${q(question.id)}, ${q(String(pick))}, ${pick === question.correctIndex}, NULL)`)
      } else {
        const r = rand()
        // AI-graded right / AI-graded wrong / not graded (1.x stored false + no feedback) / null.
        if (r < 0.3) aRows.push(`(${q(id("al"))}, ${q(attemptId)}, ${q(question.id)}, 'Gute Antwort', true, 'Richtig.')`)
        else if (r < 0.6) aRows.push(`(${q(id("al"))}, ${q(attemptId)}, ${q(question.id)}, 'Falsch', false, 'Kernpunkt fehlt.')`)
        else if (r < 0.9) aRows.push(`(${q(id("al"))}, ${q(attemptId)}, ${q(question.id)}, 'Ohne KI', false, NULL)`)
        else aRows.push(`(${q(id("al"))}, ${q(attemptId)}, ${q(question.id)}, 'Leer', NULL, NULL)`)
      }
    }
  }
  out.push(`INSERT INTO quiz_attempt (id, quiz_id, user_id, score, started_at, finished_at) VALUES\n${qaRows.join(",\n")};`)
  out.push(`INSERT INTO answer_log (id, attempt_id, question_id, answer, correct, feedback) VALUES\n${aRows.join(",\n")};`)

  return {
    sql: `BEGIN;\n${out.join("\n")}\nCOMMIT;\n`,
    stats: { cards: cards.length, reviews: reviews.length, byState, questions: questions.length, quizAttempts, answers },
  }
}
