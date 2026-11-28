"use client"

import * as React from "react"
import type { ClosedBlock } from "@/lib/luf"
import { usePlayer } from "../context"
import { ClosedFeedback, useClosed, type ClosedInfo } from "../feedback"
import { InputShell } from "../primitives"

/** The shared props of every closed-block editor (also used for the inputs inside a stepper). */
export interface EditorProps<B, A> {
  block: B
  value: A | undefined
  onChange: (answer: A) => void
  /** Correct or out of attempts: no more edits. */
  locked: boolean
  /** Per part (option, gap, item, ...): was it right? Only after a check. */
  parts?: Record<string, boolean> | undefined
  /** The block is resolved and not fully right: show what the key was. */
  reveal?: boolean
  /** Id of the element that names the group. */
  labelledBy?: string
  /** Enter on an already chosen option submits (the primary button). */
  onSubmit?: () => void
}

/** Prompt, editor and feedback of one closed block. */
export function ClosedShell({
  block,
  as,
  children,
}: {
  block: ClosedBlock
  as?: "fieldset" | "plain"
  children: (p: { info: ClosedInfo; labelledBy: string; onChange: (a: unknown) => void; onSubmit: () => void }) => React.ReactNode
}) {
  const { setAnswer, triggerPrimary } = usePlayer()
  const info = useClosed(block)
  const prompt = "prompt" in block ? block.prompt : undefined
  const onChange = React.useCallback((a: unknown) => setAnswer(block.id, a), [setAnswer, block.id])
  return (
    <InputShell id={block.id} type={block.type} prompt={prompt} state={info.verdict} as={as}>
      {(labelledBy) => (
        <>
          {children({ info, labelledBy, onChange, onSubmit: triggerPrimary })}
          <ClosedFeedback block={block} info={info} />
        </>
      )}
    </InputShell>
  )
}
