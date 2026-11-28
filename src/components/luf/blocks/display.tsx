"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { ImageOff } from "lucide-react"
import { Banner, Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type BannerTone } from "@/components/bento"
import type { BlockOfType } from "@/lib/luf"
import { useErrorOnce, usePlayer } from "../context"
import { LufMarkdown } from "../markdown"
import { BlockSources } from "../primitives"
import { BlockView } from "../block-view"

export function TextBlock({ block }: { block: BlockOfType<"text"> }) {
  return (
    <div className="luf-display" data-block={block.id} data-type="text">
      <LufMarkdown className="luf-text">{block.md}</LufMarkdown>
      <BlockSources block={block} />
    </div>
  )
}

export function CalloutBlock({ block }: { block: BlockOfType<"callout"> }) {
  const t = useTranslations("luf")
  return (
    <div className="luf-display" data-block={block.id} data-type="callout">
      {/* Banner announces itself as an alert/status; a callout is static content, so it is a note. */}
      <Banner tone={block.tone as BannerTone} title={t(`callout.${block.tone}`)} role="note">
        <LufMarkdown inline>{block.md}</LufMarkdown>
      </Banner>
      <BlockSources block={block} />
    </div>
  )
}

/** The figure crop from the caller, or a placeholder that still shows the alternative text. */
export function FigureMedia({ figureId, alt, blockId, children }: { figureId: string; alt: string; blockId: string; children?: React.ReactNode }) {
  const { renderFigure } = usePlayer()
  const t = useTranslations("luf")
  const once = useErrorOnce()
  const node = renderFigure?.(figureId, alt)
  const missing = node === null || node === undefined || node === false
  React.useEffect(() => {
    if (missing) once(`figure:${blockId}`, { code: "missing_figure", blockId, message: `Figure "${figureId}" is not available` })
  }, [missing, once, blockId, figureId])
  return (
    <div className="luf-figure__media" data-missing={missing ? "true" : undefined}>
      {missing ? (
        <div className="luf-figure__placeholder" role="img" aria-label={alt}>
          <ImageOff aria-hidden="true" width={28} height={28} strokeWidth={2} />
          <span>{t("figure.unavailable")}</span>
          <span className="luf-figure__alt">{alt}</span>
        </div>
      ) : (
        node
      )}
      {children}
    </div>
  )
}

export function FigureBlock({ block }: { block: BlockOfType<"figure"> }) {
  return (
    <figure className="luf-display luf-figure" data-block={block.id} data-type="figure">
      <FigureMedia figureId={block.figure_id} alt={block.alt} blockId={block.id} />
      {block.caption && <figcaption>{block.caption}</figcaption>}
      <BlockSources block={block} />
    </figure>
  )
}

export function FormulaBlock({ block }: { block: BlockOfType<"formula"> }) {
  const t = useTranslations("luf")
  // The formula is rendered through the Markdown pipeline (React elements, no raw HTML).
  return (
    <div className="luf-display luf-formula" data-block={block.id} data-type="formula" role="group" aria-label={t("blockType.formula")}>
      <LufMarkdown>{`$$\n${block.latex}\n$$`}</LufMarkdown>
      <BlockSources block={block} />
    </div>
  )
}

export function CodeLines({ code, highlight = [] }: { code: string; highlight?: readonly number[] }) {
  const t = useTranslations("luf")
  const hl = new Set(highlight)
  return (
    <pre className="luf-code__pre">
      <code>
        {code.split("\n").map((line, i) => (
          <span key={i} className="luf-code__line" data-highlight={hl.has(i + 1) ? "true" : undefined}>
            {hl.has(i + 1) && <span className="sr-only">{t("code.highlighted")}: </span>}
            {line}
          </span>
        ))}
      </code>
    </pre>
  )
}

export function CodeBlock({ block }: { block: BlockOfType<"code"> }) {
  const t = useTranslations("luf")
  return (
    <div className="luf-display" data-block={block.id} data-type="code">
      <div className="luf-code" role="region" aria-label={t("code.label", { language: block.language })} tabIndex={0}>
        <CodeLines code={block.code} highlight={block.highlight_lines ?? []} />
      </div>
      <BlockSources block={block} />
    </div>
  )
}

export function TableBlock({ block }: { block: BlockOfType<"table"> }) {
  const t = useTranslations("luf")
  return (
    <div className="luf-display" data-block={block.id} data-type="table">
      <Table label={t("table.label")}>
        <TableHeader>
          <TableRow>
            {block.columns.map((c, i) => (
              <TableHead key={i}>{c}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {block.rows.map((row, r) => (
            <TableRow key={r}>
              {row.map((cell, c) => (
                <TableCell key={c}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <BlockSources block={block} />
    </div>
  )
}

export function RevealBlock({ block }: { block: BlockOfType<"reveal"> }) {
  const { state, toggleReveal } = usePlayer()
  const open = !!state.revealed[block.id]
  const panelId = React.useId()
  return (
    <div className="luf-display luf-reveal" data-block={block.id} data-type="reveal">
      <Button type="button" variant="secondary" size="sm" aria-expanded={open} aria-controls={panelId} onClick={() => toggleReveal(block.id)}>
        {block.label}
      </Button>
      <div id={panelId} className="luf-reveal__panel" hidden={!open}>
        {open && block.blocks.map((b) => <BlockView key={b.id} block={b} nested />)}
      </div>
      {open && <BlockSources block={block} />}
    </div>
  )
}
