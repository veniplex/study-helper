import { describe, expect, it } from "vitest"
import { BLOCK_TYPES } from "@/lib/luf"
import de from "../../../messages/de.json"
import en from "../../../messages/en.json"

type Tree = { [k: string]: string | Tree }

function flatten(tree: Tree, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(tree)) {
    if (typeof v === "string") out[prefix + k] = v
    else Object.assign(out, flatten(v, `${prefix}${k}.`))
  }
  return out
}

/** Argument names of an ICU message: `{name}`, `{name, number}`, `{count, plural, ...}` (nested branches skipped). */
function args(message: string): string[] {
  const names = new Set<string>()
  let depth = 0
  let start = -1
  for (let i = 0; i < message.length; i++) {
    const c = message[i]
    if (c === "{") {
      if (depth === 0) start = i + 1
      depth++
    } else if (c === "}") {
      depth--
      if (depth === 0 && start >= 0) {
        const name = message.slice(start, i).split(",")[0]!.trim()
        if (/^\w+$/.test(name)) names.add(name)
        // Arguments inside plural branches.
        const inner = message.slice(start, i)
        if (inner.includes(",")) for (const m of inner.matchAll(/\{(\w+)\}/g)) names.add(m[1]!)
      }
    }
  }
  return [...names].sort()
}

describe("luf messages", () => {
  const a = flatten(en.luf as Tree)
  const b = flatten(de.luf as Tree)

  it("have the same keys in both locales", () => {
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort())
  })

  it("use the same ICU arguments in both locales", () => {
    for (const key of Object.keys(a)) expect(args(b[key]!), key).toEqual(args(a[key]!))
  })

  it("are never empty and carry no exclamation marks", () => {
    for (const [key, value] of [...Object.entries(a), ...Object.entries(b)]) {
      expect(value.trim(), key).not.toBe("")
      expect(value, key).not.toContain("!")
    }
  })

  it("name every block type", () => {
    const types = (en.luf as { blockType: Record<string, string> }).blockType
    expect(Object.keys(types).sort()).toEqual([...BLOCK_TYPES].sort())
    expect(Object.keys((de.luf as { blockType: Record<string, string> }).blockType).sort()).toEqual([...BLOCK_TYPES].sort())
  })

  it("fix the labels of the primary button", () => {
    expect(en.luf.primary).toEqual({ check: "Check", next: "Next", finish: "Finish" })
    expect(de.luf.primary).toEqual({ check: "Prüfen", next: "Weiter", finish: "Abschließen" })
  })
})
