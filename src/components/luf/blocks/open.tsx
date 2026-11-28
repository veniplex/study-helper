"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Mic } from "lucide-react"
import { Button, Chip, Skeleton, TextField } from "@/components/bento"
import { isScored, type BlockOfType, type OpenBlock } from "@/lib/luf"
import { rubricTotal, selfGradePoints } from "../grading"
import { usePlayer, type OpenView } from "../context"
import { InputShell, SourceRow, StateMark, type Verdict } from "../primitives"
import { LufMarkdown } from "../markdown"
import type { CriterionStatus, GradeResult } from "../types"

const STATUS_VERDICT: Record<CriterionStatus, Verdict> = { met: "correct", partly: "partly", missing: "wrong" }
const STATUSES: CriterionStatus[] = ["met", "partly", "missing"]

function Grading() {
  const t = useTranslations("luf")
  return (
    <div className="luf-grading" aria-busy="true">
      <p className="luf-grading__text">{t("open.grading")}</p>
      <Skeleton width="85%" />
      <Skeleton width="70%" />
      <Skeleton width="55%" />
    </div>
  )
}

interface Row {
  id: string
  text: string
  max: number
  status: CriterionStatus
  points: number
  evidence: string | null
}

function RubricRows({ rows, showEvidence }: { rows: Row[]; showEvidence: boolean }) {
  const t = useTranslations("luf")
  return (
    <ul className="luf-rubric" aria-label={t("rubric.label")}>
      {rows.map((r) => (
        <li key={r.id} className="luf-rubric__row" data-status={r.status}>
          <div className="luf-rubric__head">
            <StateMark verdict={STATUS_VERDICT[r.status]} label={t(`rubric.${r.status}`)} />
            <span className="luf-rubric__points">{t("rubric.points", { points: r.points, max: r.max })}</span>
          </div>
          <p className="luf-rubric__text">{r.text}</p>
          {showEvidence && (r.evidence ? <blockquote className="luf-rubric__quote">{r.evidence}</blockquote> : <p className="luf-rubric__none">{t("rubric.noEvidence")}</p>)}
        </li>
      ))}
    </ul>
  )
}

function Dispute({ blockId, result }: { blockId: string; result: GradeResult }) {
  const t = useTranslations("luf")
  const { onDispute, announce } = usePlayer()
  const [sent, setSent] = React.useState(false)
  if (!onDispute) return null
  if (sent) return <p className="luf-dispute__done">{t("open.disputed")}</p>
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => {
        setSent(true)
        onDispute(blockId, result)
        announce(t("open.disputed"))
      }}
    >
      {t("open.dispute")}
    </Button>
  )
}

function AiResult({ block, result }: { block: OpenBlock; result: GradeResult }) {
  const t = useTranslations("luf")
  const total = rubricTotal(block)
  const rows: Row[] = block.rubric.map((c) => {
    const g = result.criteria.find((x) => x.id === c.id)
    return { id: c.id, text: c.text, max: c.points, status: g?.status ?? "missing", points: g?.points ?? 0, evidence: g?.evidence ?? null }
  })
  const scaled = result.max_score > 0 ? (result.score / result.max_score) * total : 0
  const f = result.feedback
  // Fixed order (5.3): right, missing, wrong, source.
  const parts: { key: "right" | "missing" | "wrong"; text: string | null }[] = [
    { key: "right", text: f.right },
    { key: "missing", text: f.missing },
    { key: "wrong", text: f.wrong },
  ]
  return (
    <div className="luf-open-result" data-by="ai">
      <p className="luf-feedback__state">
        <strong>{t("feedback.points", { score: Math.round(scaled * 100) / 100, max: total })}</strong>
      </p>
      <RubricRows rows={rows} showEvidence />
      {parts.map(
        (p) =>
          p.text && (
            <div key={p.key} className="luf-open-result__part">
              <strong>{t(`open.feedback.${p.key}`)}</strong>
              <LufMarkdown>{p.text}</LufMarkdown>
            </div>
          ),
      )}
      <SourceRow sources={result.sources.length > 0 ? result.sources : block.sources} onTile />
      <Dispute blockId={block.id} result={result} />
    </div>
  )
}

function SelfResult({ block, ratings }: { block: OpenBlock; ratings: Record<string, CriterionStatus> }) {
  const t = useTranslations("luf")
  const rows: Row[] = block.rubric.map((c) => {
    const status = ratings[c.id] ?? "missing"
    return { id: c.id, text: c.text, max: c.points, status, points: selfGradePoints(c.points, status), evidence: null }
  })
  const score = rows.reduce((s, r) => s + r.points, 0)
  return (
    <div className="luf-open-result" data-by="self">
      <p className="luf-feedback__state">
        <strong>{t("feedback.points", { score, max: rubricTotal(block) })}</strong> <span>{t("open.selfGraded")}</span>
      </p>
      <RubricRows rows={rows} showEvidence={false} />
      <SourceRow sources={block.sources} onTile />
    </div>
  )
}

