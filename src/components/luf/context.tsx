"use client"

import * as React from "react"
import { blockReader, type EvalContext, type SessionState } from "@/lib/luf"
import type { CriterionStatus, GradeResult, LufRenderError, SourceTarget, UnitPlayerProps } from "./types"

/** What the player knows about an open block after "Check". */
export type OpenView =
  | { phase: "loading" }
  | { phase: "self"; reason: "no_grader" | "grader_failed" | "low_confidence"; result?: GradeResult }
  | { phase: "done"; by: "ai"; result: GradeResult }
  | { phase: "done"; by: "self"; ratings: Record<string, CriterionStatus> }

export interface PlayerApi {
  state: SessionState
  locale: string
  latex: boolean
  evalCtx: EvalContext
  setAnswer: (blockId: string, answer: unknown) => void
  toggleReveal: (blockId: string) => void
  /** Same as pressing the primary button. */
  triggerPrimary: () => void
  /** Polite screen reader announcement. */
  announce: (text: string) => void
  reportError: (error: LufRenderError) => void
  resolveSource: (source: SourceTarget) => string | undefined
  renderFigure?: UnitPlayerProps["renderFigure"]
  onSpeak?: UnitPlayerProps["onSpeak"]
  onDispute?: UnitPlayerProps["onDispute"]
  open: Record<string, OpenView>
  submitSelfGrade: (blockId: string, ratings: Record<string, CriterionStatus>) => void
}

const PlayerContext = React.createContext<PlayerApi | null>(null)

export const PlayerProvider = PlayerContext.Provider

export function usePlayer(): PlayerApi {
  const api = React.useContext(PlayerContext)
  if (!api) throw new Error("LUF block rendered outside of a UnitPlayer")
  return api
}

export function makeEvalCtx(state: SessionState): EvalContext {
  return { vars: state.vars, blocks: blockReader(state) }
}

/**
 * Report an error once per key, never during render (the callback may set state in the parent).
 * Returns a stable function.
 */
export function useErrorOnce(): (key: string, error: LufRenderError) => void {
  const { reportError } = usePlayer()
  const seen = React.useRef(new Set<string>())
  return React.useCallback(
    (key, error) => {
      if (seen.current.has(key)) return
      seen.current.add(key)
      queueMicrotask(() => reportError(error))
    },
    [reportError],
  )
}
