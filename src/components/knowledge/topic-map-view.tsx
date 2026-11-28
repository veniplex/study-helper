"use client"

import * as React from "react"
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import {
  ArrowDown,
  ArrowUp,
  EyeOff,
  GitMerge,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Trash2,
  Undo2,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Badge, IconButton, TextField, TopicStatus } from "@/components/bento"
import { FormDialog } from "@/components/form-dialog"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Link, useRouter } from "@/i18n/navigation"
import { reorderCourseTopics, updateTopic } from "@/app/[locale]/(app)/knowledge-actions"
import type { TopicEditResult, TopicPatch } from "@/lib/knowledge/topic-edits"
import { cn } from "@/lib/utils"
import {
  dropOnSibling,
  groupByParent,
  moveSibling,
  siblingIds,
  type TopicGroup,
} from "./topic-tree"

export type TopicStateName = "new" | "weak" | "shaky" | "solid"

export type TopicRowData = {
  id: string
  parentId: string | null
  title: string
  summary: string | null
  thin: boolean
  relevant: boolean
  edited: boolean
  state: TopicStateName
  elementCount: number
  minutes: number | null
  /** Titles of the prerequisite topics ("after: ..."). */
  after: string[]
}

type Props = {
  moduleId: string
  /** `/studies/{programId}/{moduleId}`. */
  basePath: string
  topics: TopicRowData[]
}

type Dialog =
  | { kind: "edit"; id: string }
  | { kind: "merge"; id: string }
  | { kind: "delete"; id: string }
  | null

/**
 * The topic map as a list grouped by parent topic, with every learner control: rename and
 * summary, "not relevant", merge, delete, and reorder by drag or by the move buttons (the
 * keyboard route). Changes show at once and roll back when the server refuses; reversible
 * ones offer Undo in a toast.
 */
