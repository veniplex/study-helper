"use client"

import * as React from "react"
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { GripVertical, Plus } from "lucide-react"
import { useActionErrorToast } from "@/components/action-error-toast"
import { Link, useRouter } from "@/i18n/navigation"
import {
  deleteModule,
  deleteSemester,
  reorderModulesAcrossSemesters,
} from "@/app/[locale]/(app)/studies/actions"
import type { SemesterModule } from "@/lib/studies/context"
import { readinessState } from "@/lib/dashboard/readiness-word"
import { IconButton, ProgressBar } from "@/components/bento"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { ModuleDialog } from "@/components/studies/module-dialog"
import { ModuleDisc } from "@/components/studies/module-disc"
import { RowMenu } from "@/components/studies/row-menu"
import { SemesterDialog } from "@/components/studies/semester-dialog"
import { ModuleStatusBadge } from "@/components/learn/module-status-badge"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

export type BoardSemester = {
  id: string
  name: string
  startDate: string | null
  endDate: string | null
  dateRangeLabel: string | null
  isCurrent: boolean
  modules: SemesterModule[]
}

export type BoardLabels = {
  course: string
  status: string
  examType: string
  ects: string
  grade: string
  prep: string
  noModules: string
  toPlan: string
  currentSemester: string
  addCourse: string
  reorder: string
  thesis: string
  readiness: Record<"solid" | "shaky" | "weak" | "new", string>
}

const CONTAINER_PREFIX = "sem:"

/** One shared column template so header and rows line up inside the scrolling table. */
const ROW_GRID =
  "grid min-w-[46rem] grid-cols-[2.75rem_minmax(11rem,1fr)_6rem_7rem_3rem_3.5rem_9rem_2.75rem] items-center gap-x-3"

function initColumns(semesters: BoardSemester[]): Record<string, string[]> {
  return Object.fromEntries(semesters.map((s) => [s.id, s.modules.map((m) => m.id)]))
}

/**
 * Courses by semester with grade and readiness. Rows can be dragged (pointer or keyboard)
 * within a semester or into another; each row and each semester header has an edit and a
 * delete menu, so everything the 1.x board did stays reachable.
 */
