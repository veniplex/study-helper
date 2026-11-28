"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Chip, ChipRow, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TextField } from "@/components/bento"
import type { BlockOfType } from "@/lib/luf"
import { StateMark } from "../primitives"
import { FigureMedia } from "./display"
import { gapOrder } from "../solution"
import { ClosedShell, type EditorProps } from "./shell"

const GAP_TOKEN = /(\{\{\s*[^}\s]+\s*\}\})/
const GAP_ID = /^\{\{\s*([^}\s]+)\s*\}\}$/

const hasKey = (rec: object, key: string) => Object.prototype.hasOwnProperty.call(rec, key)

/** Native select in the TextField look, for a fixed list of answers inside a table cell or next to a marker. */
function OptionSelect({
  label,
  options,
  value,
  onChange,
  readOnly,
  invalid,
  id,
}: {
  label: string
  options: readonly string[]
  value: string
  onChange: (v: string) => void
  readOnly: boolean
  invalid: boolean
  id?: string
}) {
  const t = useTranslations("luf")
  return (
    <select
      id={id}
      className="bp-input luf-select"
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-readonly={readOnly || undefined}
      value={value}
      onChange={(e) => {
        if (!readOnly) onChange(e.target.value)
      }}
    >
      <option value="">{t("select.choose")}</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  )
}

// ---------------------------------------------------------------- cloze

type ClozeLike = Pick<BlockOfType<"cloze">, "template" | "gaps">

/**
 * Gaps with `options` are buttons in the sentence; the options of the active gap are a Chip bank under
 * it (select, then place). Other gaps are inline text inputs.
 */
export function ClozeEditor({ block, value = {}, onChange, locked, parts }: EditorProps<ClozeLike, Record<string, string>>) {
  const t = useTranslations("luf")
  const ids = React.useMemo(() => gapOrder(block.template, block.gaps), [block.template, block.gaps])
  const [active, setActive] = React.useState<string | null>(null)
  const empty = (id: string) => !hasKey(value, id) || value[id] === ""
  const activeId = active && ids.includes(active) ? active : (ids.find((id) => block.gaps[id]?.options && empty(id)) ?? null)
  const total = ids.length

  const set = (id: string, v: string) => {
    if (!locked) onChange({ ...value, [id]: v })
  }
  const place = (id: string, option: string) => {
    if (locked) return
    const next = { ...value, [id]: value[id] === option ? "" : option }
    onChange(next)
    const following = ids.find((g) => g !== id && block.gaps[g]?.options && (!hasKey(next, g) || next[g] === ""))
    setActive(following ?? null)
  }

  const renderGap = (id: string) => {
    const gap = block.gaps[id]
    if (!gap) return null
    const n = ids.indexOf(id) + 1
    const v = hasKey(value, id) ? (value[id] as string) : ""
    const ok = parts?.[id]
    const verdict = parts ? (ok ? "correct" : "wrong") : undefined
    const label = t("cloze.gapLabel", { n, total, value: v === "" ? t("cloze.empty") : v })
    if (gap.options) {
      return (
        <span key={id} className="luf-gap-wrap" data-verdict={verdict}>
          <button
            type="button"
            className="luf-gap"
            aria-pressed={activeId === id}
            aria-label={label}
            aria-disabled={locked || undefined}
            onClick={() => !locked && setActive(id)}
          >
            {v === "" ? <span aria-hidden="true">{"…"}</span> : v}
          </button>
          {verdict && <StateMark verdict={verdict} hideWord />}
        </span>
      )
    }
    const width = Math.max(5, ...gap.accept.map((a) => a.length)) + 2
    return (
      <span key={id} className="luf-gap-wrap" data-verdict={verdict}>
        <input
          className="bp-input luf-gap-input"
          style={{ width: `${width}ch` }}
          aria-label={label}
          aria-invalid={verdict === "wrong" || undefined}
          readOnly={locked}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={v}
          onChange={(e) => set(id, e.target.value)}
        />
        {verdict && <StateMark verdict={verdict} hideWord />}
      </span>
    )
  }

  const tokens = block.template.split(GAP_TOKEN)
  const rendered = new Set<string>()
  const activeGap = activeId ? block.gaps[activeId] : undefined
  return (
    <div className="luf-cloze">
      <p className="luf-cloze__text">
        {tokens.map((tok, i) => {
          const m = GAP_ID.exec(tok)
          const id = m?.[1]
          if (id && hasKey(block.gaps, id)) {
            rendered.add(id)
            return <React.Fragment key={i}>{renderGap(id)}</React.Fragment>
          }
          return <React.Fragment key={i}>{tok}</React.Fragment>
        })}
        {ids.filter((id) => !rendered.has(id)).map((id) => renderGap(id))}
      </p>
      {activeId && activeGap?.options && !locked && (
        <div role="group" aria-label={t("cloze.optionsFor", { n: ids.indexOf(activeId) + 1 })} className="luf-cloze__bank">
          <ChipRow>
            {activeGap.options.map((o) => (
              <Chip key={o} pressed={value[activeId] === o} onClick={() => place(activeId, o)}>
                {o}
              </Chip>
            ))}
          </ChipRow>
        </div>
      )}
    </div>
  )
}

