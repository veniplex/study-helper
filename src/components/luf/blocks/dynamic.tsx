"use client"

import * as React from "react"
import { useLocale, useTranslations } from "next-intl"
import { Meter, StatTile } from "@/components/bento"
import { evaluateExpression, formatValue, type BlockOfType, type Value } from "@/lib/luf"
import { useErrorOnce, usePlayer } from "../context"
import { LufMarkdown } from "../markdown"
import { BlockSources } from "../primitives"

/** Evaluate an expression of a block with the current variables. Failures are reported once and give `undefined`. */
export function useExprValue(blockId: string, src: string): Value | undefined {
  const { evalCtx } = usePlayer()
  const once = useErrorOnce()
  return React.useMemo(() => {
    try {
      return evaluateExpression(src, evalCtx)
    } catch (e) {
      once(`expr:${blockId}:${src}`, { code: "expression_error", blockId, message: (e as Error).message })
      return undefined
    }
  }, [src, evalCtx, blockId, once])
}

/**
 * The slider of the design system with a formatted value ("€3"): the Bento Slider can only append a
 * unit, but a block `format` can also prefix.
 */
export function SliderBlock({ block }: { block: BlockOfType<"slider"> }) {
  const { state, setAnswer, locale } = usePlayer()
  const id = React.useId()
  const raw = state.vars[block.bind]
  const value = typeof raw === "number" ? raw : block.min
  const display = formatValue(block.format, value, { locale })
  return (
    <div className="luf-display luf-slider" data-block={block.id} data-type="slider">
      <div className="bp-field">
        <label className="bp-field__label" htmlFor={id}>
          {block.label}: <span>{display}</span>
        </label>
        <input
          id={id}
          type="range"
          className="bp-slider"
          min={block.min}
          max={block.max}
          step={block.step}
          value={value}
          aria-valuetext={display}
          onChange={(e) => setAnswer(block.id, Number(e.target.value))}
        />
      </div>
      <BlockSources block={block} />
    </div>
  )
}

export function MeterBlock({ block }: { block: BlockOfType<"meter"> }) {
  const { locale } = usePlayer()
  const v = useExprValue(block.id, block.expr)
  const num = typeof v === "number" && Number.isFinite(v) ? v : undefined
  return (
    <div className="luf-display" data-block={block.id} data-type="meter">
      <Meter
        label={block.label}
        value={num === undefined ? 0 : (num / block.max) * 100}
        display={num === undefined ? "—" : formatValue(block.format, num, { locale })}
      />
      <BlockSources block={block} />
    </div>
  )
}

export function ValueBlock({ block }: { block: BlockOfType<"value"> }) {
  const t = useTranslations("luf")
  const locale = useLocale()
  const v = useExprValue(block.id, block.expr)
  return (
    <div className="luf-display luf-value" data-block={block.id} data-type="value">
      <StatTile value={v === undefined ? "—" : formatValue(block.format, v, { locale })} label={block.label ?? t("value.label")} />
      <BlockSources block={block} />
    </div>
  )
}

/** The first case whose condition holds, or nothing. A condition that fails to evaluate is skipped and reported. */
export function StateTextBlock({ block }: { block: BlockOfType<"state_text"> }) {
  const { evalCtx } = usePlayer()
  const once = useErrorOnce()
  const text = React.useMemo(() => {
    for (const c of block.cases) {
      try {
        if (evaluateExpression(c.when, evalCtx) === true) return c.md
      } catch (e) {
        once(`expr:${block.id}:${c.when}`, { code: "expression_error", blockId: block.id, message: (e as Error).message })
      }
    }
    return undefined
  }, [block, evalCtx, once])
  return (
    <div className="luf-display" data-block={block.id} data-type="state_text">
      <div role="status" aria-live="polite" className="luf-state-text">
        {text !== undefined && <LufMarkdown className="luf-text">{text}</LufMarkdown>}
      </div>
      <BlockSources block={block} />
    </div>
  )
}
