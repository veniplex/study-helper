/**
 * Unit state machine (spec 5.3). A pure reducer the renderer drives; time is passed in with every action.
 *
 *   createSession(unit) -> dispatch start -> answer / check / toggle_reveal ... -> next -> ... -> finished
 *
 * Open blocks: "check" marks them `grading`; the caller sends the answer to F13 and dispatches `open_graded`.
 */
import { isClosedBlock, isInputBlock, isOpenBlock, isScored, maxAttemptsOf, maxScoreOf, walkBlocks } from "./blocks"
import { evaluate, parseExpression, type BlockStateReader, type Value } from "./expr"
import { type Confidence } from "./rating"
import { isAnswerComplete, parseNumeric, scoreBlock } from "./scoring"
import type { InputBlock, LufBlock, LufStep, LufUnit } from "./types"
import { resolveVariables } from "./variables"

export type PrimaryLabel = "Check" | "Next" | "Finish"
export interface PrimaryButton {
  label: PrimaryLabel
  disabled: boolean
}

export type BlockStatus = "idle" | "answered" | "checked" | "grading" | "graded"

export interface BlockState {
  answer?: unknown
  status: BlockStatus
  /** Checks used. */
  attempts: number
  wrongAttempts: number
  /** The current answer has been checked (set false again when the learner edits it). */
  checked: boolean
  /** Locked: correct, out of attempts, or graded. */
  resolved: boolean
  correct: boolean
  score: number
  maxScore: number
  lastCheckAt?: number
  confidence?: Confidence
}

export type LufEvent =
  | { type: "unit_started"; unitId: string; at: number }
  | {
      type: "block_answered"
      unitId: string
      blockId: string
      answer: unknown
      correct: boolean
      score: number
      maxScore: number
      attempts: number
      /** Milliseconds since the step was entered or the block was last checked. */
      timeMs: number
      confidence?: Confidence
      at: number
    }
  | { type: "unit_finished"; unitId: string; score: number; maxScore: number; durationMs: number; at: number }

export interface SessionState {
  unit: LufUnit
  status: "idle" | "running" | "finished"
  stepIndex: number
  startedAt?: number
  stepEnteredAt?: number
  /** Values of variables bound to sliders. */
  inputs: Record<string, Value>
  /** All resolved variable values. */
  vars: Record<string, Value>
  blocks: Record<string, BlockState>
  /** `reveal` blocks the learner opened. */
  revealed: Record<string, boolean>
  /** Scored blocks that were visible at some point; only these count for the unit score. */
  seen: Record<string, boolean>
  /** Every event emitted so far, in order. */
  events: LufEvent[]
  result?: { score: number; maxScore: number; durationMs: number }
}

export type SessionAction =
  | { type: "start"; now: number }
  | { type: "answer"; blockId: string; answer: unknown; now: number }
  | { type: "check"; now: number; confidence?: Confidence }
  | { type: "toggle_reveal"; blockId: string }
  | { type: "open_graded"; blockId: string; score: number; maxScore: number; now: number }
  | { type: "next"; now: number }

// ---------------------------------------------------------------- creation and lookup

const indexCache = new WeakMap<LufUnit, Map<string, LufBlock>>()
function blockIndex(unit: LufUnit): Map<string, LufBlock> {
  let idx = indexCache.get(unit)
  if (!idx) {
    idx = new Map()
    for (const loc of walkBlocks(unit)) if (!loc.nested) idx.set(loc.block.id, loc.block as LufBlock)
    indexCache.set(unit, idx)
  }
  return idx
}

export function createSession(unit: LufUnit): SessionState {
  const s: SessionState = {
    unit,
    status: "idle",
    stepIndex: 0,
    inputs: {},
    vars: {},
    blocks: {},
    revealed: {},
    seen: {},
    events: [],
  }
  return refresh(s)
}

export const currentStep = (s: SessionState): LufStep => s.unit.steps[s.stepIndex] as LufStep

