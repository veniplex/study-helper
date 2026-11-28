import type { Value } from "./expr"

export interface FormatOptions {
  /** BCP 47 tag. When set, numbers use `Intl.NumberFormat`; otherwise a plain dot-decimal rendering. */
  locale?: string
  /** Max fraction digits for numbers. Default 2. */
  maxFractionDigits?: number
}

/** Render a number without float noise: at most 2 decimals, no trailing zeros. */
export function formatNumber(n: number, opts: FormatOptions = {}): string {
  const digits = opts.maxFractionDigits ?? 2
  if (opts.locale) {
    try {
      return new Intl.NumberFormat(opts.locale, { maximumFractionDigits: digits }).format(n)
    } catch {
      // invalid locale: fall through
    }
  }
  const f = 10 ** digits
  const r = (Math.sign(n) * Math.round(Math.abs(n) * f)) / f
  return Object.is(r, -0) ? "0" : String(r)
}

/** `format("€{value}", 3)` is `"€3"`. Without a format the value is rendered as is. */
export function formatValue(format: string | undefined, value: Value, opts: FormatOptions = {}): string {
  const text = typeof value === "number" ? formatNumber(value, opts) : String(value)
  if (!format) return text
  return format.split("{value}").join(text)
}
