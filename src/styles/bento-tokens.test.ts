import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import tokens from "./bento-tokens.json"

const root = path.resolve(__dirname, "../..")
const themes = ["light", "dark"] as const
type Theme = (typeof themes)[number]

function color(name: string, theme: Theme): string {
  const token = tokens.color.tokens.find((t) => t.name === name)
  if (!token) throw new Error(`Unknown token ${name}`)
  return token.value[theme]
}

function channel(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}

/** WCAG 2.x contrast ratio of two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

/** `fg` at `alpha` painted over `bg`. */
function blend(fg: string, bg: string, alpha: number): string {
  const f = parseInt(fg.slice(1), 16)
  const b = parseInt(bg.slice(1), 16)
  const ch = (shift: number) =>
    Math.round(((f >> shift) & 255) * alpha + ((b >> shift) & 255) * (1 - alpha))
      .toString(16)
      .padStart(2, "0")
  return `#${ch(16)}${ch(8)}${ch(0)}`
}

const PASTELS = ["lilac", "mint", "peach", "sky", "lemon", "rose"].map((n) => `tile-${n}`)

describe("bento-tokens.css", () => {
  it("is up to date with bento-tokens.json (run: node scripts/build-bento-tokens.mjs)", () => {
    expect(() =>
      execFileSync(process.execPath, ["scripts/build-bento-tokens.mjs", "--check"], {
        cwd: root,
        stdio: "pipe",
      })
    ).not.toThrow()
  })

  it("defines every token from the json under the name bento-pop.css expects", () => {
    const css = readFileSync(path.join(root, "src/styles/bento-tokens.css"), "utf8")
    const names = [
      ...tokens.color.tokens,
      ...tokens.shadow.tokens,
      ...tokens.spacing.tokens,
      ...tokens.radius.tokens,
      ...tokens.size.tokens,
    ].map((t) => t.name)
    for (const name of names) expect(css, name).toContain(`--${name}:`)
    expect(css).toContain("--font-display:")
    expect(css).toContain("--font-sans:")
    const groups: { styles: { name: string }[] }[] = tokens.type.groups
    for (const style of groups.flatMap((g) => g.styles)) {
      expect(css, style.name).toContain(`.bp-${style.name} {`)
    }
  })
})

describe.each(themes)("contrast, %s theme", (theme) => {
  const ratio = (fg: string, bg: string) => contrast(color(fg, theme), color(bg, theme))

  const text: [string, string][] = [
    ["ink", "bg"],
    ["ink", "surface"],
    ["muted", "bg"],
    ["muted", "surface"],
    // Used by the restyled shadcn primitives (muted-foreground on bg-muted, secondary/accent surfaces).
    ["ink", "surface-2"],
    ["muted", "surface-2"],
    ["ink", "accent-soft"],
    ["on-inverse", "inverse"],
    ["on-accent", "accent"],
    ["on-accent", "danger"],
    // Links and status text sit on bg or surface.
    ["accent", "bg"],
    ["accent", "surface"],
    ["success", "bg"],
    ["success", "surface"],
    ["warning", "bg"],
    ["warning", "surface"],
    ["danger", "bg"],
    ["danger", "surface"],
    ...PASTELS.map((p): [string, string] => ["on-tile", p]),
  ]
  it.each(text)("%s on %s reaches 4.5:1", (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(PASTELS)("on-tile at 80%% (the tile meta line) on %s reaches 4.5:1", (tile) => {
    const meta = blend(color("on-tile", theme), color(tile, theme), 0.8)
    expect(contrast(meta, color(tile, theme))).toBeGreaterThanOrEqual(4.5)
  })

  const graphics: [string, string][] = [
    ["border-strong", "surface"],
    ["border-strong", "bg"],
    ["focus", "surface"],
    ["focus", "bg"],
    // Tailwind chart-1..5 (accent, success, warning, danger, border-strong) on surface.
    ["accent", "surface"],
    ["success", "surface"],
    ["warning", "surface"],
    ["danger", "surface"],
    ["inverse", "bg"],
  ]
  it.each(graphics)("%s on %s reaches 3:1", (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(3)
  })
})
