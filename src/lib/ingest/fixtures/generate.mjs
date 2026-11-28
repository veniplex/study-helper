/**
 * Regenerates the small binary fixtures used by the ingest tests. Run with
 * `node src/lib/ingest/fixtures/generate.mjs`. The outputs are committed (except
 * bomb.pptx, which is built by the tests that need it), so this only has to run
 * when a fixture changes. Everything is assembled by hand from XML / PDF
 * operators, so there is no authoring-tool dependency.
 */
import { writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { strToU8, zipSync } from "fflate"

const dir = path.dirname(fileURLToPath(import.meta.url))
const out = (name, data) => writeFileSync(path.join(dir, name), data)

// ---------------------------------------------------------------- PDF
const pdfStr = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")

/**
 * pages: Array<Array<{ text, size, bold?, x?, y }>>. Standard Helvetica fonts on
 * US-Letter pages. Only what a text-extraction test needs.
 */
function makePdf(pages) {
  const objects = []
  const add = (body) => {
    objects.push(body)
    return objects.length
  }
  const catalogId = add("")
  const pagesId = add("")
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
  const f2 = add(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
  )
  const pageIds = []
  for (const lines of pages) {
    const content = lines
      .map(
        (l) =>
          `BT /${l.bold ? "F2" : "F1"} ${l.size} Tf ${l.x ?? 72} ${l.y} Td (${pdfStr(l.text)}) Tj ET`
      )
      .join("\n")
    const contentId = add(
      `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`
    )
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R ` +
        `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> >>`
    )
    pageIds.push(pageId)
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`

  let body = "%PDF-1.4\n"
  const offsets = []
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(body, "latin1"))
    body += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(body, "latin1")
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) body += `${String(off).padStart(10, "0")} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, "latin1")
}

const H1 = { size: 20, bold: true }
const H2 = { size: 15, bold: true }
const P = { size: 11 }

// Three pages, two heading levels; page 2's last sentence continues on page 3.
out(
  "headings.pdf",
  makePdf([
    [
      { ...H1, text: "1 Introduction", y: 720 },
      { ...P, text: "Spaced repetition schedules reviews just before forgetting.", y: 690 },
      { ...P, text: "It is one of the best studied learning techniques.", y: 674 },
      { ...P, text: "A second paragraph starts here after a clear gap.", y: 640 },
      { ...P, text: "It ends the first page.", y: 624 },
    ],
    [
      { ...H2, text: "1.1 Background", y: 720 },
      { ...P, text: "Ebbinghaus measured the forgetting curve in 1885.", y: 690 },
      { ...P, text: "His result was that memory decays roughly exponentially and the", y: 640 },
    ],
    [
      { ...P, text: "decay slows down with every successful retrieval.", y: 720 },
      { ...H1, text: "2 Method", y: 670 },
      { ...P, text: "We used the FSRS scheduler for all experiments.", y: 640 },
    ],
  ])
)

// Five pages with a running header and footer that must be dropped.
const furniturePages = []
for (let i = 1; i <= 5; i++) {
  furniturePages.push([
    { ...P, size: 9, text: "Lecture 4 - Memory", y: 760 },
    { ...H1, text: `Part ${i}`, y: 700 },
    { ...P, text: `This is the body text of part ${i}.`, y: 670 },
    { ...P, size: 9, text: `Page ${i}`, y: 30 },
  ])
}
out("furniture.pdf", makePdf(furniturePages))

// ---------------------------------------------------------------- OOXML helpers
const NS_P =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const para = (t) => `<a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p>`
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
const REL_T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

function slideXml(title, bodyParagraphs) {
  const titleSp = title
    ? `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${para(title)}</p:txBody></p:sp>`
    : ""
  const body = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${bodyParagraphs.map(para).join("")}</p:txBody></p:sp>`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS_P}><p:cSld><p:spTree>${titleSp}${body}</p:spTree></p:cSld></p:sld>`
}

function notesXml(text) {
  const sldNum = `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" idx="5"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp>`
  const notes = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${para(text)}</p:txBody></p:sp>`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes ${NS_P}><p:cSld><p:spTree>${sldNum}${notes}</p:spTree></p:cSld></p:notes>`
}

