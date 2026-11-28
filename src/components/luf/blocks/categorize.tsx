"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { DndContext, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core"
import { Button, Chip, Tile, TileTitle } from "@/components/bento"
import type { BlockOfType } from "@/lib/luf"
import { usePlayer } from "../context"
import { StateMark } from "../primitives"
import { ClosedShell, type EditorProps } from "./shell"

type CategorizeLike = Pick<BlockOfType<"categorize">, "buckets" | "items">

function DraggableChip({
  id,
  pressed,
  disabled,
  onClick,
  children,
  chipRef,
}: {
  id: string
  pressed: boolean
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
  chipRef: (el: HTMLButtonElement | null) => void
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id, disabled })
  return (
    <Chip
      ref={(el: HTMLButtonElement | null) => {
        setNodeRef(el)
        chipRef(el)
      }}
      {...listeners}
      pressed={pressed}
      aria-disabled={disabled || undefined}
      data-dragging={isDragging ? "true" : undefined}
      onClick={onClick}
    >
      {children}
    </Chip>
  )
}

function Bucket({ id, children }: { id: string; children: (p: { isOver: boolean }) => React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return <div ref={setNodeRef}>{children({ isOver })}</div>
}

/**
 * Buckets are Tiles, items are Chips. Drag an item onto a bucket, or select an item and press the
 * "Place here" button of a bucket (select then place). Placed items can be selected again to move them.
 */
export function CategorizeEditor({ block, value = {}, onChange, locked, parts }: EditorProps<CategorizeLike, Record<string, string>>) {
  const t = useTranslations("luf")
  const { announce } = usePlayer()
  const dndId = React.useId()
  const [selected, setSelected] = React.useState<string | null>(null)
  const chips = React.useRef(new Map<string, HTMLButtonElement | null>())
  const pendingFocus = React.useRef<string | null>(null)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
  )
  const itemText = (id: string) => block.items.find((i) => i.id === id)?.text ?? id
  const bucketText = (id: string) => block.buckets.find((b) => b.id === id)?.text ?? id

  React.useEffect(() => {
    if (pendingFocus.current) {
      chips.current.get(pendingFocus.current)?.focus()
      pendingFocus.current = null
    }
  })

  const place = (itemId: string, bucketId: string) => {
    if (locked) return
    onChange({ ...value, [itemId]: bucketId })
    announce(t("categorize.placed", { item: itemText(itemId), bucket: bucketText(bucketId) }))
    setSelected(null)
    pendingFocus.current = itemId
  }
  const unplace = (itemId: string) => {
    if (locked) return
    const next = { ...value }
    delete next[itemId]
    onChange(next)
    announce(t("categorize.removed", { item: itemText(itemId) }))
    setSelected(null)
    pendingFocus.current = itemId
  }
  const onDragEnd = (e: DragEndEvent) => {
    if (e.over) place(String(e.active.id), String(e.over.id))
  }
  const toggle = (itemId: string) => {
    if (locked) return
    setSelected(selected === itemId ? null : itemId)
  }

  const chip = (itemId: string) => {
    const ok = parts?.[itemId]
    return (
      <span key={itemId} className="luf-cat__item" data-verdict={parts ? (ok ? "correct" : "wrong") : undefined}>
        <DraggableChip
          id={itemId}
          pressed={selected === itemId}
          disabled={locked}
          onClick={() => toggle(itemId)}
          chipRef={(el) => {
            chips.current.set(itemId, el)
          }}
        >
          {itemText(itemId)}
        </DraggableChip>
        {parts && <StateMark verdict={ok ? "correct" : "wrong"} hideWord={false} />}
      </span>
    )
  }

  const pool = block.items.filter((i) => !(i.id in value))
  return (
    <DndContext
      id={dndId}
      sensors={sensors}
      onDragEnd={onDragEnd}
      accessibility={{ screenReaderInstructions: { draggable: "" }, announcements: { onDragStart: () => undefined, onDragOver: () => undefined, onDragEnd: () => undefined, onDragCancel: () => undefined } }}
    >
      <div className="luf-cat">
        <div className="luf-cat__pool" role="group" aria-label={t("categorize.pool")}>
          {pool.length === 0 ? <span className="luf-cat__empty">{t("categorize.poolEmpty")}</span> : pool.map((i) => chip(i.id))}
        </div>
        <div className="luf-cat__buckets">
          {block.buckets.map((b) => {
            const inside = block.items.filter((i) => value[i.id] === b.id)
            return (
              <Bucket key={b.id} id={b.id}>
                {({ isOver }) => (
                  <Tile as="div" role="group" aria-label={b.text} className="luf-cat__bucket" data-over={isOver ? "true" : undefined}>
                    <TileTitle as="h3">{b.text}</TileTitle>
                    <div className="luf-cat__contents">{inside.map((i) => chip(i.id))}</div>
                    {!locked && (
                      <span className="luf-cat__actions">
                        {selected !== null && value[selected] !== b.id && (
                          <Button type="button" variant="secondary" size="sm" onClick={() => place(selected, b.id)}>
                            {t("categorize.placeHere")}
                            <span className="sr-only">
                              {" "}
                              {t("categorize.placeHereFor", { item: itemText(selected), bucket: b.text })}
                            </span>
                          </Button>
                        )}
                      </span>
                    )}
                  </Tile>
                )}
              </Bucket>
            )
          })}
        </div>
        {selected !== null && value[selected] !== undefined && !locked && (
          <Button type="button" variant="ghost" size="sm" onClick={() => unplace(selected)}>
            {t("categorize.takeBack", { item: itemText(selected) })}
          </Button>
        )}
        {selected !== null && (
          <p className="luf-cat__hint" aria-live="polite">
            {t("categorize.selected", { item: itemText(selected) })}
          </p>
        )}
      </div>
    </DndContext>
  )
}

export function CategorizeBlock({ block }: { block: BlockOfType<"categorize"> }) {
  return (
    <ClosedShell block={block}>
      {({ info, onChange }) => (
        <CategorizeEditor
          block={block}
          value={info.answer as Record<string, string> | undefined}
          onChange={onChange}
          locked={info.resolved}
          parts={info.parts}
          reveal={info.reveal}
        />
      )}
    </ClosedShell>
  )
}