const emptyBlock = (b: InputBlock): BlockState => ({
  status: "idle",
  attempts: 0,
  wrongAttempts: 0,
  checked: false,
  resolved: false,
  correct: false,
  score: 0,
  maxScore: maxScoreOf(b),
})

export const blockState = (s: SessionState, id: string): BlockState | undefined => s.blocks[id]

// ---------------------------------------------------------------- expression context

function scalar(block: LufBlock | undefined, a: unknown): Value {
  if (a === undefined || a === null) return ""
  if (block?.type === "numeric") {
    const p = parseNumeric(a as string | number)
    return p ? p.value : String(a)
  }
  if (typeof a === "number" || typeof a === "string" || typeof a === "boolean") return a
  if (Array.isArray(a) && a.every((x) => typeof x === "string")) return block?.type === "choice" ? [...(a as string[])].sort().join(",") : (a as string[]).join(",")
  return JSON.stringify(a)
}

/** `answer(id)`, `correct(id)`, `attempts(id)` for a session state. `answer` of an unanswered block is "". */
export function blockReader(s: Pick<SessionState, "unit" | "blocks">): BlockStateReader {
  const idx = blockIndex(s.unit)
  return {
    answer: (id) => {
      const b = idx.get(id)
      const st = s.blocks[id]
      if (b?.type === "slider" && st?.answer === undefined) {
        const v = s.unit.variables?.find((x) => x.name === b.bind)?.initial
        return (v as Value | undefined) ?? ""
      }
      return scalar(b, st?.answer)
    },
    correct: (id) => s.blocks[id]?.correct ?? false,
    attempts: (id) => s.blocks[id]?.attempts ?? 0,
  }
}

function evalCtx(s: SessionState) {
  return { vars: s.vars, blocks: blockReader(s) }
}

export function isBlockVisible(s: SessionState, b: { show_if?: string | undefined }): boolean {
  if (b.show_if === undefined) return true
  try {
    return evaluate(parseExpression(b.show_if), evalCtx(s)) === true
  } catch {
    return false
  }
}

/** Blocks of the current step that are shown right now. */
export function visibleBlocks(s: SessionState): LufBlock[] {
  return currentStep(s).blocks.filter((b) => isBlockVisible(s, b))
}

/** Scored, visible input blocks of the current step. */
function activeScored(s: SessionState): InputBlock[] {
  return visibleBlocks(s).filter((b): b is InputBlock => isInputBlock(b) && isScored(b))
}

// ---------------------------------------------------------------- selectors

type Readiness = "ready" | "grading" | "waiting" | "settled"

function readiness(s: SessionState, b: InputBlock): Readiness {
  const st = s.blocks[b.id]
  if (st?.status === "grading") return "grading"
  if (st?.resolved) return "settled"
  const complete = st?.answer !== undefined && (isClosedBlock(b) ? isAnswerComplete(b, st.answer) : typeof st.answer === "string" && st.answer.trim() !== "")
  if (complete && !st?.checked) return "ready"
  if ((st?.attempts ?? 0) === 0) return "waiting"
  return "settled"
}

/**
 * The fixed primary button (5.3): "Check" while a scored block has an unchecked answer (disabled until there is
 * one to check, or while an open block is being graded), then "Next", and "Finish" on the last step.
 */
export function primaryButton(s: SessionState): PrimaryButton {
  const states = activeScored(s).map((b) => readiness(s, b))
  if (states.includes("grading")) return { label: "Check", disabled: true }
  if (states.includes("ready")) return { label: "Check", disabled: false }
  if (states.includes("waiting")) return { label: "Check", disabled: true }
  const last = s.stepIndex === s.unit.steps.length - 1
  return { label: last ? "Finish" : "Next", disabled: s.status !== "running" }
}