function SelfGrade({ block, view }: { block: OpenBlock; view: Extract<OpenView, { phase: "self" }> }) {
  const t = useTranslations("luf")
  const { submitSelfGrade } = usePlayer()
  const [ratings, setRatings] = React.useState<Record<string, CriterionStatus>>({})
  const complete = block.rubric.every((c) => ratings[c.id])
  return (
    <div className="luf-selfgrade">
      <p className="luf-selfgrade__reason" role="status">{t(`open.reason.${view.reason}`)}</p>
      <p className="luf-selfgrade__help">{t("open.selfGradeHelp")}</p>
      <ul className="luf-selfgrade__list">
        {block.rubric.map((c) => {
          const suggestion = view.result?.criteria.find((x) => x.id === c.id)
          return (
            <li key={c.id}>
              <fieldset className="luf-selfgrade__criterion">
                <legend>
                  {c.text} <span className="luf-rubric__points">{t("rubric.maxPoints", { max: c.points })}</span>
                </legend>
                <div className="luf-selfgrade__chips">
                  {STATUSES.map((s) => (
                    <Chip key={s} pressed={ratings[c.id] === s} onClick={() => setRatings({ ...ratings, [c.id]: s })}>
                      {t(`rubric.${s}`)}
                    </Chip>
                  ))}
                </div>
                {suggestion && (
                  <p className="luf-selfgrade__suggest">
                    {t("open.aiSuggests", { status: t(`rubric.${suggestion.status}`) })}
                    {suggestion.evidence ? ` “${suggestion.evidence}”` : ""}
                  </p>
                )}
              </fieldset>
            </li>
          )
        })}
      </ul>
      <Button type="button" variant="secondary" size="sm" disabled={!complete} onClick={() => submitSelfGrade(block.id, ratings)}>
        {t("open.confirmGrade")}
      </Button>
    </div>
  )
}

function KeyPoints({ block }: { block: OpenBlock }) {
  const t = useTranslations("luf")
  const [open, setOpen] = React.useState(false)
  const id = React.useId()
  return (
    <div className="luf-keypoints">
      <Button type="button" variant="secondary" size="sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {t("open.keyPoints")}
      </Button>
      <ul id={id} hidden={!open}>
        {block.rubric.map((c) => (
          <li key={c.id}>{c.text}</li>
        ))}
      </ul>
    </div>
  )
}

/**
 * short_answer, long_answer, code_answer and self_explain: a text field, and after "Check" the grading
 * (F13 result, or the rubric to self-grade). Unscored blocks (self_explain by default) are never sent
 * to the grader; they offer the key points to compare with.
 */
export function OpenBlockView({ block }: { block: BlockOfType<"short_answer" | "long_answer" | "code_answer" | "self_explain"> }) {
  const t = useTranslations("luf")
  const { state, setAnswer, open, onSpeak, locale } = usePlayer()
  const st = state.blocks[block.id]
  const answer = typeof st?.answer === "string" ? st.answer : ""
  const scored = isScored(block)
  const view = open[block.id]
  const locked = !!st?.resolved || st?.status === "grading"
  const [speaking, setSpeaking] = React.useState(false)
  const mounted = React.useRef(true)
  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const maxChars = "max_chars" in block ? block.max_chars : undefined
  const hints: string[] = []
  if (block.type === "long_answer" && block.structure_hint) hints.push(block.structure_hint)
  if (maxChars) hints.push(t("open.chars", { count: answer.length, max: maxChars }))
  const value = block.type === "code_answer" && st?.answer === undefined ? (block.starter ?? "") : answer
  const label = block.type === "code_answer" ? t("open.codeLabel", { language: block.language }) : t("open.answerLabel")
  const rows = block.type === "short_answer" ? 3 : block.type === "long_answer" ? 8 : block.type === "code_answer" ? 10 : 4

  const speak = async () => {
    if (!onSpeak || speaking) return
    setSpeaking(true)
    try {
      const text = await onSpeak({ blockId: block.id, locale })
      if (mounted.current && text) setAnswer(block.id, answer ? `${answer} ${text}` : text)
    } catch {
      // The capability reports its own failures; typing stays possible.
    } finally {
      if (mounted.current) setSpeaking(false)
    }
  }

  return (
    <InputShell id={block.id} type={block.type} prompt={block.prompt}>
      <TextField
        multiline
        label={label}
        rows={rows}
        value={value}
        readOnly={locked}
        maxLength={maxChars}
        hint={hints.length > 0 ? hints.join(" · ") : undefined}
        className={block.type === "code_answer" ? "luf-mono" : undefined}
        spellCheck={block.type !== "code_answer"}
        autoComplete="off"
        autoCapitalize={block.type === "code_answer" ? "off" : undefined}
        onChange={(e) => !locked && setAnswer(block.id, e.target.value)}
      />
      {block.type === "code_answer" && block.tests && (
        <div className="luf-tests">
          <strong>{t("open.tests")}</strong>
          <ul>
            {block.tests.map((x, i) => (
              <li key={i}>
                <code className="luf-md__code">{x.input}</code> {"→"} <code className="luf-md__code">{x.expected}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {block.type === "self_explain" && onSpeak && (
        <Button type="button" variant="secondary" size="sm" disabled={speaking || locked} aria-busy={speaking || undefined} onClick={speak}>
          <Mic aria-hidden="true" />
          {speaking ? t("open.speaking") : t("open.speak")}
        </Button>
      )}
      <div className="luf-feedback" role="status" aria-live="polite">
        {scored && view?.phase === "loading" && <Grading />}
        {scored && view?.phase === "done" && view.by === "ai" && <AiResult block={block} result={view.result} />}
        {scored && view?.phase === "done" && view.by === "self" && <SelfResult block={block} ratings={view.ratings} />}
      </div>
      {scored && view?.phase === "self" && <SelfGrade block={block} view={view} />}
      {!scored && answer.trim() !== "" && <KeyPoints block={block} />}
    </InputShell>
  )
}
