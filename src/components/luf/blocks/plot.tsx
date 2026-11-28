"use client"

import * as React from "react"
import { useLocale, useTranslations } from "next-intl"
import { evaluateExpression, formatNumber, type BlockOfType, type Value } from "@/lib/luf"
import { useErrorOnce, usePlayer } from "../context"
import { BlockSources } from "../primitives"

const W = 360
const H = 230
const M = { left: 48, right: 14, top: 30, bottom: 40 }
const SAMPLES = 41

interface Point {
  x: number
  y: number | null
}

export interface PlotModel {
  series: { label: string; points: Point[]; min: { x: number; y: number } | null; max: { x: number; y: number } | null }[]
  marker: { x: number; y: number } | null
  yMin: number
  yMax: number
}

/** Sample the series over [x.min, x.max] with `x.var` overridden (spec 6.4); other variables keep their value. */
export function buildPlot(
  block: BlockOfType<"plot">,
  vars: Record<string, Value>,
  blocks: ReturnType<typeof usePlayer>["evalCtx"]["blocks"],
  onError: (message: string) => void,
): PlotModel {
  const base = new Map<string, Value>(Object.entries(vars))
  const xs = Array.from({ length: SAMPLES }, (_, k) => block.x.min + ((block.x.max - block.x.min) * k) / (SAMPLES - 1))
  const series = block.series.map((s) => {
    const points: Point[] = xs.map((x) => {
      try {
        const v = evaluateExpression(s.expr, { vars: new Map(base).set(block.x.var, x), blocks })
        return { x, y: typeof v === "number" && Number.isFinite(v) ? v : null }
      } catch (e) {
        onError((e as Error).message)
        return { x, y: null }
      }
    })
    const ok = points.filter((p): p is { x: number; y: number } => p.y !== null)
    const min = ok.length ? ok.reduce((a, p) => (p.y < a.y ? p : a)) : null
    const max = ok.length ? ok.reduce((a, p) => (p.y > a.y ? p : a)) : null
    return { label: s.label, points, min, max }
  })
  const current = vars[block.x.var]
  let marker: PlotModel["marker"] = null
  if (block.marker_expr !== undefined && typeof current === "number") {
    try {
      const y = evaluateExpression(block.marker_expr, { vars: base, blocks })
      if (typeof y === "number" && Number.isFinite(y)) marker = { x: current, y }
    } catch (e) {
      onError((e as Error).message)
    }
  }
  const ys = [...series.flatMap((s) => s.points.flatMap((p) => (p.y === null ? [] : [p.y]))), ...(marker ? [marker.y] : [])]
  let yMin = ys.length ? Math.min(...ys) : 0
  let yMax = ys.length ? Math.max(...ys) : 1
  if (yMax - yMin < 1e-9) {
    yMin -= 1
    yMax += 1
  } else {
    const pad = (yMax - yMin) * 0.08
    yMin -= pad
    yMax += pad
  }
  return { series, marker, yMin, yMax }
}

function pathOf(points: Point[], sx: (x: number) => number, sy: (y: number) => number): string {
  let d = ""
  let pen = false
  for (const p of points) {
    if (p.y === null) {
      pen = false
      continue
    }
    d += `${pen ? "L" : "M"}${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)} `
    pen = true
  }
  return d.trim()
}

/**
 * Hand-written accessible line chart of one or two series over the x variable, with a marker at the
 * current value. Series differ by line style as well as colour; a text alternative states minimum,
 * maximum and current values. No chart library.
 */
