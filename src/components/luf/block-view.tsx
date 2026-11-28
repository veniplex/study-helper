"use client"

import * as React from "react"
import type { LufBlock } from "@/lib/luf"
import { useErrorOnce } from "./context"
import { CalloutBlock, CodeBlock, FigureBlock, FormulaBlock, RevealBlock, TableBlock, TextBlock } from "./blocks/display"
import { CategorizeBlock } from "./blocks/categorize"
import { ChoiceBlock, TrueFalseBlock } from "./blocks/choice"
import { MeterBlock, SliderBlock, StateTextBlock, ValueBlock } from "./blocks/dynamic"
import { ClozeBlock, LabelBlock, NumericBlock, TableFillBlock } from "./blocks/entry"
import { HighlightBlock } from "./blocks/highlight"
import { MatchBlock } from "./blocks/match"
import { OpenBlockView } from "./blocks/open"
import { PlotBlock } from "./blocks/plot"
import { OrderBlock, TimelineBlock } from "./blocks/sortable"
import { StepperBlock } from "./blocks/stepper"

/** A block that throws while rendering must not take the unit down: it renders nothing and is reported. */
class BlockBoundary extends React.Component<{ blockId: string; onError: (message: string) => void; children: React.ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch(error: Error) {
    this.props.onError(error.message)
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}

function UnknownBlock({ block }: { block: { id?: unknown; type?: unknown } }) {
  const once = useErrorOnce()
  const id = typeof block.id === "string" ? block.id : undefined
  const type = String(block.type)
  React.useEffect(() => {
    once(`unknown:${id ?? type}`, { code: "unknown_block_type", ...(id ? { blockId: id } : {}), message: `Unknown block type "${type}"` })
  }, [once, id, type])
  return null
}

function renderBlock(block: LufBlock): React.ReactNode {
  switch (block.type) {
    case "text": return <TextBlock block={block} />
    case "callout": return <CalloutBlock block={block} />
    case "figure": return <FigureBlock block={block} />
    case "formula": return <FormulaBlock block={block} />
    case "code": return <CodeBlock block={block} />
    case "table": return <TableBlock block={block} />
    case "reveal": return <RevealBlock block={block} />
    case "choice": return <ChoiceBlock block={block} />
    case "true_false": return <TrueFalseBlock block={block} />
    case "cloze": return <ClozeBlock block={block} />
    case "numeric": return <NumericBlock block={block} />
    case "order": return <OrderBlock block={block} />
    case "match": return <MatchBlock block={block} />
    case "categorize": return <CategorizeBlock block={block} />
    case "label": return <LabelBlock block={block} />
    case "table_fill": return <TableFillBlock block={block} />
    case "highlight": return <HighlightBlock block={block} />
    case "timeline": return <TimelineBlock block={block} />
    case "stepper": return <StepperBlock block={block} />
    case "short_answer":
    case "long_answer":
    case "code_answer":
    case "self_explain": return <OpenBlockView block={block} />
    case "slider": return <SliderBlock block={block} />
    case "meter": return <MeterBlock block={block} />
    case "value": return <ValueBlock block={block} />
    case "plot": return <PlotBlock block={block} />
    case "state_text": return <StateTextBlock block={block} />
    default: return <UnknownBlock block={block as { id?: unknown; type?: unknown }} />
  }
}

/** Renders one block by its type. The only place that knows the block catalogue; nothing here is unit specific. */
export function BlockView({ block }: { block: LufBlock; nested?: boolean }) {
  const once = useErrorOnce()
  const onError = React.useCallback(
    (message: string) => once(`render:${block.id}`, { code: "render_error", blockId: block.id, message }),
    [once, block.id],
  )
  return (
    <BlockBoundary blockId={block.id} onError={onError}>
      {renderBlock(block)}
    </BlockBoundary>
  )
}
