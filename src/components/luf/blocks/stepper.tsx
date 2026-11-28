"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { scoreBlock, type BlockOfType, type ClosedBlock, type StepperInputBlock } from "@/lib/luf"
import { usePlayer } from "../context"
import { LufMarkdown } from "../markdown"
import { StateMark } from "../primitives"
import { ChoiceEditor } from "./choice"
import { ClozeEditor, NumericEditor } from "./entry"
import { ClosedShell, type EditorProps } from "./shell"

function partsOf(block: StepperInputBlock, answer: unknown, enabled: boolean, ctx: ReturnType<typeof usePlayer>["evalCtx"]): Record<string, boolean> | undefined {
  if (!enabled) return undefined
  try {
    const r = scoreBlock({ ...block, points: 1 } as unknown as ClosedBlock, answer, ctx)
    return Object.fromEntries(r.parts.map((p) => [p.id, p.correct]))
  } catch {
    return undefined
  }
}

function StepperInput({
  input,
  md,
  index,
  value,
  onChange,
  locked,
  checked,
  correct,
  reveal,
}: {
  input: StepperInputBlock
  md?: string | undefined
  index: number
  value: unknown
  onChange: (a: unknown) => void
  locked: boolean
  checked: boolean
  correct: boolean | undefined
  reveal: boolean
}) {
  const t = useTranslations("luf")
  const { evalCtx } = usePlayer()
  const labelId = React.useId()
  const parts = React.useMemo(() => partsOf(input, value, checked, evalCtx), [input, value, checked, evalCtx])
  const common = { locked, parts, reveal, labelledBy: labelId }
  return (
    <div className="luf-stepper__input" data-block={input.id} role="group" aria-labelledby={labelId} data-verdict={checked ? (correct ? "correct" : "wrong") : undefined}>
      <div id={labelId} className="luf-stepper__label">
        {md && <LufMarkdown>{md}</LufMarkdown>}
        {input.prompt ? <LufMarkdown inline className="luf-prompt">{input.prompt}</LufMarkdown> : <span className="sr-only">{t("stepper.step", { n: index + 1 })}</span>}
      </div>
      {input.type === "choice" && <ChoiceEditor block={input} value={value as string[] | undefined} onChange={onChange} {...common} />}
      {input.type === "numeric" && <NumericEditor block={input} value={value as string | number | undefined} onChange={onChange} {...common} />}
      {input.type === "cloze" && <ClozeEditor block={input} value={value as Record<string, string> | undefined} onChange={onChange} {...common} />}
      {checked && <StateMark verdict={correct ? "correct" : "wrong"} />}
    </div>
  )
}

type StepperLike = Pick<BlockOfType<"stepper">, "steps">

/** Worked example: shown steps are text, input steps hold one choice, numeric or cloze input. */
export function StepperEditor({ block, value = {}, onChange, locked, parts, reveal }: EditorProps<StepperLike, Record<string, unknown>>) {
  return (
    <ol className="luf-stepper">
      {block.steps.map((s, i) =>
        "input" in s ? (
          <li key={i} className="luf-stepper__step" data-kind="input">
            <StepperInput
              input={s.input}
              md={s.md}
              index={i}
              value={value[s.input.id]}
              onChange={(a) => onChange({ ...value, [s.input.id]: a })}
              locked={locked}
              checked={parts !== undefined}
              correct={parts?.[s.input.id]}
              reveal={!!reveal}
            />
          </li>
        ) : (
          <li key={i} className="luf-stepper__step" data-kind="shown">
            <LufMarkdown>{s.shown}</LufMarkdown>
          </li>
        ),
      )}
    </ol>
  )
}

export function StepperBlock({ block }: { block: BlockOfType<"stepper"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <StepperEditor
          block={block}
          value={info.answer as Record<string, unknown> | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}