export function PlotBlock({ block }: { block: BlockOfType<"plot"> }) {
  const t = useTranslations("luf")
  const locale = useLocale()
  const { state, evalCtx } = usePlayer()
  const once = useErrorOnce()
  const descId = React.useId()
  const model = React.useMemo(
    () => buildPlot(block, state.vars, evalCtx.blocks, (message) => once(`plot:${block.id}`, { code: "expression_error", blockId: block.id, message })),
    [block, state.vars, evalCtx.blocks, once],
  )
  const n = (v: number) => formatNumber(v, { locale, maxFractionDigits: 2 })
  const sx = (x: number) => M.left + ((x - block.x.min) / (block.x.max - block.x.min)) * (W - M.left - M.right)
  const sy = (y: number) => H - M.bottom - ((y - model.yMin) / (model.yMax - model.yMin)) * (H - M.top - M.bottom)
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => block.x.min + f * (block.x.max - block.x.min))
  const yTicks = [0, 1 / 3, 2 / 3, 1].map((f) => model.yMin + f * (model.yMax - model.yMin))
  const yTitle = block.series.map((s) => s.label).join(" / ")

  const summary = [
    t("plot.intro", { xvar: block.x.var, xmin: n(block.x.min), xmax: n(block.x.max) }),
    ...model.series.map((s) =>
      s.min && s.max
        ? t("plot.series", { label: s.label, min: n(s.min.y), minAt: n(s.min.x), max: n(s.max.y), maxAt: n(s.max.x) })
        : t("plot.noData", { label: s.label }),
    ),
    model.marker ? t("plot.current", { xvar: block.x.var, x: n(model.marker.x), y: n(model.marker.y) }) : "",
  ]
    .filter(Boolean)
    .join(" ")

  const styles = [
    { stroke: "var(--on-tile)", dash: undefined },
    { stroke: "var(--accent)", dash: "7 5" },
  ]

  return (
    <figure className="luf-display luf-plot" data-block={block.id} data-type="plot">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("plot.title", { series: yTitle })} aria-describedby={descId} className="luf-plot__svg">
        <text x={M.left} y={14} className="luf-plot__title">
          {yTitle}
        </text>
        {yTicks.map((v, i) => (
          <g key={`y${i}`}>
            <line x1={M.left} x2={W - M.right} y1={sy(v)} y2={sy(v)} className="luf-plot__grid" />
            <text x={M.left - 6} y={sy(v) + 4} textAnchor="end" className="luf-plot__tick">
              {n(v)}
            </text>
          </g>
        ))}
        {xTicks.map((v, i) => (
          <text key={`x${i}`} x={sx(v)} y={H - M.bottom + 16} textAnchor="middle" className="luf-plot__tick">
            {n(v)}
          </text>
        ))}
        <line x1={M.left} x2={W - M.right} y1={H - M.bottom} y2={H - M.bottom} className="luf-plot__axis" />
        <line x1={M.left} x2={M.left} y1={M.top} y2={H - M.bottom} className="luf-plot__axis" />
        <text x={(M.left + W - M.right) / 2} y={H - 6} textAnchor="middle" className="luf-plot__axislabel">
          {block.x.var}
        </text>
        {model.series.map((s, i) => (
          <path key={i} d={pathOf(s.points, sx, sy)} fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" stroke={(styles[i] ?? styles[0]!).stroke} strokeDasharray={(styles[i] ?? styles[0]!).dash} />
        ))}
        {model.marker && (
          <g>
            <line x1={sx(model.marker.x)} x2={sx(model.marker.x)} y1={sy(model.marker.y)} y2={H - M.bottom} className="luf-plot__guide" />
            <circle cx={sx(model.marker.x)} cy={sy(model.marker.y)} r={6.5} className="luf-plot__marker" />
          </g>
        )}
      </svg>
      <p id={descId} className="sr-only">
        {summary}
      </p>
      <ul className="luf-plot__legend" aria-label={t("plot.legend")}>
        {block.series.map((s, i) => (
          <li key={i}>
            <svg width="30" height="8" aria-hidden="true">
              <line x1="1" x2="29" y1="4" y2="4" strokeWidth="3" strokeLinecap="round" stroke={(styles[i] ?? styles[0]!).stroke} strokeDasharray={(styles[i] ?? styles[0]!).dash} />
            </svg>
            {s.label}
          </li>
        ))}
        {model.marker && (
          <li>
            <svg width="30" height="12" aria-hidden="true">
              <circle cx="15" cy="6" r="5" className="luf-plot__marker" />
            </svg>
            {t("plot.marker")}
          </li>
        )}
      </ul>
      <BlockSources block={block} />
    </figure>
  )
}