export function SemesterModulesBoard({
  programId,
  semesters,
  gradeLabel,
  preparedness,
  labels,
}: {
  programId: string
  semesters: BoardSemester[]
  /** Precomputed final-grade label per module id (formatted string). */
  gradeLabel: Map<string, string>
  preparedness: Map<string, number | null>
  labels: BoardLabels
}) {
  const router = useRouter()
  const showError = useActionErrorToast()
  const [columns, setColumns] = React.useState<Record<string, string[]>>(() =>
    initColumns(semesters)
  )
  const [activeId, setActiveId] = React.useState<string | null>(null)
  // Snapshot taken at drag start: lets us skip the write when a drag ends where it started.
  const dragStartColumns = React.useRef<Record<string, string[]> | null>(null)
  const [prevSemesters, setPrevSemesters] = React.useState(semesters)
  // The keyboard sensor sits next to the pointer one: moving a course to another semester
  // exists only as a drag, so without it that action would need a mouse.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  // Sync with server data after a revalidate (React "derived state" pattern). Skipped
  // mid-drag so the optimistic order is not clobbered by a stale server response.
  if (prevSemesters !== semesters && activeId == null) {
    setPrevSemesters(semesters)
    setColumns(initColumns(semesters))
  }

  const modulesById = new Map(semesters.flatMap((s) => s.modules).map((m) => [m.id, m]))

  function findContainer(id: string): string | null {
    if (id.startsWith(CONTAINER_PREFIX)) return id.slice(CONTAINER_PREFIX.length)
    for (const [semId, ids] of Object.entries(columns)) if (ids.includes(id)) return semId
    return null
  }

  function onDragStart(event: DragStartEvent) {
    dragStartColumns.current = columns
    setActiveId(String(event.active.id))
  }

  function onDragOver(event: DragOverEvent) {
    const { active, over } = event
    if (!over) return
    const activeId = String(active.id)
    const overId = String(over.id)
    const activeContainer = findContainer(activeId)
    const overContainer = findContainer(overId)
    if (!activeContainer || !overContainer || activeContainer === overContainer) return
    setColumns((cols) => {
      const activeItems = cols[activeContainer]
      const overItems = cols[overContainer]
      // findContainer can name a column that is not in state (stale drag target)
      if (!activeItems || !overItems) return cols
      const overIndex = overItems.indexOf(overId)
      const newIndex = overIndex >= 0 ? overIndex : overItems.length
      return {
        ...cols,
        [activeContainer]: activeItems.filter((id) => id !== activeId),
        [overContainer]: [...overItems.slice(0, newIndex), activeId, ...overItems.slice(newIndex)],
      }
    })
  }

  async function onDragEnd(event: DragEndEvent) {
    const startColumns = dragStartColumns.current
    dragStartColumns.current = null
    setActiveId(null)

    const { active, over } = event
    if (!over || !startColumns) return
    const activeDragId = String(active.id)
    const overId = String(over.id)
    const activeContainer = findContainer(activeDragId)
    const overContainer = findContainer(overId)
    if (!activeContainer || !overContainer) return

    let finalColumns = columns
    if (activeContainer === overContainer) {
      const items = columns[activeContainer]
      const oldIndex = items?.indexOf(activeDragId) ?? -1
      const newIndex = items?.indexOf(overId) ?? -1
      if (items && oldIndex >= 0 && newIndex >= 0 && oldIndex !== newIndex) {
        finalColumns = { ...columns, [activeContainer]: arrayMove(items, oldIndex, newIndex) }
        setColumns(finalColumns)
      }
    }

    // Dropped back exactly where it started (a plain click): no database write, no refresh.
    const unchanged =
      JSON.stringify(finalColumns[activeContainer]) ===
        JSON.stringify(startColumns[activeContainer]) &&
      (activeContainer === overContainer ||
        JSON.stringify(finalColumns[overContainer]) === JSON.stringify(startColumns[overContainer]))
    if (unchanged) return

    try {
      await reorderModulesAcrossSemesters(
        Object.entries(finalColumns).map(([semesterId, ids]) => ({ semesterId, ids }))
      )
      // Keep the optimistic order on screen while the server data streams back in.
      React.startTransition(() => {
        router.refresh()
      })
    } catch (error) {
      showError(error)
      setColumns(initColumns(semesters))
    }
  }

  function onDragCancel() {
    dragStartColumns.current = null
    setActiveId(null)
    setColumns(initColumns(semesters))
  }

  const activeModule = activeId ? (modulesById.get(activeId) ?? null) : null

  return (
    <DndContext
      id="semester-modules-board"
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <div className="flex flex-col gap-3">
        {semesters.map((sem) => (
          <section key={sem.id} aria-label={sem.name} className="bp-list">
            <SemesterHeader programId={programId} semester={sem} labels={labels} />
            {/* Only the table scrolls sideways on a phone; the semester header stays in view. */}
            <div className="overflow-x-auto">
              <div className={cn(ROW_GRID, "border-b border-border pb-2")} aria-hidden="true">
                <span />
                <span className="bp-row__sub">{labels.course}</span>
                <span className="bp-row__sub">{labels.status}</span>
                <span className="bp-row__sub">{labels.examType}</span>
                <span className="bp-row__sub text-right">{labels.ects}</span>
                <span className="bp-row__sub text-right">{labels.grade}</span>
                <span className="bp-row__sub">{labels.prep}</span>
                <span />
              </div>
              <SemesterDropZone
                semesterId={sem.id}
                ids={columns[sem.id] ?? []}
                modulesById={modulesById}
                gradeLabel={gradeLabel}
                preparedness={preparedness}
                programId={programId}
                labels={labels}
              />
            </div>
          </section>
        ))}
      </div>
      <DragOverlay>
        {activeModule && (
          <div className="bg-surface shadow-pop flex items-center gap-2 rounded-xl px-3 py-2">
            <ModuleDisc icon={activeModule.icon} name={activeModule.name} size="sm" />
            <span className="truncate text-sm font-bold">{activeModule.name}</span>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  )
}

function SemesterHeader({
  programId,
  semester: sem,
  labels,
}: {
  programId: string
  semester: BoardSemester
  labels: BoardLabels
}) {
  const router = useRouter()
  const [addModuleOpen, setAddModuleOpen] = React.useState(false)
  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 pb-1">
      <h3 className="bp-tile__title m-0 text-lg">{sem.name}</h3>
      {sem.isCurrent && <Badge variant="soft">{labels.currentSemester}</Badge>}
      {sem.dateRangeLabel && <span className="bp-row__sub">{sem.dateRangeLabel}</span>}
      <span className="ml-auto flex items-center gap-1">
        <Link
          href={`/plan/${sem.id}`}
          className="text-accent-brand inline-flex min-h-11 items-center px-2 text-sm font-bold no-underline"
        >
          {labels.toPlan}
        </Link>
        <IconButton
          label={`${labels.addCourse}: ${sem.name}`}
          onClick={() => setAddModuleOpen(true)}
          className="bg-transparent!"
        >
          <Plus className="size-5" aria-hidden="true" />
        </IconButton>
        <RowMenu
          label={sem.name}
          onEdit={() => setEditOpen(true)}
          onDelete={() => setDeleteOpen(true)}
        />
      </span>

      <ModuleDialog semesterId={sem.id} open={addModuleOpen} onOpenChange={setAddModuleOpen} />
      <SemesterDialog
        programId={programId}
        semester={{ id: sem.id, name: sem.name, startDate: sem.startDate, endDate: sem.endDate }}
        open={editOpen}
        onOpenChange={setEditOpen}
      />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={sem.name}
        onConfirm={async () => {
          await deleteSemester(sem.id)
          router.refresh()
        }}
      />
    </div>
  )
}

function SemesterDropZone({
  semesterId,
  ids,
  modulesById,
  gradeLabel,
  preparedness,
  programId,
  labels,
}: {
  semesterId: string
  ids: string[]
  modulesById: Map<string, SemesterModule>
  gradeLabel: Map<string, string>
  preparedness: Map<string, number | null>
  programId: string
  labels: BoardLabels
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${CONTAINER_PREFIX}${semesterId}` })

  return (
    <div ref={setNodeRef} className={cn("min-h-4 rounded-lg", isOver && "bg-surface-2")}>
      {ids.length === 0 ? (
        <p className="bp-row__sub m-0 py-4">{labels.noModules}</p>
      ) : (
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {ids.map((id) => {
            const mod = modulesById.get(id)
            if (!mod) return null
            return (
              <ModuleRow
                key={id}
                module={mod}
                semesterId={semesterId}
                programId={programId}
                gradeLabel={gradeLabel.get(id) ?? "–"}
                prep={mod.status === "active" ? (preparedness.get(id) ?? null) : null}
                labels={labels}
              />
            )
          })}
        </SortableContext>
      )}
    </div>
  )
}

function ModuleRow({
  module: m,
  semesterId,
  programId,
  gradeLabel,
  prep,
  labels,
}: {
  module: SemesterModule
  semesterId: string
  programId: string
  gradeLabel: string
  prep: number | null
  labels: BoardLabels
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: m.id,
  })
  const router = useRouter()
  const [editOpen, setEditOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        ROW_GRID,
        "min-h-15 border-b border-border text-sm last:border-b-0",
        isDragging && "bg-surface-2 opacity-70"
      )}
    >
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground flex size-11 cursor-grab touch-none items-center justify-center rounded-full"
        aria-label={`${labels.reorder}: ${m.name}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-5" aria-hidden="true" />
      </button>
      <span className="flex min-w-0 items-center gap-2">
        <Link
          href={`/studies/${programId}/${m.id}`}
          className="flex min-h-11 min-w-0 items-center gap-2 font-bold underline-offset-4 hover:underline"
        >
          <ModuleDisc icon={m.icon} name={m.name} size="sm" />
          <span className="truncate">{m.name}</span>
        </Link>
        {m.isThesis && <Badge variant="soft">{labels.thesis}</Badge>}
      </span>
      <span>
        <ModuleStatusBadge status={m.status} />
      </span>
      <span className="bp-row__sub truncate">{m.examType ?? "–"}</span>
      <span className="bp-row__sub text-right tabular-nums">{m.ects ?? "–"}</span>
      <span className="text-right font-bold tabular-nums">{gradeLabel}</span>
      {m.status === "active" ? (
        <span className="flex flex-col gap-1">
          <span className="flex items-center justify-between gap-2 text-xs tabular-nums">
            <span>{labels.readiness[readinessState(prep)]}</span>
            <span className="font-bold">{prep != null ? `${prep}%` : "–"}</span>
          </span>
          <ProgressBar value={prep ?? 0} label={`${labels.prep}: ${prep != null ? prep : 0} %`} />
        </span>
      ) : (
        <span className="bp-row__sub">–</span>
      )}
      <RowMenu
        label={m.name}
        onEdit={() => setEditOpen(true)}
        onDelete={() => setDeleteOpen(true)}
      />

      <ModuleDialog semesterId={semesterId} module={m} open={editOpen} onOpenChange={setEditOpen} />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        label={m.name}
        onConfirm={async () => {
          await deleteModule(m.id)
          router.refresh()
        }}
      />
    </div>
  )
}
