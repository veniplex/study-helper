"use client"

import * as React from "react"
import { useLocale, useTranslations } from "next-intl"
import { feedbackText, hintsShown, isScored, maxAttemptsOf, scoreBlock, type ClosedBlock, type ScoreResult } from "@/lib/luf"
import { useErrorOnce, usePlayer } from "./context"
import { BlockSources, StateMark, type Verdict } from "./primitives"
import { LufMarkdown } from "./markdown"
import { solutionLines, type T } from "./solution"

export interface ClosedInfo {
  answer: unknown
  scored: boolean
  /** The current answer has been checked. */
  checked: boolean
  /** Locked: correct or out of attempts. */
  resolved: boolean
  verdict?: Verdict
  /** Part id (option, gap, item, ...) to whether it was right; set after a check. */
  parts?: Record<string, boolean>
  /** Show the key: the block is resolved and not fully right. */
  reveal: boolean
  attemptsLeft: number
  score: number
  maxScore: number
}

/** Scoring result for display only; the session already holds the authoritative score. */
export function useScoreResult(block: ClosedBlock, answer: unknown, enabled: boolean): ScoreResult | undefined {
  const { evalCtx } = usePlayer()
  const once = useErrorOnce()
  return React.useMemo(() => {
    if (!enabled) return undefined
    try {
      return scoreBlock(block, answer, evalCtx)
    } catch (e) {
      once(`score:${block.id}`, { code: "expression_error", blockId: block.id, message: (e as Error).message })
      return undefined
    }
  }, [enabled, block, answer, evalCtx, once])
}

export function useClosed(block: ClosedBlock): ClosedInfo {
  const { state } = usePlayer()
  const st = state.blocks[block.id]
  const checked = !!st && st.checked && st.status === "checked"
  const result = useScoreResult(block, st?.answer, checked)
  const parts = React.useMemo(() => (result ? Object.fromEntries(result.parts.map((p) => [p.id, p.correct])) : undefined), [result])
  const resolved = !!st?.resolved
  const correct = !!st?.correct
  const verdict: Verdict | undefined = checked ? (correct ? "correct" : (st?.score ?? 0) > 0 ? "partly" : "wrong") : undefined
  return {
    answer: st?.answer,
    scored: isScored(block),
    checked,
    resolved,
    verdict,
    parts,
    reveal: resolved && !correct && !!st?.checked,
    attemptsLeft: Math.max(0, maxAttemptsOf(block) - (st?.attempts ?? 0)),
    score: st?.score ?? 0,
    maxScore: st?.maxScore ?? 0,
  }
}

/**
 * Feedback under a closed block, always in the same order (5.3): what was right (the state and the
 * block's `correct` text), what is wrong (the `wrong` text, the hints, the key), then the sources.
 * The container is a live region that exists before the first check so that the result is announced.
 */
export function ClosedFeedback({ block, info }: { block: ClosedBlock; info: ClosedInfo }) {
  const { state, evalCtx } = usePlayer()
  const t = useTranslations("luf")
  const locale = useLocale()
  const text = feedbackText(state, block.id)
  const hints = hintsShown(state, block.id)
  const showKey = info.reveal
  const lines = React.useMemo(() => (showKey ? solutionLines(block, t as unknown as T, locale, evalCtx) : []), [showKey, block, t, locale, evalCtx])
  return (
    <div className="luf-feedback" role="status" aria-live="polite" data-verdict={info.verdict}>
      {info.checked && info.verdict && (
        <>
          <p className="luf-feedback__state">
            <StateMark verdict={info.verdict} />
            {info.maxScore > 1 || info.verdict === "partly" ? (
              <span className="luf-feedback__points">{t("feedback.points", { score: info.score, max: info.maxScore })}</span>
            ) : null}
          </p>
          {text && <LufMarkdown className="luf-feedback__text">{text}</LufMarkdown>}
          {!info.resolved && info.attemptsLeft > 0 && <p className="luf-feedback__again">{t("feedback.tryAgain", { count: info.attemptsLeft })}</p>}
        </>
      )}
      {hints.length > 0 && (
        <ul className="luf-hints" aria-label={t("feedback.hints")}>
          {hints.map((h, i) => (
            <li key={i}>
              <strong>{t("feedback.hint", { n: i + 1 })}</strong> <LufMarkdown inline>{h}</LufMarkdown>
            </li>
          ))}
        </ul>
      )}
      {lines.length > 0 && (
        <div className="luf-solution">
          <strong>{t("state.correctAnswer")}</strong>
          <ul>
            {lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {info.checked && <BlockSources block={block} />}
    </div>
  )
}
