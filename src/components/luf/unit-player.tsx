"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Button, StatRow, StatTile, UnitFrame } from "@/components/bento"
import {
  createSession,
  currentStep,
  isOpenBlock,
  primaryButton,
  pendingOpenBlocks,
  sessionReducer,
  visibleBlocks,
  walkBlocks,
  type OpenBlock,
  type LufSource,
} from "@/lib/luf"
import { BlockView } from "./block-view"
import { makeEvalCtx, PlayerProvider, type OpenView, type PlayerApi } from "./context"
import { normalizeScore, parseGradeResult, selfGradeScore } from "./grading"
import { safeHref, SourceRow } from "./primitives"
import { CONFIDENCE_THRESHOLD, type CriterionStatus, type LufRenderError, type SourceTarget, type UnitPlayerProps } from "./types"

/** Plays one validated LUF unit. Remounts when the unit id changes. */
export function UnitPlayer(props: UnitPlayerProps) {
  return <UnitPlayerInner key={props.unit.id} {...props} />
}

function UnitPlayerInner(props: UnitPlayerProps) {
  const { unit, locale, latex = true } = props
  const t = useTranslations("luf")
  const [state, dispatch] = React.useReducer(sessionReducer, unit, createSession)
  const [open, setOpen] = React.useState<Record<string, OpenView>>({})
  const [message, setMessage] = React.useState("")

  // The latest callbacks, read from event handlers and effects only.
  const propsRef = React.useRef(props)
  React.useEffect(() => {
    propsRef.current = props
  })
  const now = React.useCallback(() => (propsRef.current.clock ?? Date.now)(), [])

  // ---- start and events
  React.useEffect(() => {
    dispatch({ type: "start", now: now() })
  }, [now])
  const forwarded = React.useRef(0)
  const events = state.events
  React.useEffect(() => {
    while (forwarded.current < events.length) {
      const ev = events[forwarded.current] as (typeof events)[number]
      forwarded.current += 1
      propsRef.current.onEvent?.(ev)
    }
  }, [events])

  // ---- errors, announcements
  const reportError = React.useCallback((e: LufRenderError) => propsRef.current.onError?.(e), [])
  const announceTick = React.useRef(false)
  const announce = React.useCallback((text: string) => {
    announceTick.current = !announceTick.current
    // A trailing no-break space makes a repeated message count as a change.
    setMessage(announceTick.current ? text : `${text} `)
  }, [])

  // ---- sources
  const knownSources = React.useMemo(() => {
    const list: LufSource[] = [...unit.sources]
    for (const loc of walkBlocks(unit)) if ("sources" in loc.block && loc.block.sources) list.push(...loc.block.sources)
    return list
  }, [unit])
  const resolveSource = React.useCallback(
    (s: SourceTarget) => {
      const known = knownSources.find((k) => k.chunk_id === s.chunk_id)
      return safeHref(propsRef.current.resolveSource?.({ ...known, ...s }))
    },
    [knownSources],
  )

  // ---- primary button
  const btn = primaryButton(state)
  const triggerPrimary = React.useCallback(() => {
    const b = primaryButton(state)
    if (b.disabled) return
    dispatch(b.label === "Check" ? { type: "check", now: now() } : { type: "next", now: now() })
  }, [state, now])

  // ---- open blocks: grader, low confidence, failure
  const abort = React.useRef<AbortController | null>(null)
  const started = React.useRef(new Set<string>())
  React.useEffect(() => {
    abort.current = new AbortController()
    const controller = abort.current
    return () => controller.abort()
  }, [])
  const setView = React.useCallback((id: string, view: OpenView) => setOpen((o) => ({ ...o, [id]: view })), [])
  React.useEffect(() => {
    for (const p of pendingOpenBlocks(state)) {
      const loc = walkBlocks(unit).find((l) => !l.nested && l.block.id === p.blockId)
      if (!loc || !isOpenBlock(loc.block)) continue
      const block: OpenBlock = loc.block
      const key = `${block.id}:${state.blocks[block.id]?.attempts ?? 0}`
      if (started.current.has(key)) continue
      started.current.add(key)
      const answer = typeof p.answer === "string" ? p.answer : ""
      const grade = propsRef.current.gradeOpenBlock
      if (!grade) {
        setView(block.id, { phase: "self", reason: "no_grader" })
        continue
      }
      setView(block.id, { phase: "loading" })
      const signal = (abort.current ?? new AbortController()).signal
      Promise.resolve()
        .then(() => grade(block, answer, { unitId: unit.id, locale, signal }))
        .then((raw) => {
          if (signal.aborted) return
          const result = parseGradeResult(raw)
          if (!result) throw new Error("The grader returned an invalid result")
          if (result.confidence < CONFIDENCE_THRESHOLD) {
            setView(block.id, { phase: "self", reason: "low_confidence", result })
            return
          }
          const { score, maxScore } = normalizeScore(block, result)
          dispatch({ type: "open_graded", blockId: block.id, score, maxScore, now: now() })
          setView(block.id, { phase: "done", by: "ai", result })
          propsRef.current.onGrading?.({ blockId: block.id, by: "ai", score, maxScore, result })
        })
        .catch((e: unknown) => {
          if (signal.aborted) return
          reportError({ code: "grading_failed", blockId: block.id, message: e instanceof Error ? e.message : String(e) })
          setView(block.id, { phase: "self", reason: "grader_failed" })
        })
    }
  }, [state, unit, locale, now, reportError, setView])

  const submitSelfGrade = React.useCallback(
    (blockId: string, ratings: Record<string, CriterionStatus>) => {
      const loc = walkBlocks(unit).find((l) => !l.nested && l.block.id === blockId)
      if (!loc || !isOpenBlock(loc.block)) return
      const block = loc.block
      const score = selfGradeScore(block, ratings)
      const maxScore = block.rubric.reduce((s, c) => s + c.points, 0)
      const view = open[blockId]
      dispatch({ type: "open_graded", blockId, score, maxScore, now: now() })
      setView(blockId, { phase: "done", by: "self", ratings })
      propsRef.current.onGrading?.({
        blockId,
        by: "self",
        score,
        maxScore,
        ratings,
        ...(view?.phase === "self" ? { reason: view.reason, ...(view.result ? { result: view.result } : {}) } : {}),
      })
    },
    [unit, open, now, setView],
  )

  // ---- API for the blocks
  const evalCtx = React.useMemo(() => makeEvalCtx(state), [state])
  const api = React.useMemo<PlayerApi>(
    () => ({
      state,
      locale,
      latex,
      evalCtx,
      setAnswer: (blockId, answer) => dispatch({ type: "answer", blockId, answer, now: now() }),
      toggleReveal: (blockId) => dispatch({ type: "toggle_reveal", blockId }),
      triggerPrimary,
      announce,
      reportError,
      resolveSource,
      renderFigure: props.renderFigure,
      onSpeak: props.onSpeak,
      onDispute: props.onDispute,
      open,
      submitSelfGrade,
    }),
    [state, locale, latex, evalCtx, now, triggerPrimary, announce, reportError, resolveSource, props.renderFigure, props.onSpeak, props.onDispute, open, submitSelfGrade],
  )

  // ---- focus the step title when the step changes (not on the first render)
  const titleRef = React.useRef<HTMLSpanElement>(null)
  const firstRender = React.useRef(true)
  const stepKey = state.status === "finished" ? "finished" : state.stepIndex
  React.useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    titleRef.current?.focus()
  }, [stepKey])

  // ---- Enter presses the primary button, scoped to the unit and never while a native control owns the key.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.defaultPrevented || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return
    const el = e.target as HTMLElement
    if (el.closest("textarea, button, a, select, summary, [role=button], [role=radio], [role=checkbox]")) return
    // In a text field Enter checks; moving on needs a deliberate click or Enter outside a field.
    if (el.tagName === "INPUT" && primaryButton(state).label !== "Check") return
    e.preventDefault()
    triggerPrimary()
  }

  if (state.status === "finished" && state.result) {
    const { score, maxScore, durationMs } = state.result
    const pct = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0
    const secs = Math.max(0, Math.round(durationMs / 1000))
    return (
      <PlayerProvider value={api}>
        <div onKeyDown={onKeyDown} className="luf-player">
          <UnitFrame
            aria-label={unit.title}
            badge={t("badge")}
            step={t("finished.badge")}
            title={
              <span ref={titleRef} tabIndex={-1} className="luf-title">
                {t("finished.title")}
              </span>
            }
            text={<span lang={unit.language}>{unit.title}</span>}
            action={props.finishedAction}
          >
            <StatRow columns={3}>
              <StatTile value={t("finished.scoreValue", { score, max: maxScore })} label={t("finished.score")} />
              <StatTile value={`${pct}%`} label={t("finished.percent")} />
              <StatTile value={`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`} label={t("finished.time")} />
            </StatRow>
            <Announcer message={message} />
          </UnitFrame>
        </div>
      </PlayerProvider>
    )
  }

  const step = currentStep(state)
  const blocks = visibleBlocks(state)
  return (
    <PlayerProvider value={api}>
      <div onKeyDown={onKeyDown} className="luf-player">
        <UnitFrame
          aria-label={unit.title}
          badge={t("badge")}
          step={t("step", { n: state.stepIndex + 1, m: unit.steps.length })}
          title={
            <span ref={titleRef} tabIndex={-1} className="luf-title" lang={unit.language}>
              {step.title}
            </span>
          }
          text={
            <span lang={unit.language}>
              <strong>{unit.title}</strong> {"·"} {unit.goal}
            </span>
          }
          source={<SourceRow sources={unit.sources} onTile />}
          action={
            <Button type="button" variant="onTile" className="w-full" disabled={btn.disabled} onClick={triggerPrimary}>
              {t(`primary.${btn.label.toLowerCase()}`)}
            </Button>
          }
        >
          <div className="luf-stage" lang={unit.language}>
            {blocks.map((b) => (
              <BlockView key={b.id} block={b} />
            ))}
          </div>
          <Announcer message={message} />
        </UnitFrame>
      </div>
    </PlayerProvider>
  )
}

function Announcer({ message }: { message: string }) {
  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  )
}