export function ClozeBlock({ block }: { block: BlockOfType<"cloze"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <ClozeEditor
          block={block}
          value={info.answer as Record<string, string> | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}

// ---------------------------------------------------------------- numeric

type NumericLike = Pick<BlockOfType<"numeric">, "unit">

export function NumericEditor({ block, value, onChange, locked, parts }: EditorProps<NumericLike, string | number>) {
  const t = useTranslations("luf")
  const key = parts ? Object.values(parts)[0] : undefined
  return (
    <div className="luf-numeric" data-verdict={parts ? (key ? "correct" : "wrong") : undefined}>
      <TextField
        label={block.unit ? t("numeric.labelUnit", { unit: block.unit }) : t("numeric.label")}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        readOnly={locked}
        value={value === undefined ? "" : String(value)}
        onChange={(e) => !locked && onChange(e.target.value)}
        error={parts && !key ? t("numeric.wrong") : undefined}
        hint={parts && key ? t("state.correct") : undefined}
      />
    </div>
  )
}

export function NumericBlock({ block }: { block: BlockOfType<"numeric"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <NumericEditor
          block={block}
          value={info.answer as string | number | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}

// ---------------------------------------------------------------- label

type LabelLike = Pick<BlockOfType<"label">, "figure_id" | "regions" | "id">

export function LabelEditor({ block, value = {}, onChange, locked, parts }: EditorProps<LabelLike, Record<string, string>>) {
  const t = useTranslations("luf")
  const base = React.useId()
  const fieldId = (rid: string) => `${base}-${rid}`
  const focusField = (rid: string) => document.getElementById(fieldId(rid))?.focus()
  return (
    <div className="luf-label">
      <FigureMedia figureId={block.figure_id} alt={t("label.figureAlt")} blockId={block.id}>
        {block.regions.map((r, i) => (
          <button
            key={r.id}
            type="button"
            className="luf-marker"
            style={{ left: `${r.x}%`, top: `${r.y}%` }}
            aria-label={t("label.markerButton", { n: i + 1 })}
            onClick={() => focusField(r.id)}
          >
            <span aria-hidden="true">{i + 1}</span>
          </button>
        ))}
      </FigureMedia>
      <ul className="luf-label__rows">
        {block.regions.map((r, i) => {
          const v = hasKey(value, r.id) ? (value[r.id] as string) : ""
          const ok = parts?.[r.id]
          const set = (next: string) => {
            if (!locked) onChange({ ...value, [r.id]: next })
          }
          return (
            <li key={r.id} className="luf-label__row" data-verdict={parts ? (ok ? "correct" : "wrong") : undefined}>
              <span className="luf-marker-badge" aria-hidden="true">
                {i + 1}
              </span>
              {r.options ? (
                <div className="bp-field luf-label__field">
                  <label className="bp-field__label" htmlFor={fieldId(r.id)}>
                    {t("label.marker", { n: i + 1 })}
                  </label>
                  <OptionSelect id={fieldId(r.id)} label={t("label.marker", { n: i + 1 })} options={r.options} value={v} onChange={set} readOnly={locked} invalid={ok === false} />
                </div>
              ) : (
                <TextField
                  id={fieldId(r.id)}
                  fieldClassName="luf-label__field"
                  label={t("label.marker", { n: i + 1 })}
                  autoComplete="off"
                  spellCheck={false}
                  readOnly={locked}
                  value={v}
                  onChange={(e) => set(e.target.value)}
                  error={parts && ok === false ? t("label.wrong") : undefined}
                />
              )}
              {parts && <StateMark verdict={ok ? "correct" : "wrong"} />}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function LabelBlock({ block }: { block: BlockOfType<"label"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <LabelEditor
          block={block}
          value={info.answer as Record<string, string> | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}

// ---------------------------------------------------------------- table_fill

export function TableFillEditor({
  block,
  value = {},
  onChange,
  locked,
  parts,
}: EditorProps<Pick<BlockOfType<"table_fill">, "columns" | "rows" | "blanks">, Record<string, string>>) {
  const t = useTranslations("luf")
  const blankAt = (r: number, c: number) => block.blanks.find((b) => b.row === r && b.col === c)
  return (
    <Table label={t("tableFill.label")}>
      <TableHeader>
        <TableRow>
          {block.columns.map((c, i) => (
            <TableHead key={i}>{c}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {block.rows.map((row, r) => (
          <TableRow key={r}>
            {row.map((cell, c) => {
              const blank = blankAt(r, c)
              if (!blank) return <TableCell key={c}>{cell}</TableCell>
              const v = hasKey(value, blank.id) ? (value[blank.id] as string) : ""
              const ok = parts?.[blank.id]
              const label = t("tableFill.cell", { column: block.columns[c] ?? "", row: row[0] || String(r + 1) })
              const set = (next: string) => {
                if (!locked) onChange({ ...value, [blank.id]: next })
              }
              return (
                <TableCell key={c} data-verdict={parts ? (ok ? "correct" : "wrong") : undefined}>
                  <span className="luf-cell">
                    {blank.options ? (
                      <OptionSelect label={label} options={blank.options} value={v} onChange={set} readOnly={locked} invalid={ok === false} />
                    ) : (
                      <input
                        className="bp-input luf-cell-input"
                        aria-label={label}
                        aria-invalid={ok === false || undefined}
                        readOnly={locked}
                        autoComplete="off"
                        spellCheck={false}
                        value={v}
                        onChange={(e) => set(e.target.value)}
                      />
                    )}
                    {parts && <StateMark verdict={ok ? "correct" : "wrong"} hideWord />}
                  </span>
                </TableCell>
              )
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

export function TableFillBlock({ block }: { block: BlockOfType<"table_fill"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <TableFillEditor
          block={block}
          value={info.answer as Record<string, string> | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}
