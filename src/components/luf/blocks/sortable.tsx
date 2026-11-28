"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, GripVertical } from "lucide-react"
import { IconButton } from "@/components/bento"
import type { BlockOfType } from "@/lib/luf"
import { usePlayer } from "../context"
import { StateMark } from "../primitives"
import { ClosedShell } from "./shell"

interface Item {
  id: string
  text: string
}

/** The items as shown first. They never start in the solved order. */
export function initialOrder(ids: readonly string[], correct: readonly string[]): string[] {
  const list = [...ids]
  if (list.length > 1 && list.every((id, i) => id === correct[i])) list.push(list.shift() as string)
  return list
}

/** The answer if it is a usable permutation, else the initial order. */
function currentOrder(answer: unknown, ids: readonly string[], initial: string[]): string[] {
  if (Array.isArray(answer) && answer.length === ids.length && ids.every((id) => answer.includes(id))) return answer as string[]
  return initial
}

function SortableItem({
  item,
  index,
  total,
  horizontal,
  locked,
  verdict,
  meta,
  onMove,
}: {
  item: Item
  index: number
  total: number
  horizontal: boolean
  locked: boolean
  verdict?: boolean | undefined
  meta?: string | undefined
  onMove: (delta: -1 | 1) => void
}) {
  const t = useTranslations("luf")
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: locked })
  const Prev = horizontal ? ChevronLeft : ChevronUp
  const Next = horizontal ? ChevronRight : ChevronDown
  const first = index === 0
  const last = index === total - 1
  return (
    <li
      ref={setNodeRef}
      className="luf-sortable__item"
      data-dragging={isDragging ? "true" : undefined}
      data-verdict={verdict === undefined ? undefined : verdict ? "correct" : "wrong"}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <span className="luf-sortable__num" aria-hidden="true">
        {index + 1}
      </span>
      <span className="luf-sortable__body">
        <span className="luf-sortable__text">{item.text}</span>
        {meta && <span className="luf-sortable__meta">{meta}</span>}
        {verdict !== undefined && <StateMark verdict={verdict ? "correct" : "wrong"} label={t(verdict ? "sortable.inPlace" : "sortable.misplaced")} />}
      </span>
      {!locked && (
        <span className="luf-sortable__tools">
          <button
            type="button"
            ref={setActivatorNodeRef}
            className="bp-iconbtn luf-sortable__grip"
            {...attributes}
            {...listeners}
            aria-label={t("sortable.drag", { item: item.text })}
          >
            <GripVertical aria-hidden="true" width={20} height={20} strokeWidth={2} />
          </button>
          <IconButton label={t(horizontal ? "sortable.moveEarlier" : "sortable.moveUp", { item: item.text })} aria-disabled={first || undefined} onClick={() => !first && onMove(-1)}>
            <Prev aria-hidden="true" width={20} height={20} strokeWidth={2} />
          </IconButton>
          <IconButton label={t(horizontal ? "sortable.moveLater" : "sortable.moveDown", { item: item.text })} aria-disabled={last || undefined} onClick={() => !last && onMove(1)}>
            <Next aria-hidden="true" width={20} height={20} strokeWidth={2} />
          </IconButton>
        </span>
      )}
    </li>
  )
}

/**
 * Sortable list with drag handles and, as the non-drag alternative, move buttons. Every move is
 * announced in a live region. The dnd-kit keyboard sensor (Space, arrows) works on the handle.
 */