/** Hints revealed so far: one per wrong attempt. */
export function hintsShown(s: SessionState, blockId: string): string[] {
  const b = blockIndex(s.unit).get(blockId)
  if (!b || !isInputBlock(b)) return []
  const hints = b.feedback?.hints ?? []
  return hints.slice(0, s.blocks[blockId]?.wrongAttempts ?? 0)
}

/** Feedback text to show under a block after a check. */
export function feedbackText(s: SessionState, blockId: string): string | undefined {
  const b = blockIndex(s.unit).get(blockId)
  const st = s.blocks[blockId]
  if (!b || !isInputBlock(b) || !st || !st.checked || st.status === "grading") return undefined
  return st.correct ? b.feedback?.correct : b.feedback?.wrong
}

/** Open blocks waiting for F13. */
export function pendingOpenBlocks(s: SessionState): { blockId: string; answer: unknown }[] {
  return Object.entries(s.blocks)
    .filter(([, st]) => st.status === "grading")
    .map(([blockId, st]) => ({ blockId, answer: st.answer }))
}

export function unitScore(s: SessionState): { score: number; maxScore: number } {
  let score = 0
  let maxScore = 0
  for (const loc of walkBlocks(s.unit)) {
    const b = loc.block
    if (loc.nested || !isInputBlock(b) || !isScored(b) || !s.seen[b.id]) continue
    maxScore += maxScoreOf(b)
    score += s.blocks[b.id]?.score ?? 0
  }
  const r = (x: number) => Math.round(x * 1e6) / 1e6
  return { score: r(score), maxScore: r(maxScore) }
}

// ---------------------------------------------------------------- reducer

function refresh(s: SessionState): SessionState {
  const vars = resolveVariables(s.unit.variables, s.inputs, blockReader(s)).values
  const next: SessionState = { ...s, vars }
  if (s.status === "running" || s.status === "idle") {
    const seen = { ...s.seen }
    let changed = false
    for (const b of visibleBlocks(next)) {
      if (isInputBlock(b) && isScored(b) && !seen[b.id]) {
        seen[b.id] = true
        changed = true
      }
    }
    if (changed) next.seen = seen
  }
  return next
}