export function TopicMapView({ moduleId, basePath, topics: serverTopics }: Props) {
  const t = useTranslations("topics")
  const router = useRouter()
  const [topics, setTopics] = React.useState(serverTopics)
  const [seen, setSeen] = React.useState(serverTopics)
  if (serverTopics !== seen) {
    setSeen(serverTopics)
    setTopics(serverTopics)
  }
  const [dialog, setDialog] = React.useState<Dialog>(null)
  const topicsRef = React.useRef(topics)
  React.useEffect(() => {
    topicsRef.current = topics
  }, [topics])

  const groups = React.useMemo(() => groupByParent(topics), [topics])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  function errorText(res: Extract<TopicEditResult, { ok: false }>): string {
    return t.has(`errors.${res.error}`) ? t(`errors.${res.error}`) : t("errors.generic")
  }

  /** Optimistic change: show it, call the server, roll back and say so when refused. */
  async function change(
    mutate: (rows: TopicRowData[]) => TopicRowData[],
    call: () => Promise<TopicEditResult>,
    after?: { message: string; undo?: () => Promise<TopicEditResult>; undoneMessage?: string }
  ) {
    const snapshot = topicsRef.current
    setTopics(mutate(snapshot))
    let res: TopicEditResult
    try {
      res = await call()
    } catch {
      res = { ok: false, error: "conflict" }
    }
    if (!res.ok) {
      setTopics(snapshot)
      toast.error(errorText(res))
      return
    }
    router.refresh()
    if (!after) return
    const { undo, undoneMessage } = after
    toast(after.message, {
      duration: 8000,
      action: undo
        ? {
            label: t("undo"),
            onClick: async () => {
              setTopics(snapshot)
              const back = await undo()
              if (!back.ok) toast.error(errorText(back))
              else if (undoneMessage) toast(undoneMessage)
              router.refresh()
            },
          }
        : undefined,
    })
  }

  function patch(
    id: string,
    p: TopicPatch,
    mutate: (row: TopicRowData) => TopicRowData,
    after?: Parameters<typeof change>[2]
  ) {
    return change(
      (rows) => rows.map((r) => (r.id === id ? mutate(r) : r)),
      () => updateTopic(id, p),
      after
    )
  }

  function applyOrder(order: string[]) {
    const previous = topicsRef.current.map((r) => r.id)
    const byId = new Map(topicsRef.current.map((r) => [r.id, r]))
    return change(
      () => order.map((id) => byId.get(id)!).filter(Boolean),
      () => reorderCourseTopics(moduleId, order),
      { message: t("moved"), undo: () => reorderCourseTopics(moduleId, previous) }
    )
  }

  function move(id: string, delta: -1 | 1) {
    const order = moveSibling(topicsRef.current, id, delta)
    if (order) void applyOrder(order)
  }

  function toggleRelevant(row: TopicRowData) {
    const next = !row.relevant
    return patch(row.id, { relevant: next }, (r) => ({ ...r, relevant: next }), {
      message: next
        ? t("markedRelevant", { name: row.title })
        : t("markedNotRelevant", { name: row.title }),
      undo: () => updateTopic(row.id, { relevant: row.relevant }),
    })
  }

  const collision: CollisionDetection = (args) => {
    const siblings = new Set(siblingIds(topicsRef.current, String(args.active.id)))
    return closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter((c) => siblings.has(String(c.id))),
    })
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over) return
    const order = dropOnSibling(topicsRef.current, String(active.id), String(over.id))
    if (order) void applyOrder(order)
  }

  const target = dialog ? topics.find((r) => r.id === dialog.id) : undefined

  const menuProps = (row: TopicRowData) => ({
    row,
    onEdit: () => setDialog({ kind: "edit", id: row.id }),
    onMerge: () => setDialog({ kind: "merge", id: row.id }),
    onDelete: () => setDialog({ kind: "delete", id: row.id }),
    onToggleRelevant: () => void toggleRelevant(row),
    onMove: (delta: -1 | 1) => move(row.id, delta),
    canUp: moveSibling(topics, row.id, -1) != null,
    canDown: moveSibling(topics, row.id, 1) != null,
  })

  return (
    <>
      <DndContext
        id={`topics-${moduleId}`}
        sensors={sensors}
        collisionDetection={collision}
        onDragEnd={onDragEnd}
      >
        <SortableContext
          items={groups.map((g) => g.root.id)}
          strategy={verticalListSortingStrategy}
        >
          <ul className="bp-list m-0 list-none" aria-label={t("listLabel")}>
            {groups.map((group) => (
              <SortableGroup
                key={group.root.id}
                group={group}
                basePath={basePath}
                menuProps={menuProps}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>

      {target && dialog?.kind === "edit" && (
        <FormDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t("edit.title")}
          submitLabel={t("edit.save")}
          onSubmit={async (form) => {
            const title = String(form.get("title") ?? "").trim()
            const summary = String(form.get("summary") ?? "").trim()
            const p: TopicPatch = {}
            if (title !== target.title) p.title = title
            if (summary !== (target.summary ?? "")) p.summary = summary || null
            if (Object.keys(p).length === 0) return
            const prev = { title: target.title, summary: target.summary }
            await patch(
              target.id,
              p,
              (r) => ({ ...r, title: title || r.title, summary: summary || null, edited: true }),
              {
                message: t("saved"),
                undo: () => updateTopic(target.id, { title: prev.title, summary: prev.summary }),
              }
            )
          }}
        >
          <TextField
            label={t("edit.titleLabel")}
            name="title"
            defaultValue={target.title}
            required
            maxLength={300}
          />
          <TextField
            label={t("edit.summaryLabel")}
            hint={t("edit.summaryHint")}
            name="summary"
            multiline
            rows={4}
            defaultValue={target.summary ?? ""}
            maxLength={2000}
          />
        </FormDialog>
      )}

      {target && dialog?.kind === "merge" && (
        <FormDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t("merge.title", { name: target.title })}
          submitLabel={t("merge.confirm")}
          onSubmit={async (form) => {
            const into = String(form.get("into") ?? "")
            if (!into) return
            await change(
              (rows) => rows.filter((r) => r.id !== target.id),
              () => updateTopic(target.id, { mergeInto: into }),
              { message: t("merged", { name: target.title }) }
            )
          }}
        >
          <p className="bp-text-md m-0">{t("merge.text")}</p>
          <div className="bp-field">
            <label className="bp-field__label" htmlFor="merge-into">
              {t("merge.into")}
            </label>
            <select id="merge-into" name="into" className="bp-input" required defaultValue="">
              <option value="" disabled>
                {t("merge.choose")}
              </option>
              {topics
                .filter((r) => r.id !== target.id)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
            </select>
          </div>
        </FormDialog>
      )}

      <ConfirmDeleteDialog
        open={dialog?.kind === "delete" && target != null}
        onOpenChange={(open) => !open && setDialog(null)}
        label={target?.title ?? ""}
        consequence={t("delete.consequence")}
        onConfirm={async () => {
          if (!target) return
          const id = target.id
          await change(
            (rows) => rows.filter((r) => r.id !== id),
            () => updateTopic(id, { deleted: true }),
            {
              message: t("deleted", { name: target.title }),
              undo: () => updateTopic(id, { deleted: false }),
              undoneMessage: t("restored"),
            }
          )
        }}
      />
    </>
  )
}

type MenuProps = {
  row: TopicRowData
  onEdit: () => void
  onMerge: () => void
  onDelete: () => void
  onToggleRelevant: () => void
  onMove: (delta: -1 | 1) => void
  canUp: boolean
  canDown: boolean
}

type MenuPropsFor = (row: TopicRowData) => MenuProps

type GripProps = Pick<
  ReturnType<typeof useSortable>,
  "setActivatorNodeRef" | "attributes" | "listeners"
>

function SortableGroup({
  group,
  basePath,
  menuProps,
}: {
  group: TopicGroup<TopicRowData>
  basePath: string
  menuProps: MenuPropsFor
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: group.root.id,
  })
  const style = { transform: CSS.Translate.toString(transform), transition }
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn("list-none", isDragging && "relative z-10 opacity-80")}
    >
      <TopicRow
        basePath={basePath}
        grip={{ setActivatorNodeRef, attributes, listeners }}
        {...menuProps(group.root)}
      />
      {group.children.length > 0 && (
        <SortableContext
          items={group.children.map((c) => c.id)}
          strategy={verticalListSortingStrategy}
        >
          <ul className="m-0 list-none p-0 pl-6 md:pl-10">
            {group.children.map((child) => (
              <SortableChild key={child.id} row={child} basePath={basePath} menuProps={menuProps} />
            ))}
          </ul>
        </SortableContext>
      )}
    </li>
  )
}

