"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Chip, QuizOption, type QuizState } from "@/components/bento"
import { isMultipleChoice, type BlockOfType } from "@/lib/luf"
import { StateMark } from "../primitives"
import { ClosedShell, type EditorProps } from "./shell"

type ChoiceLike = Pick<BlockOfType<"choice">, "options" | "correct" | "multiple">

const isTextTarget = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)

/**
 * Single choice is a radiogroup (arrow keys move and select), multiple choice a group of checkboxes.
 * With focus inside the block the keys 1 to 9 pick an option; they are ignored while typing in an input.
 * Enter on an option that is already chosen presses the primary button.
 */
export function ChoiceEditor({ block, value = [], onChange, locked, parts, reveal, labelledBy, onSubmit }: EditorProps<ChoiceLike, string[]>) {
  const t = useTranslations("luf")
  const multiple = isMultipleChoice(block)
  const groupRef = React.useRef<HTMLDivElement>(null)
  const checked = parts !== undefined

  const focusOption = (index: number) => {
    groupRef.current?.querySelectorAll<HTMLElement>("[data-option]")[index]?.focus()
  }
  const choose = (id: string) => {
    if (locked) return
    if (multiple) onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id])
    else onChange([id])
  }
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTextTarget(e.target)) return
    const options = block.options
    if (/^[1-9]$/.test(e.key)) {
      const index = Number(e.key) - 1
      const opt = options[index]
      if (!opt) return
      e.preventDefault()
      choose(opt.id)
      focusOption(index)
      return
    }
    const currentId = (e.target as HTMLElement).closest("[data-option]")?.getAttribute("data-option")
    const here = options.findIndex((o) => o.id === currentId)
    if (!multiple && here >= 0 && ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(e.key)) {
      e.preventDefault()
      const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1
      const next = (here + step + options.length) % options.length
      choose((options[next] as { id: string }).id)
      focusOption(next)
      return
    }
    if (e.key === "Enter" && here >= 0 && value.includes((options[here] as { id: string }).id) && onSubmit) {
      e.preventDefault()
      onSubmit()
    }
  }

  const firstFocusable = value.length > 0 ? block.options.findIndex((o) => value.includes(o.id)) : 0
  return (
    <div ref={groupRef} className="luf-options" role={multiple ? "group" : "radiogroup"} aria-labelledby={labelledBy} onKeyDown={onKeyDown}>
      {block.options.map((o, i) => {
        const selected = value.includes(o.id)
        const isKey = block.correct.includes(o.id)
        let state: QuizState | undefined
        let stateLabel: string | undefined
        if (checked && selected) {
          state = isKey ? "correct" : "wrong"
          stateLabel = t(isKey ? "state.correct" : "state.wrong")
        } else if (checked && reveal && isKey) {
          state = "correct"
          stateLabel = t("state.correctAnswer")
        } else if (selected) state = "selected"
        return (
          <QuizOption
            key={o.id}
            data-option={o.id}
            letter={String.fromCharCode(65 + i)}
            state={state}
            stateLabel={stateLabel}
            role={multiple ? "checkbox" : "radio"}
            aria-checked={selected}
            aria-pressed={undefined}
            aria-disabled={locked || undefined}
            aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
            tabIndex={multiple || i === firstFocusable ? 0 : -1}
            onClick={() => choose(o.id)}
          >
            {o.text}
          </QuizOption>
        )
      })}
    </div>
  )
}

export function ChoiceBlock({ block }: { block: BlockOfType<"choice"> }) {
  return (
    <ClosedShell block={block} as="plain">
      {({ info, labelledBy, onChange, onSubmit }) => (
        <ChoiceEditor
          block={block}
          value={info.answer as string[] | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
          labelledBy={labelledBy}
          onSubmit={onSubmit}
        />
      )}
    </ClosedShell>
  )
}

type TrueFalseLike = Pick<BlockOfType<"true_false">, "statements">

export function TrueFalseEditor({ block, value = {}, onChange, locked, parts, reveal }: EditorProps<TrueFalseLike, Record<string, boolean>>) {
  const t = useTranslations("luf")
  const base = React.useId()
  return (
    <ul className="luf-tf">
      {block.statements.map((s) => {
        const answered = Object.prototype.hasOwnProperty.call(value, s.id)
        const ok = parts?.[s.id]
        const set = (v: boolean) => {
          if (!locked) onChange({ ...value, [s.id]: v })
        }
        const nameId = `${base}-${s.id}`
        return (
          <li key={s.id} className="luf-tf__row" data-verdict={parts ? (ok ? "correct" : "wrong") : undefined}>
            <span id={nameId} className="luf-tf__text">
              {s.text}
            </span>
            <span className="luf-tf__chips" role="group" aria-labelledby={nameId}>
              <Chip pressed={answered && value[s.id] === true} aria-disabled={locked || undefined} onClick={() => set(true)}>
                {t("trueFalse.true")}
              </Chip>
              <Chip pressed={answered && value[s.id] === false} aria-disabled={locked || undefined} onClick={() => set(false)}>
                {t("trueFalse.false")}
              </Chip>
            </span>
            {parts && <StateMark verdict={ok ? "correct" : "wrong"} />}
            {parts && reveal && !ok && (
              <span className="luf-tf__key">{t("trueFalse.answerWas", { value: t(s.correct ? "trueFalse.true" : "trueFalse.false") })}</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export function TrueFalseBlock({ block }: { block: BlockOfType<"true_false"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <TrueFalseEditor
          block={block}
          value={info.answer as Record<string, boolean> | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}
