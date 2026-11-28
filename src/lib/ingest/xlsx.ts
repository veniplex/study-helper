import type { ChunkLocator } from "@/lib/model"
import type { Segment } from "./types"
import { attr, blocks, decodeXml, openTags, parseRels, resolveTarget, utf8 } from "./xml"
import { OFFICE_ZIP_LIMITS, safeUnzip, type ZipLimits } from "./zip"

const WANTED =
  /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/

/** Column letters ("AB") to a 0-based index. */
function columnIndex(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0].toUpperCase() ?? "A"
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function sharedStrings(xml: string | undefined): string[] {
  if (!xml) return []
  return blocks(xml, "si").map(([, inner]) => {
    const withoutPhonetic = inner.replace(/<(?:[A-Za-z0-9]+:)?rPh\b[\s\S]*?<\/(?:[A-Za-z0-9]+:)?rPh>/g, "")
    return blocks(withoutPhonetic, "t")
      .map(([, t]) => decodeXml(t.replace(/<[^>]+>/g, "")))
      .join("")
  })
}

/** Row lines of a worksheet: cells joined with " | ", empty rows dropped. */
function sheetRows(xml: string, strings: string[]): string[] {
  const lines: string[] = []
  for (const [, rowInner] of blocks(xml, "row")) {
    const cells: string[] = []
    const re = /<(?:[A-Za-z0-9]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9]+:)?c>)/g
    let m: RegExpExecArray | null
    let fallbackCol = 0
    while ((m = re.exec(rowInner)) !== null) {
      const tag = m[1] ?? ""
      const inner = m[2] ?? ""
      const ref = attr(` ${tag}`, "r")
      const col = ref ? columnIndex(ref) : fallbackCol
      fallbackCol = col + 1
      const type = attr(` ${tag}`, "t")
      let value = ""
      if (type === "inlineStr") {
        value = blocks(inner, "t")
          .map(([, t]) => decodeXml(t.replace(/<[^>]+>/g, "")))
          .join("")
      } else {
        const v = blocks(inner, "v")[0]?.[1]
        if (v == null) continue
        const raw = decodeXml(v)
        if (type === "s") value = strings[Number(raw)] ?? ""
        else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE"
        else if (type === "e") value = ""
        else value = raw
      }
      value = value.replace(/\s+/g, " ").trim()
      if (value) cells[col] = value
    }
    if (cells.some(Boolean)) {
      const last = cells.length
      lines.push(Array.from({ length: last }, (_, i) => cells[i] ?? "").join(" | "))
    }
  }
  return lines
}

/**
 * One `table` segment per sheet: a first line with the sheet name, then one line
 * per row ("A | B | C"). The locator is the sheet's position in the workbook
 * (kind `page`, label `sheet "Name"`): spreadsheets have no pages, and the
 * locator kinds have no sheet kind yet.
 */
export function extractXlsxSegments(
  buffer: Uint8Array,
  limits: ZipLimits = OFFICE_ZIP_LIMITS
): Segment[] {
  const files = safeUnzip(buffer, { limits, include: (n) => WANTED.test(n) })
  const strings = sharedStrings(utf8(files["xl/sharedStrings.xml"]))

  // Sheets in workbook order, resolved through the workbook relationships.
  const sheets: Array<{ name: string; path: string }> = []
  const workbook = utf8(files["xl/workbook.xml"])
  if (workbook) {
    const rels = parseRels(utf8(files["xl/_rels/workbook.xml.rels"]))
    for (const tag of openTags(workbook, "sheet")) {
      const name = attr(tag, "name")
      const rel = rels.get(attr(tag, "r:id") ?? "")
      if (!name || !rel) continue
      const path = resolveTarget("xl", rel.target)
      if (files[path]) sheets.push({ name, path })
    }
  }
  if (sheets.length === 0) {
    Object.keys(files)
      .filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
      .forEach((path, i) => sheets.push({ name: `Sheet ${i + 1}`, path }))
  }

  const segments: Segment[] = []
  sheets.forEach((sheet, i) => {
    const rows = sheetRows(utf8(files[sheet.path]) ?? "", strings)
    if (rows.length === 0) return
    const locator: ChunkLocator = {
      kind: "page",
      start: i + 1,
      label: `sheet "${sheet.name}"`,
    }
    segments.push({
      text: [sheet.name, ...rows].join("\n"),
      kind: "table",
      locator,
      headingPath: [sheet.name],
    })
  })

  // No usable sheets (stripped workbook): fall back to the shared strings alone.
  if (segments.length === 0 && strings.some((s) => s.trim())) {
    segments.push({ text: strings.filter((s) => s.trim()).join(" "), kind: "text", locator: null })
  }
  return segments
}
