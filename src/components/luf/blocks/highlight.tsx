"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import type { BlockOfType, TextRange } from "@/lib/luf"
import { usePlayer } from "../context"
import { ClosedShell, type EditorProps } from "./shell"

type HighlightLike = Pick<BlockOfType<"highlight">, "text" | "code" | "targets" | "max_selections">

interface Unit {
  start: number
  end: number
  text: string
}

/** Words (runs of non-space) of a text, or the non-empty lines of code, with their character offsets. */
export function selectableUnits(source: string, lines: boolean): Unit[] {
  const out: Unit[] = []
  const re = lines ? /[^\n]+/g : /\S+/g
  for (const m of source.matchAll(re)) out.push({ start: m.index, end: m.index + m[0].length, text: m[0] })
  return out
}

const covers = (r: TextRange, u: Unit) => r.start <= u.start && r.end >= u.end
const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.min(a.end, b.end) > Math.max(a.start, b.start)

/** Merge neighbouring selected units into ranges. Units that are separated by an unselected one stay apart. */
export function rangesFromSelection(units: Unit[], selected: ReadonlySet<number>): TextRange[] {
  const out: TextRange[] = []
  let run: [number, number] | null = null
  for (let i = 0; i < units.length; i++) {
    if (selected.has(i)) {
      run = run ? [run[0], i] : [i, i]
    } else if (run) {
      out.push({ start: (units[run[0]] as Unit).start, end: (units[run[1]] as Unit).end })
      run = null
    }
  }
  if (run) out.push({ start: (units[run[0]] as Unit).start, end: (units[run[1]] as Unit).end })
  return out
}

/**
 * Selectable text: every word (or code line) is a toggle button. Shift+click extends the selection from the
 * last toggled one. After a check the words show a word and a shape for found targets, stray marks and
 * (once resolved) missed targets.
 */
export function HighlightEditor({ block, value = [], onChange, locked, parts, reveal }: EditorProps<HighlightLike, TextRange[]>) {
  const t = useTranslations("luf")
  const { announce } = usePlayer()
  const isCode = block.code !== undefined
  const source = block.code ?? block.text ?? ""
  const units = React.useMemo(() => selectableUnits(source, isCode), [source, isCode])
  const limit = block.max_selections ?? block.targets.length
  const last = React.useRef<number | null>(null)
  const selected = React.useMemo(() => new Set(units.flatMap((u, i) => (value.some((r) => covers(r, u)) ? [i] : []))), [units, value])
  const checked = parts !== undefined

  const apply = (next: Set<number>): boolean => {
    const ranges = rangesFromSelection(units, next)
    if (ranges.length > limit) {
      announce(t("highlight.limit", { max: limit }))
      return false
    }
    onChange(ranges)
    announce(t("highlight.count", { count: ranges.length, max: limit }))
    return true
  }
  const toggle = (i: number, shift: boolean) => {
    if (locked) return
    const next = new Set(selected)
    if (shift && last.current !== null && last.current !== i) {
      const [a, b] = last.current < i ? [last.current, i] : [i, last.current]
      for (let k = a; k <= b; k++) next.add(k)
    } else if (next.has(i)) next.delete(i)
    else next.add(i)
    if (apply(next)) last.current = i
  }

  const mark = (u: Unit, i: number): { verdict?: "found" | "stray" | "missed"; word?: string } => {
    if (!checked) return {}
    const hitsTarget = block.targets.some((tg) => overlaps(tg, u))
    if (selected.has(i)) return hitsTarget ? { verdict: "found", word: t("highlight.found") } : { verdict: "stray", word: t("highlight.stray") }
    if (reveal && hitsTarget) return { verdict: "missed", word: t("highlight.missed") }
    return {}
  }

  const renderUnit = (u: Unit, i: number) => {
    const m = mark(u, i)
    const isSelected = selected.has(i)
    return (
      <button
        key={i}
        type="button"
        className={isCode ? "luf-line" : "luf-word"}
        aria-pressed={isSelected}
        aria-disabled={locked || undefined}
        data-verdict={m.verdict}
        onClick={(e) => toggle(i, e.shiftKey)}
      >
        {u.text}
        {m.word && <span className="sr-only"> ({m.word})</span>}
        {m.verdict === "found" && <span aria-hidden="true" className="luf-word__shape">{"✓"}</span>}
        {m.verdict === "stray" && <span aria-hidden="true" className="luf-word__shape">{"✕"}</span>}
        {m.verdict === "missed" && <span aria-hidden="true" className="luf-word__shape">{"◌"}</span>}
      </button>
    )
  }

  let body: React.ReactNode
  if (isCode) {
    body = <div className="luf-highlight luf-highlight--code">{units.map(renderUnit)}</div>
  } else {
    const nodes: React.ReactNode[] = []
    let pos = 0
    units.forEach((u, i) => {
      if (u.start > pos) nodes.push(source.slice(pos, u.start))
      nodes.push(renderUnit(u, i))
      pos = u.end
    })
    if (pos < source.length) nodes.push(source.slice(pos))
    body = <div className="luf-highlight">{nodes.map((n, i) => (typeof n === "string" ? <React.Fragment key={`s${i}`}>{n}</React.Fragment> : n))}</div>
  }

  const found = parts ? block.targets.filter((_, i) => parts[`t${i + 1}`]).length : 0
  const stray = parts && parts.stray === false ? [...selected].filter((i) => !block.targets.some((tg) => overlaps(tg, units[i] as Unit))).length : 0
  return (
    <div className="luf-highlight-wrap" role="group" aria-label={isCode ? t("highlight.codeLabel") : t("highlight.textLabel")}>
      <p className="luf-highlight__help">{t(isCode ? "highlight.helpCode" : "highlight.help", { max: limit })}</p>
      {body}
      <p className="luf-highlight__count" aria-live="off">
        {t("highlight.count", { count: value.length, max: limit })}
        {checked && ` · ${t("highlight.summary", { found, total: block.targets.length })}`}
        {checked && stray > 0 && ` · ${t("highlight.strayCount", { count: stray })}`}
      </p>
    </div>
  )
}

export function HighlightBlock({ block }: { block: BlockOfType<"highlight"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <HighlightEditor
          block={block}
          value={info.answer as TextRange[] | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}
