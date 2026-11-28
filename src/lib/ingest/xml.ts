/** Tiny regex-based XML helpers for OOXML parts. No DOM, no dependencies. */

const NAMED: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
}

export function decodeXml(s: string): string {
  return s.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m) => {
    const named = NAMED[m.toLowerCase()]
    if (named) return named
    const code = m[2] === "x" || m[2] === "X" ? parseInt(m.slice(3, -1), 16) : parseInt(m.slice(2, -1), 10)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
  })
}

/** Removes all tags (and decodes entities). */
export function stripTags(xml: string): string {
  return decodeXml(xml.replace(/<[^>]+>/g, ""))
}

/** Value of attribute `name` in an opening tag string, or null. */
export function attr(tag: string, name: string): string | null {
  const m = new RegExp(`(?:^|[\\s<])(?:[A-Za-z0-9]+:)?${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag)
  if (!m) return null
  return decodeXml(m[2] ?? m[3] ?? "")
}

/** All `<tag ...>...</tag>` blocks (namespace prefix optional) as [openingTag, inner]. */
export function blocks(xml: string, tag: string): Array<[string, string]> {
  const re = new RegExp(
    `<((?:[A-Za-z0-9]+:)?${tag})(\\s[^>]*)?>([\\s\\S]*?)</\\1>`,
    "g"
  )
  const out: Array<[string, string]> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    if (m[2]?.endsWith("/")) {
      // A self-closing `<x a="1"/>` is not an opening tag: resume right after it.
      re.lastIndex = m.index + m[0].indexOf(">") + 1
      continue
    }
    out.push([`<${m[1]}${m[2] ?? ""}>`, m[3] ?? ""])
  }
  return out
}

/** Self-closing or empty opening tags `<tag .../>` of one kind, as strings. */
export function openTags(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[A-Za-z0-9]+:)?${tag}(?:\\s[^>]*)?/?>`, "g")
  return xml.match(re) ?? []
}

/** Concatenated text of every `<tag>` run inside `xml` (`a:t`, `w:t`, `t`). */
export function textOfRuns(xml: string, tag: string): string {
  return blocks(xml, tag)
    .map(([, inner]) => decodeXml(inner.replace(/<[^>]+>/g, "")))
    .join("")
}

/** Resolves a relationship target against the folder of the part that owns the rels file. */
export function resolveTarget(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1)
  const parts = `${baseDir}/${target}`.split("/")
  const out: string[] = []
  for (const p of parts) {
    if (p === "..") out.pop()
    else if (p && p !== ".") out.push(p)
  }
  return out.join("/")
}

/** Relationship Id → Target for a `.rels` part. */
export function parseRels(xml: string | undefined): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>()
  if (!xml) return map
  for (const tag of openTags(xml, "Relationship")) {
    const id = attr(tag, "Id")
    const target = attr(tag, "Target")
    if (id && target) map.set(id, { target, type: attr(tag, "Type") ?? "" })
  }
  return map
}

const decoder = new TextDecoder("utf-8")
export const utf8 = (data: Uint8Array | undefined): string | undefined =>
  data ? decoder.decode(data) : undefined