function SortableChild({
  row,
  basePath,
  menuProps,
}: {
  row: TopicRowData
  basePath: string
  menuProps: MenuPropsFor
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: row.id,
  })
  const style = { transform: CSS.Translate.toString(transform), transition }
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn("list-none", isDragging && "relative z-10 opacity-80")}
    >
      <TopicRow
        basePath={basePath}
        grip={{ setActivatorNodeRef, attributes, listeners }}
        {...menuProps(row)}
      />
    </li>
  )
}

function TopicRow({
  row,
  basePath,
  grip: { setActivatorNodeRef, attributes, listeners },
  onEdit,
  onMerge,
  onDelete,
  onToggleRelevant,
  onMove,
  canUp,
  canDown,
}: MenuProps & { basePath: string; grip: GripProps }) {
  const t = useTranslations("topics")
  const tCommon = useTranslations("common")

  const meta = [
    t(`state.${row.state}`),
    t("elementCount", { count: row.elementCount }),
    row.minutes != null ? t("minutes", { count: row.minutes }) : null,
    row.after.length > 0 ? t("after", { names: row.after.join(", ") }) : null,
  ].filter(Boolean)

  return (
    <div className="bp-row">
      <button
        type="button"
        ref={setActivatorNodeRef}
        className="bp-iconbtn shrink-0 cursor-grab touch-none bg-transparent!"
        aria-label={t("dragHandle", { name: row.title })}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-5" aria-hidden="true" />
      </button>
      <TopicStatus
        as={Link}
        href={`${basePath}/topics/${row.id}`}
        state={row.state}
        stateWord={t(`state.${row.state}`)}
        className="min-w-0 flex-1 bg-transparent px-0 py-2"
      >
        <span className="flex min-w-0 flex-col gap-1">
          <span className="bp-row__title">{row.title}</span>
          <span className="bp-row__sub" aria-hidden="true">
            {meta.join(" · ")}
          </span>
          {(row.thin || row.edited || !row.relevant) && (
            <span className="flex flex-wrap gap-1">
              {row.thin && <Badge variant="lemon">{t("badge.thin")}</Badge>}
              {!row.relevant && <Badge variant="outline">{t("badge.notRelevant")}</Badge>}
              {row.edited && <Badge variant="soft">{t("badge.edited")}</Badge>}
            </span>
          )}
        </span>
      </TopicStatus>
      <span className="hidden shrink-0 md:flex">
        <IconButton
          label={t("moveUp", { name: row.title })}
          onClick={() => onMove(-1)}
          disabled={!canUp}
          className="bg-transparent!"
        >
          <ArrowUp className="size-5" aria-hidden="true" />
        </IconButton>
        <IconButton
          label={t("moveDown", { name: row.title })}
          onClick={() => onMove(1)}
          disabled={!canDown}
          className="bg-transparent!"
        >
          <ArrowDown className="size-5" aria-hidden="true" />
        </IconButton>
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              className="bp-iconbtn shrink-0 bg-transparent!"
              aria-label={t("actionsFor", { name: row.title })}
            />
          }
        >
          <MoreHorizontal className="size-5" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem onClick={onEdit}>
            <Pencil aria-hidden="true" />
            {t("menu.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onToggleRelevant}>
            {row.relevant ? <EyeOff aria-hidden="true" /> : <Undo2 aria-hidden="true" />}
            {row.relevant ? t("menu.notRelevant") : t("menu.relevantAgain")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onMerge}>
            <GitMerge aria-hidden="true" />
            {t("menu.merge")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onMove(-1)} disabled={!canUp} className="md:hidden">
            <ArrowUp aria-hidden="true" />
            {t("menu.moveUp")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onMove(1)} disabled={!canDown} className="md:hidden">
            <ArrowDown aria-hidden="true" />
            {t("menu.moveDown")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash2 aria-hidden="true" />
            {tCommon("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