export function reduceSession(state: SessionState, action: SessionAction): { state: SessionState; events: LufEvent[] } {
  const events: LufEvent[] = []
  const out = (s: SessionState) => ({ state: events.length ? { ...s, events: [...s.events, ...events] } : s, events })
  const unitId = state.unit.id

  if (action.type === "start") {
    if (state.status !== "idle") return out(state)
    events.push({ type: "unit_started", unitId, at: action.now })
    return out(refresh({ ...state, status: "running", startedAt: action.now, stepEnteredAt: action.now }))
  }
  if (state.status !== "running") return out(state)

  switch (action.type) {
    case "toggle_reveal": {
      const b = currentStep(state).blocks.find((x) => x.id === action.blockId)
      if (!b || b.type !== "reveal" || !isBlockVisible(state, b)) return out(state)
      return out({ ...state, revealed: { ...state.revealed, [b.id]: !state.revealed[b.id] } })
    }

    case "answer": {
      const b = currentStep(state).blocks.find((x) => x.id === action.blockId)
      if (!b || !isBlockVisible(state, b)) return out(state)
      if (b.type === "slider") {
        const v = snapSlider(b, action.answer)
        if (v === undefined) return out(state)
        const prev = state.blocks[b.id]
        const blocks = { ...state.blocks, [b.id]: { ...(prev ?? slideState()), answer: v } }
        return out(refresh({ ...state, inputs: { ...state.inputs, [b.bind]: v }, blocks }))
      }
      if (!isInputBlock(b)) return out(state)
      const prev = state.blocks[b.id] ?? emptyBlock(b)
      if (prev.resolved || prev.status === "grading") return out(state)
      const blocks = { ...state.blocks, [b.id]: { ...prev, answer: action.answer, checked: false, status: "answered" as const } }
      return out(refresh({ ...state, blocks }))
    }

    case "check": {
      const btn = primaryButton(state)
      if (btn.label !== "Check" || btn.disabled) return out(state)
      let blocks = state.blocks
      for (const b of activeScored(state)) {
        if (readiness(state, b) !== "ready") continue
        const prev = state.blocks[b.id] as BlockState
        const attempts = prev.attempts + 1
        const timeMs = Math.max(0, action.now - Math.max(state.stepEnteredAt ?? action.now, prev.lastCheckAt ?? 0))
        const base: BlockState = { ...prev, attempts, checked: true, lastCheckAt: action.now }
        if (action.confidence) base.confidence = action.confidence
        let next: BlockState
        if (isOpenBlock(b)) {
          next = { ...base, status: "grading" }
        } else {
          const r = scoreBlock(b, prev.answer, evalCtx(state))
          const correct = r.correct
          const exhausted = attempts >= maxAttemptsOf(b)
          next = {
            ...base,
            status: "checked",
            correct,
            score: r.score,
            maxScore: r.maxScore,
            wrongAttempts: prev.wrongAttempts + (correct ? 0 : 1),
            resolved: correct || exhausted,
          }
          const ev: LufEvent = {
            type: "block_answered",
            unitId,
            blockId: b.id,
            answer: prev.answer,
            correct,
            score: r.score,
            maxScore: r.maxScore,
            attempts,
            timeMs,
            at: action.now,
          }
          if (action.confidence) ev.confidence = action.confidence
          events.push(ev)
        }
        blocks = { ...blocks, [b.id]: next }
      }
      return out(refresh({ ...state, blocks }))
    }

    case "open_graded": {
      const b = blockIndex(state.unit).get(action.blockId)
      const prev = state.blocks[action.blockId]
      if (!b || !isOpenBlock(b) || !prev || prev.status !== "grading") return out(state)
      const maxScore = action.maxScore
      const score = Math.min(maxScore, Math.max(0, action.score))
      const correct = score >= maxScore
      const timeMs = Math.max(0, action.now - Math.max(state.stepEnteredAt ?? action.now, prev.lastCheckAt ?? 0))
      const ev: LufEvent = {
        type: "block_answered",
        unitId,
        blockId: b.id,
        answer: prev.answer,
        correct,
        score,
        maxScore,
        attempts: prev.attempts,
        timeMs,
        at: action.now,
      }
      if (prev.confidence) ev.confidence = prev.confidence
      events.push(ev)
      const next: BlockState = { ...prev, status: "graded", resolved: true, correct, score, maxScore, wrongAttempts: correct ? 0 : 1 }
      return out(refresh({ ...state, blocks: { ...state.blocks, [b.id]: next } }))
    }

    case "next": {
      const btn = primaryButton(state)
      if (btn.label === "Check" || btn.disabled) return out(state)
      if (btn.label === "Next") {
        return out(refresh({ ...state, stepIndex: state.stepIndex + 1, stepEnteredAt: action.now }))
      }
      const { score, maxScore } = unitScore(state)
      const durationMs = Math.max(0, action.now - (state.startedAt ?? action.now))
      events.push({ type: "unit_finished", unitId, score, maxScore, durationMs, at: action.now })
      return out({ ...state, status: "finished", result: { score, maxScore, durationMs } })
    }
  }
}

/** Reducer in the `useReducer` shape; events accumulate in `state.events`. */
export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  return reduceSession(state, action).state
}

function slideState(): BlockState {
  return { status: "answered", attempts: 0, wrongAttempts: 0, checked: false, resolved: false, correct: false, score: 0, maxScore: 0 }
}

function snapSlider(b: Extract<LufBlock, { type: "slider" }>, raw: unknown): number | undefined {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN
  if (!Number.isFinite(n)) return undefined
  const clamped = Math.min(b.max, Math.max(b.min, n))
  const snapped = b.min + Math.round((clamped - b.min) / b.step) * b.step
  return Math.round(Math.min(b.max, snapped) * 1e9) / 1e9
}
