/**
 * A quiz run keeps its answers and position in sessionStorage, so a refresh or an accidental
 * navigation does not lose a half-written answer. sessionStorage belongs to the tab: closing
 * the tab ends the draft, which is the intended lifetime. Every access is guarded because
 * storage can be blocked or full; the run simply works without a draft then.
 */

export type QuizDraft = {
  answers: Record<string, string>
  index: number
}

const PREFIX = "sh.quiz.draft.v1:"

/** Short stable hash, so a "retry mistakes" run (a subset) has a draft of its own. */
function hash(input: string): string {
  let h = 5381
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) >>> 0
  return h.toString(36)
}

export function draftKey(quizId: string, questionIds: readonly string[]): string {
  return `${PREFIX}${quizId}:${hash(questionIds.join(","))}`
}

function getStorage(storage?: Storage): Storage | undefined {
  try {
    return storage ?? (typeof window === "undefined" ? undefined : window.sessionStorage)
  } catch {
    return undefined
  }
}

export function loadDraft(
  key: string,
  questionIds: readonly string[],
  storage?: Storage
): QuizDraft | null {
  try {
    const raw = getStorage(storage)?.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<QuizDraft> | null
    if (!parsed || typeof parsed !== "object" || typeof parsed.answers !== "object" || !parsed.answers) {
      return null
    }
    const known = new Set(questionIds)
    const answers: Record<string, string> = {}
    for (const [id, value] of Object.entries(parsed.answers)) {
      if (known.has(id) && typeof value === "string") answers[id] = value
    }
    const index = Number.isInteger(parsed.index) ? Math.min(Math.max(parsed.index as number, 0), questionIds.length - 1) : 0
    return { answers, index }
  } catch {
    return null
  }
}

/** Saves the draft, or removes it when there is nothing worth keeping. */
export function saveDraft(key: string, draft: QuizDraft, storage?: Storage): void {
  try {
    const s = getStorage(storage)
    if (!s) return
    const hasContent = Object.values(draft.answers).some((a) => a !== "")
    if (!hasContent) s.removeItem(key)
    else s.setItem(key, JSON.stringify(draft))
  } catch {
    // blocked or full: the run still works, only the refresh safety net is lost
  }
}

export function clearDraft(key: string, storage?: Storage): void {
  try {
    getStorage(storage)?.removeItem(key)
  } catch {
    // ignore
  }
}

/** True when the learner has typed or chosen anything that is not submitted yet. */
export function hasUnsavedAnswers(answers: Record<string, string>): boolean {
  return Object.values(answers).some((a) => a !== "")
}