// Three slides whose presentation ORDER differs from the file numbering
// (slide3.xml is second), to prove ordering follows presentation.xml.
const slides = {
  1: {
    title: "Welcome",
    body: ["Course overview", "Grading & exams"],
    notes: "Say hello and explain the exam format.",
  },
  3: { title: "Forgetting curve", body: ["Memory decays exponentially"], notes: null },
  2: {
    title: "Spacing effect",
    body: ["Spread reviews over time", "Beats cramming"],
    notes: "Mention Cepeda 2006.",
  },
}
const order = [1, 3, 2]
const pptxFiles = {
  "[Content_Types].xml": strToU8(
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
  ),
  "ppt/presentation.xml": strToU8(
    `<?xml version="1.0"?><p:presentation ${NS_P}><p:sldIdLst>${order
      .map((n, i) => `<p:sldId id="${256 + i}" r:id="rId${n}"/>`)
      .join("")}</p:sldIdLst></p:presentation>`
  ),
  "ppt/_rels/presentation.xml.rels": strToU8(
    `<?xml version="1.0"?><Relationships xmlns="${REL_NS}">${[1, 2, 3]
      .map(
        (n) =>
          `<Relationship Id="rId${n}" Type="${REL_T}/slide" Target="slides/slide${n}.xml"/>`
      )
      .join("")}</Relationships>`
  ),
}
for (const [n, s] of Object.entries(slides)) {
  pptxFiles[`ppt/slides/slide${n}.xml`] = strToU8(slideXml(s.title, s.body))
  if (s.notes) {
    pptxFiles[`ppt/notesSlides/notesSlide${n}.xml`] = strToU8(notesXml(s.notes))
    pptxFiles[`ppt/slides/_rels/slide${n}.xml.rels`] = strToU8(
      `<?xml version="1.0"?><Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${REL_T}/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/></Relationships>`
    )
  }
}
out("slides.pptx", zipSync(pptxFiles))

// ---------------------------------------------------------------- DOCX
const wp = (text, style) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`
const docBody = [
  wp("Thermodynamics", "Heading1"),
  wp("Intro paragraph before any subsection."),
  wp("First law", "Heading2"),
  wp("Energy is conserved in a closed system."),
  wp("Internal energy", "Heading3"),
  wp("U changes by heat added minus work done."),
  wp("Second law", "Heading2"),
  wp("Entropy of an isolated system never decreases."),
  wp("Statistical mechanics", "Heading1"),
  wp("Boltzmann linked entropy to microstates."),
].join("")
out(
  "headings.docx",
  zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${REL_T}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    "word/_rels/document.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${REL_T}/styles" Target="styles.xml"/></Relationships>`
    ),
    "word/styles.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${[
        1, 2, 3,
      ]
        .map(
          (n) =>
            `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/></w:style>`
        )
        .join("")}</w:styles>`
    ),
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${docBody}</w:body></w:document>`
    ),
  })
)

// ---------------------------------------------------------------- XLSX
out(
  "sheets.xlsx",
  zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL_T}"><sheets><sheet name="Vocabulary" sheetId="1" r:id="rId1"/><sheet name="Dates" sheetId="2" r:id="rId2"/></sheets></workbook>`
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0"?><Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${REL_T}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL_T}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`
    ),
    "xl/sharedStrings.xml": strToU8(
      '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Word</t></si><si><t>Meaning</t></si><si><t>Haus</t></si><si><r><t>house</t></r><r><t> (building)</t></r></si><si><t>Event</t></si></sst>'
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row></sheetData></worksheet>'
    ),
    "xl/worksheets/sheet2.xml": strToU8(
      '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>4</v></c><c r="C1" t="inlineStr"><is><t>Year</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Treaty</t></is></c><c r="C2"><v>1648</v></c></row></sheetData></worksheet>'
    ),
  })
)

// ---------------------------------------------------------------- Markdown
out(
  "notes.md",
  [
    "Preamble line before any heading.",
    "",
    "# Algorithms",
    "",
    "Intro to algorithms.",
    "",
    "## Sorting",
    "",
    "Sorting orders elements.",
    "",
    "```python",
    "# not a heading, it is a comment in a fence",
    "print('hi')",
    "```",
    "",
    "### Quicksort",
    "",
    "Quicksort picks a pivot.",
    "",
    "## Searching",
    "",
    "Binary search halves the range.",
    "",
    "# Data structures",
    "",
    "Arrays and lists.",
    "",
  ].join("\n")
)

console.log("fixtures written to", dir)
