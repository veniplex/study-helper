import { describe, expect, it } from "vitest"
import { clearDraft, draftKey, hasUnsavedAnswers, loadDraft, saveDraft } from "./quiz-draft"

function fakeStorage(): Storage {
  const data = new Map<string, string>()
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size
    },
  }
}

const ids = ["q1", "q2", "q3"]

describe("quiz draft", () => {
  it("round-trips answers and position", () => {
    const s = fakeStorage()
    const key = draftKey("quiz", ids)
    saveDraft(key, { answers: { q1: "1", q3: "half an answer" }, index: 2 }, s)
    expect(loadDraft(key, ids, s)).toEqual({ answers: { q1: "1", q3: "half an answer" }, index: 2 })
  })

  it("keeps separate drafts for different question sets of one quiz", () => {
    expect(draftKey("quiz", ids)).not.toBe(draftKey("quiz", ["q2"]))
  })

  it("drops answers to questions that no longer exist and clamps the position", () => {
    const s = fakeStorage()
    const key = draftKey("quiz", ids)
    saveDraft(key, { answers: { q1: "a", gone: "b" }, index: 99 }, s)
    expect(loadDraft(key, ids, s)).toEqual({ answers: { q1: "a" }, index: 2 })
  })

  it("removes the draft when nothing is answered", () => {
    const s = fakeStorage()
    const key = draftKey("quiz", ids)
    saveDraft(key, { answers: { q1: "a" }, index: 0 }, s)
    saveDraft(key, { answers: { q1: "" }, index: 0 }, s)
    expect(loadDraft(key, ids, s)).toBeNull()
  })

  it("ignores corrupt data and clears on request", () => {
    const s = fakeStorage()
    const key = draftKey("quiz", ids)
    s.setItem(key, "{not json")
    expect(loadDraft(key, ids, s)).toBeNull()
    saveDraft(key, { answers: { q1: "a" }, index: 0 }, s)
    clearDraft(key, s)
    expect(s.getItem(key)).toBeNull()
  })

  it("survives storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked")
      },
      setItem: () => {
        throw new Error("blocked")
      },
      removeItem: () => {
        throw new Error("blocked")
      },
    } as unknown as Storage
    expect(() => saveDraft("k", { answers: { q1: "a" }, index: 0 }, broken)).not.toThrow()
    expect(loadDraft("k", ids, broken)).toBeNull()
  })

  it("detects unsaved answers", () => {
    expect(hasUnsavedAnswers({})).toBe(false)
    expect(hasUnsavedAnswers({ q1: "" })).toBe(false)
    expect(hasUnsavedAnswers({ q1: "0" })).toBe(true)
  })
})
