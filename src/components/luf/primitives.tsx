"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Check, FileText, Minus, X } from "lucide-react"
import { SourcePill } from "@/components/bento"
import { cn } from "@/lib/utils"
import type { BlockType, LufBlock, LufSource } from "@/lib/luf"
import { usePlayer } from "./context"
import { LufMarkdown } from "./markdown"

/** Only paths of the app itself are links; anything else from the caller is dropped. */
export function safeHref(href: string | undefined): string | undefined {
  return href && href.startsWith("/") && !href.startsWith("//") ? href : undefined
}

export function SourceChip({ source }: { source: Pick<LufSource, "chunk_id" | "locator"> & { material_id?: string } }) {
  const { resolveSource } = usePlayer()
  const t = useTranslations("luf")
  const label = source.locator ?? t("source.fallback")
  const href = safeHref(resolveSource(source))
  if (href) return <SourcePill href={href}>{label}</SourcePill>
  return (
    <span className="bp-source" data-unlinked="true">
      <FileText aria-hidden="true" width={14} height={14} strokeWidth={2} />
      {label}
    </span>
  )
}

export function SourceRow({ sources, onTile, className }: { sources?: readonly LufSource[]; onTile?: boolean; className?: string }) {
  const t = useTranslations("luf")
  if (!sources || sources.length === 0) return null
  return (
    <ul className={cn("luf-sources", className)} aria-label={t("source.label")}>
      {sources.map((s, i) => (
        <li key={`${s.chunk_id}-${i}`} data-on-tile={onTile ? "true" : undefined}>
          <SourceChip source={s} />
        </li>
      ))}
    </ul>
  )
}

export type Verdict = "correct" | "partly" | "wrong"

/** A state is always a word and a shape: check, dash or cross, never colour alone. */
export function StateMark({ verdict, label, hideWord }: { verdict: Verdict; label?: string; hideWord?: boolean }) {
  const t = useTranslations("luf")
  const word = label ?? t(`state.${verdict}`)
  const Icon = verdict === "correct" ? Check : verdict === "partly" ? Minus : X
  return (
    <span className="luf-state" data-verdict={verdict}>
      <Icon aria-hidden="true" width={14} height={14} strokeWidth={3} />
      <span className={hideWord ? "sr-only" : undefined}>{word}</span>
    </span>
  )
}

export function BlockSources({ block }: { block: Pick<LufBlock, "sources"> }) {
  return <SourceRow sources={block.sources} onTile />
}

/** Name of a block type for screen readers when it has no prompt. */
export function useBlockTypeLabel(type: BlockType): string {
  const t = useTranslations("luf")
  return t(`blockType.${type}`)
}

/**
 * Fieldset with the prompt as its legend: the shell of every input block. The prompt is untrusted
 * Markdown and is rendered through the restricted renderer. `as="plain"` renders a div without a
 * group role for blocks whose editor brings its own (radiogroup); children may be a function that
 * receives the id of the prompt element, to name that group.
 */
export function InputShell({
  id,
  type,
  prompt,
  children,
  state,
  as = "fieldset",
}: {
  id: string
  type: BlockType
  prompt?: string | undefined
  children: React.ReactNode | ((labelledBy: string) => React.ReactNode)
  state?: Verdict | undefined
  as?: "fieldset" | "plain"
}) {
  const typeLabel = useBlockTypeLabel(type)
  const legendId = React.useId()
  const legend = prompt ? (
    <LufMarkdown inline className="luf-prompt">
      {prompt}
    </LufMarkdown>
  ) : (
    <span className="sr-only">{typeLabel}</span>
  )
  const body = typeof children === "function" ? children(legendId) : children
  if (as === "plain") {
    return (
      <div className="luf-block" data-block={id} data-type={type} data-state={state}>
        <div id={legendId} className="luf-legend">
          {legend}
        </div>
        {body}
      </div>
    )
  }
  return (
    <fieldset className="luf-block" data-block={id} data-type={type} data-state={state}>
      <legend id={legendId} className="luf-legend">
        {legend}
      </legend>
      {body}
    </fieldset>
  )
}