export function SortableList({
  items,
  order,
  onReorder,
  horizontal = false,
  locked,
  parts,
  metaFor,
  labelledBy,
}: {
  items: readonly Item[]
  order: string[]
  onReorder: (order: string[]) => void
  horizontal?: boolean
  locked: boolean
  parts?: Record<string, boolean> | undefined
  metaFor?: (id: string) => string | undefined
  labelledBy?: string | undefined
}) {
  const t = useTranslations("luf")
  const { announce } = usePlayer()
  const dndId = React.useId()
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const text = (id: string) => items.find((i) => i.id === id)?.text ?? id

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return
    const next = arrayMove(order, from, to)
    onReorder(next)
    announce(t("sortable.moved", { item: text(order[from] as string), position: to + 1, total: order.length }))
  }
  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = order.indexOf(String(active.id))
    const to = order.indexOf(String(over.id))
    move(from, to)
  }

  return (
    <DndContext
      id={dndId}
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{
        screenReaderInstructions: { draggable: t("sortable.instructions") },
        announcements: {
          onDragStart: ({ active }) => t("sortable.pickedUp", { item: text(String(active.id)), position: order.indexOf(String(active.id)) + 1, total: order.length }),
          onDragOver: ({ active, over }) =>
            over ? t("sortable.over", { item: text(String(active.id)), position: order.indexOf(String(over.id)) + 1, total: order.length }) : undefined,
          onDragEnd: ({ active, over }) =>
            over ? t("sortable.dropped", { item: text(String(active.id)), position: order.indexOf(String(over.id)) + 1, total: order.length }) : t("sortable.cancelled", { item: text(String(active.id)) }),
          onDragCancel: ({ active }) => t("sortable.cancelled", { item: text(String(active.id)) }),
        },
      }}
    >
      <SortableContext items={order} strategy={horizontal ? horizontalListSortingStrategy : verticalListSortingStrategy}>
        <ol className="luf-sortable" data-horizontal={horizontal ? "true" : undefined} aria-labelledby={labelledBy}>
          {order.map((id, i) => (
            <SortableItem
              key={id}
              item={{ id, text: text(id) }}
              index={i}
              total={order.length}
              horizontal={horizontal}
              locked={locked}
              verdict={parts ? parts[id] === true : undefined}
              meta={parts ? metaFor?.(id) : undefined}
              onMove={(d) => move(i, i + d)}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  )
}

function SequenceBlock({
  block,
  items,
  correctOrder,
  horizontal,
  metaFor,
}: {
  block: BlockOfType<"order"> | BlockOfType<"timeline">
  items: readonly Item[]
  correctOrder: readonly string[]
  horizontal: boolean
  metaFor?: (id: string) => string | undefined
}) {
  const ids = React.useMemo(() => items.map((i) => i.id), [items])
  const initial = React.useMemo(() => initialOrder(ids, correctOrder), [ids, correctOrder])
  return (
    <ClosedShell block={block} as="plain">
      {({ info, labelledBy, onChange }) => (
        <SequenceEditor
          answer={info.answer}
          initial={initial}
          ids={ids}
          onChange={onChange}
          items={items}
          horizontal={horizontal}
          locked={info.resolved}
          parts={info.parts}
          labelledBy={labelledBy}
          metaFor={metaFor}
        />
      )}
    </ClosedShell>
  )
}

function SequenceEditor({
  answer,
  initial,
  ids,
  onChange,
  items,
  ...rest
}: {
  answer: unknown
  initial: string[]
  ids: string[]
  onChange: (a: unknown) => void
  items: readonly Item[]
  horizontal: boolean
  locked: boolean
  parts?: Record<string, boolean> | undefined
  labelledBy: string
  metaFor?: ((id: string) => string | undefined) | undefined
}) {
  // The list as shown is a draft answer, so that "Check" works without touching it.
  const unanswered = answer === undefined
  React.useEffect(() => {
    if (unanswered) onChange(initial)
  }, [unanswered, onChange, initial])
  const order = currentOrder(answer, ids, initial)
  return <SortableList items={items} order={order} onReorder={(o) => onChange(o)} {...rest} />
}

export function OrderBlock({ block }: { block: BlockOfType<"order"> }) {
  return <SequenceBlock block={block} items={block.items} correctOrder={block.correct_order} horizontal={false} />
}

export function TimelineBlock({ block }: { block: BlockOfType<"timeline"> }) {
  const dates = block.dates
  return <SequenceBlock block={block} items={block.events} correctOrder={block.correct_order} horizontal metaFor={(id) => dates?.[id]} />
}
