"use client"

import * as React from "react"
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable"
import { ChevronRight, FolderInput, FolderPlus, Home, Loader2, Trash2, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useActionErrorToast } from "@/components/action-error-toast"
import { Banner, Button, TextField, Sheet } from "@/components/bento"
import { FormDialog } from "@/components/form-dialog"
import { JobProgress } from "@/components/knowledge/job-progress"
import { rebuildCourseKnowledge } from "@/app/[locale]/(app)/knowledge-actions"
import {
  cancelReferenceUpdate,
  createFolder,
  deleteFolder,
  deleteMaterial,
  deleteMaterials,
  moveFolder,
  moveMaterialsToFolder,
  moveMaterialToFolder,
  renameFolder,
  renameMaterial,
  retryMaterialProcessing,
  startReferenceUpdate,
} from "@/app/[locale]/(app)/materials-actions"
import { ConfirmDeleteDialog } from "@/components/studies/confirm-delete-dialog"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useMediaQuery } from "@/components/layout/use-media-query"
import { useRouter } from "@/i18n/navigation"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import { cn, formatBytes } from "@/lib/utils"
import { FileRow, FolderRow, type FolderNode, type MaterialItem } from "./material-row"
import { isProcessing } from "./material-status"
import { LinkDialog } from "./upload-dialog"
import { UploadPanel } from "./upload-panel"

export type { FolderNode, MaterialItem } from "./material-row"

const ROOT = "__root__"

type MoveTarget = { kind: "file" | "folder" | "selection"; id?: string } | null
type DeleteTarget = { kind: "file" | "folder" | "selection"; id?: string; label: string } | null
type RenameTarget = { kind: "file" | "folder"; id: string; name: string } | null

function DropTarget({ id, children }: { id: string; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <span
      ref={setNodeRef}
      style={{ outline: isOver ? "2px solid var(--accent)" : undefined, borderRadius: 8 }}
    >
      {children}
    </span>
  )
}

/** A modal list of folders: a bottom sheet on phones, a dialog from 768px. */
function MovePicker({
  open,
  onOpenChange,
  rows,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  rows: { folder: FolderNode; depth: number }[]
  onPick: (folderId: string | null) => void
}) {
  const t = useTranslations("materials")
  const desktop = useMediaQuery("(min-width: 768px)")
  const list = (
    <div className="flex max-h-[50dvh] flex-col overflow-y-auto">
      <button
        type="button"
        onClick={() => onPick(null)}
        className="flex min-h-11 items-center gap-2 rounded-md px-2 text-left text-sm font-bold hover:bg-accent"
      >
        <Home className="size-5" aria-hidden="true" />
        {t("breadcrumbRoot")}
      </button>
      {rows.map(({ folder, depth }) => (
        <button
          key={folder.id}
          type="button"
          onClick={() => onPick(folder.id)}
          className="flex min-h-11 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
          style={{ paddingLeft: `${depth * 20 + 8}px` }}
        >
          <FolderInput className="size-5 shrink-0" aria-hidden="true" />
          <span className="truncate">{folder.name}</span>
        </button>
      ))}
    </div>
  )
  if (!desktop) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange} title={t("moveSheet")}>
        {list}
      </Sheet>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("moveSheet")}</DialogTitle>
        </DialogHeader>
        {list}
      </DialogContent>
    </Dialog>
  )
}

type Props = {
  moduleId: string
  /** `/studies/{programId}/{moduleId}`, for the topic map link. */
  basePath: string
  materials: MaterialItem[]
  folders: FolderNode[]
  /** False when no embedding model is configured: materials will not be searchable. */
  indexingEnabled?: boolean
  /** True when an AI model is configured (the topic map needs one). */
  aiAvailable: boolean
  /** The course already has a topic map. */
  hasTopics: boolean
  /** Materials that still lack page and slide references (added before 2.0). */
  staleReferences: number
  /** The running or latest references update, from the server. */
  initialRefJob: JobDto | null
}

/**
 * The course's material library: upload (Dropzone with keyboard-reachable buttons), folders,
 * search, drag to move with a "Move to" menu as the keyboard route, and per-file processing
 * state in plain words. After an upload it offers ONE next step, building or updating the
 * topic map; nothing starts by itself.
 */
export function MaterialsBrowser({
  moduleId,
  basePath,
  materials,
  folders,
  indexingEnabled = true,
  aiAvailable,
  hasTopics,
  staleReferences,
  initialRefJob,
}: Props) {
  const t = useTranslations("materials")
  const tTopics = useTranslations("topics")
  const showError = useActionErrorToast()
  const router = useRouter()
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const [currentFolderId, setCurrentFolderId] = React.useState<string | null>(null)
  const [selection, setSelection] = React.useState<Set<string>>(new Set())
  const lastIndexRef = React.useRef<number | null>(null)
  const [query, setQuery] = React.useState("")
  const [newFolderParent, setNewFolderParent] = React.useState<string | null | undefined>(undefined)
  const [renameTarget, setRenameTarget] = React.useState<RenameTarget>(null)
  const [moveTarget, setMoveTarget] = React.useState<MoveTarget>(null)
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteTarget>(null)
  const [justUploaded, setJustUploaded] = React.useState(false)
  const [startingMap, setStartingMap] = React.useState(false)
  const [refJobId, setRefJobId] = React.useState<string | null>(null)
  const [startingRefs, setStartingRefs] = React.useState(false)

  // While anything is still being read, refresh so the states move without a reload.
  const processing = materials.some(isProcessing)
  React.useEffect(() => {
    if (!processing) return
    const id = setInterval(() => router.refresh(), 4000)
    return () => clearInterval(id)
  }, [processing, router])

  async function run(action: () => Promise<unknown>) {
    try {
      await action()
      router.refresh()
    } catch (error) {
      showError(error)
    }
  }

  const foldersById = React.useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders])
  const childrenByParent = React.useMemo(() => {
    const map = new Map<string, FolderNode[]>()
    for (const f of [...folders].sort((a, b) => a.name.localeCompare(b.name))) {
      const key = f.parentId ?? ROOT
      map.set(key, [...(map.get(key) ?? []), f])
    }
    return map
  }, [folders])
  const filesByFolder = React.useMemo(() => {
    const map = new Map<string, MaterialItem[]>()
    for (const m of materials) {
      const key = m.folderId ?? ROOT
      map.set(key, [...(map.get(key) ?? []), m])
    }
    return map
  }, [materials])

  const subtreeStats = React.useMemo(() => {
    const stats = new Map<string, { files: number; size: number }>()
    const compute = (folderId: string): { files: number; size: number } => {
      const cached = stats.get(folderId)
      if (cached) return cached
      let files = 0
      let size = 0
      for (const m of filesByFolder.get(folderId) ?? []) {
        if (m.kind === "file") {
          files++
          size += m.sizeBytes ?? 0
        }
      }
      for (const child of childrenByParent.get(folderId) ?? []) {
        const s = compute(child.id)
        files += s.files
        size += s.size
      }
      const result = { files, size }
      stats.set(folderId, result)
      return result
    }
    for (const f of folders) compute(f.id)
    return stats
  }, [folders, filesByFolder, childrenByParent])

  const activeFolderId =
    currentFolderId && foldersById.has(currentFolderId) ? currentFolderId : null

  function navigateTo(folderId: string | null) {
    setCurrentFolderId(folderId)
    setSelection(new Set())
    lastIndexRef.current = null
  }

  const folderPath = React.useCallback(
    (folderId: string | null): string => {
      const names: string[] = []
      let id = folderId
      for (let i = 0; id && i < 50; i++) {
        const f = foldersById.get(id)
        if (!f) break
        names.unshift(f.name)
        id = f.parentId
      }
      return names.join(" / ")
    },
    [foldersById]
  )

  const trail = React.useMemo(() => {
    const chain: FolderNode[] = []
    let id: string | null = activeFolderId
    while (id) {
      const f = foldersById.get(id)
      if (!f) break
      chain.unshift(f)
      id = f.parentId
    }
    return chain
  }, [activeFolderId, foldersById])

  const searching = query.trim().length > 0
  const needle = query.trim().toLowerCase()
  const currentFolders = searching
    ? folders
        .filter((f) => f.name.toLowerCase().includes(needle))
        .sort((a, b) => a.name.localeCompare(b.name))
    : (childrenByParent.get(activeFolderId ?? ROOT) ?? [])
  const currentFiles = searching
    ? materials.filter((m) => m.name.toLowerCase().includes(needle))
    : (filesByFolder.get(activeFolderId ?? ROOT) ?? [])

  const moveRows = React.useMemo(() => {
    const exclude = new Set<string>()
    if (moveTarget?.kind === "folder" && moveTarget.id) {
      const walk = (id: string) => {
        exclude.add(id)
        for (const c of childrenByParent.get(id) ?? []) walk(c.id)
      }
      walk(moveTarget.id)
    }
    const rows: { folder: FolderNode; depth: number }[] = []
    const build = (parent: string, depth: number) => {
      for (const f of childrenByParent.get(parent) ?? []) {
        if (exclude.has(f.id)) continue
        rows.push({ folder: f, depth })
        build(f.id, depth + 1)
      }
    }
    build(ROOT, 0)
    return rows
  }, [moveTarget, childrenByParent])

  function toggleSelect(id: string, checked: boolean) {
    setSelection((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function onFileRowClick(e: React.MouseEvent, index: number, id: string) {
    if (e.shiftKey && lastIndexRef.current != null) {
      e.preventDefault()
      const [a, b] = [lastIndexRef.current, index].sort((x, y) => x - y) as [number, number]
      setSelection((prev) => {
        const next = new Set(prev)
        for (let i = a; i <= b; i++) {
          const file = currentFiles[i]
          if (file) next.add(file.id)
        }
        return next
      })
    } else if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      toggleSelect(id, !selection.has(id))
      lastIndexRef.current = index
    } else {
      lastIndexRef.current = index
    }
  }

  async function onDragEnd({ active, over }: DragEndEvent) {
    if (!over) return
    const activeId = String(active.id)
    const overId = String(over.id)
    let targetFolderId: string | null
    if (overId === "drop-root") targetFolderId = null
    else if (overId === "drop-parent")
      targetFolderId = activeFolderId ? (foldersById.get(activeFolderId)?.parentId ?? null) : null
    else if (overId.startsWith("drop-folder:")) targetFolderId = overId.slice("drop-folder:".length)
    else return

    if (activeId.startsWith("folder:")) {
      const folderId = activeId.slice("folder:".length)
      if (folderId === targetFolderId) return
      await run(() => moveFolder(folderId, targetFolderId))
    } else {
      const ids = selection.has(activeId) && selection.size > 1 ? [...selection] : [activeId]
      if (ids.length === 1) await run(() => moveMaterialToFolder(ids[0]!, targetFolderId))
      else await run(() => moveMaterialsToFolder({ ids, folderId: targetFolderId }))
    }
  }

  function doMove(folderId: string | null) {
    const target = moveTarget
    setMoveTarget(null)
    if (!target) return
    if (target.kind === "folder" && target.id) void run(() => moveFolder(target.id!, folderId))
    else if (target.kind === "file" && target.id)
      void run(() => moveMaterialToFolder(target.id!, folderId))
    else if (target.kind === "selection") {
      void run(() => moveMaterialsToFolder({ ids: [...selection], folderId }))
      setSelection(new Set())
    }
  }

  async function doDelete() {
    const target = deleteTarget
    if (!target) return
    if (target.kind === "folder" && target.id)
      await deleteFolder({ folderId: target.id, mode: "recursive" })
    else if (target.kind === "file" && target.id) await deleteMaterial(target.id)
    else if (target.kind === "selection") {
      await deleteMaterials([...selection])
      setSelection(new Set())
    }
    router.refresh()
  }

  async function buildMap() {
    setStartingMap(true)
    try {
      const res = await rebuildCourseKnowledge(moduleId)
      if (!res.ok) {
        toast.error(res.error.kind === "unavailable" ? tTopics("noModel.title") : t("next.failed"))
        return
      }
      router.push(`${basePath}/topics`)
    } catch {
      toast.error(t("next.failed"))
    } finally {
      setStartingMap(false)
    }
  }

  async function updateReferences() {
    setStartingRefs(true)
    try {
      const res = await startReferenceUpdate(moduleId)
      setRefJobId(res.jobId)
      toast(t("refs.started"))
    } catch (error) {
      showError(error)
    } finally {
      setStartingRefs(false)
    }
  }

  const activeRefJob = initialRefJob && ["queued", "running"].includes(initialRefJob.status)
  const showRefsBanner = staleReferences > 0 && indexingEnabled && !refJobId && !activeRefJob
  const hasFiles = materials.some((m) => m.kind === "file")
  const isEmpty = currentFolders.length === 0 && currentFiles.length === 0
  const totalSize = materials.reduce(
    (sum, m) => sum + (m.kind === "file" ? (m.sizeBytes ?? 0) : 0),
    0
  )

  return (
    <div className="relative flex flex-col gap-4">
      {!indexingEnabled && hasFiles && (
        <Banner tone="info" title={t("notIndexedTitle")}>
          {t("notIndexedHint")}
        </Banner>
      )}

      {showRefsBanner && (
        <Banner
          tone="info"
          title={t("refs.title")}
          action={
            <Button
              size="sm"
              variant="onTile"
              onClick={() => void updateReferences()}
              disabled={startingRefs}
            >
              {startingRefs && <Loader2 className="animate-spin" aria-hidden="true" />}
              {t("refs.action")}
            </Button>
          }
        >
          {t("refs.text", { count: staleReferences })}
        </Banner>
      )}
      <JobProgress
        moduleId={moduleId}
        jobId={refJobId}
        functions={["F01"]}
        initialJob={initialRefJob}
        title={t("refs.panelTitle")}
        hideTopics
        hideWhenCompleted
        onCancel={(job) => cancelReferenceUpdate(job.id).then(() => undefined)}
        onRetry={() => updateReferences()}
        onSettled={() => router.refresh()}
      />

      <UploadPanel
        moduleId={moduleId}
        folderId={activeFolderId}
        onUploaded={(sent) => {
          if (sent > 0) setJustUploaded(true)
          router.refresh()
        }}
      />

      {justUploaded && aiAvailable && (
        <Banner
          tone="success"
          title={hasTopics ? t("next.titleUpdate") : t("next.titleBuild")}
          action={
            <Button size="sm" onClick={() => void buildMap()} disabled={startingMap || processing}>
              {startingMap && <Loader2 className="animate-spin" aria-hidden="true" />}
              {hasTopics ? t("next.update") : t("next.build")}
            </Button>
          }
        >
          {processing ? t("next.reading") : hasTopics ? t("next.updateText") : t("next.buildText")}
        </Banner>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="relative min-w-[200px] flex-1">
          <TextField
            label={t("search.label")}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("search.placeholder")}
            hint={
              searching
                ? t("search.results", { count: currentFiles.length + currentFolders.length })
                : undefined
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 pb-[1.6rem]">
          <LinkDialog moduleId={moduleId} folderId={activeFolderId} />
          <Button size="sm" variant="outline" onClick={() => setNewFolderParent(activeFolderId)}>
            <FolderPlus aria-hidden="true" />
            {t("newFolder")}
          </Button>
        </div>
      </div>

      <DndContext id={`materials-${moduleId}`} sensors={sensors} onDragEnd={onDragEnd}>
        <nav
          aria-label={t("breadcrumbLabel")}
          className="flex min-w-0 flex-wrap items-center gap-1 text-sm"
        >
          <DropTarget id="drop-root">
            <button
              type="button"
              onClick={() => navigateTo(null)}
              className="flex min-h-11 items-center gap-1 rounded px-2 font-bold"
              aria-current={activeFolderId ? undefined : "page"}
            >
              <Home className="size-4" aria-hidden="true" />
              {t("breadcrumbRoot")}
            </button>
          </DropTarget>
          {trail.map((f) => (
            <span key={f.id} className="flex items-center gap-1">
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
              <DropTarget id={`drop-folder:${f.id}`}>
                <button
                  type="button"
                  onClick={() => navigateTo(f.id)}
                  aria-current={f.id === activeFolderId ? "page" : undefined}
                  className={cn(
                    "min-h-11 rounded px-2",
                    f.id === activeFolderId ? "font-bold" : "text-muted-foreground"
                  )}
                >
                  {f.name}
                </button>
              </DropTarget>
            </span>
          ))}
          <span className="bp-text-sm ml-auto text-muted-foreground">
            {t("stats.files", { count: materials.filter((m) => m.kind === "file").length })} ·{" "}
            {t("stats.size", { size: formatBytes(totalSize) || "0 B" })}
          </span>
        </nav>

        {activeFolderId && !searching && (
          <DropTarget id="drop-parent">
            <button
              type="button"
              onClick={() => navigateTo(foldersById.get(activeFolderId)?.parentId ?? null)}
              className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm font-bold"
            >
              <ChevronRight className="size-4 rotate-180" aria-hidden="true" />
              {t("upOneLevel")}
            </button>
          </DropTarget>
        )}

        {isEmpty ? (
          <p className="bp-list bp-text-md m-0 py-8 text-center text-muted-foreground">
            {searching ? t("search.none") : t("empty")}
          </p>
        ) : (
          <ul className="bp-list m-0 list-none" aria-label={t("title")}>
            {currentFolders.map((f) => (
              <FolderRow
                key={f.id}
                folder={f}
                stats={subtreeStats.get(f.id) ?? { files: 0, size: 0 }}
                subfolderCount={(childrenByParent.get(f.id) ?? []).length}
                onOpen={() => {
                  setQuery("")
                  navigateTo(f.id)
                }}
                onRename={() => setRenameTarget({ kind: "folder", id: f.id, name: f.name })}
                onNewSubfolder={() => setNewFolderParent(f.id)}
                onMove={() => setMoveTarget({ kind: "folder", id: f.id })}
                onDelete={() => setDeleteTarget({ kind: "folder", id: f.id, label: f.name })}
              />
            ))}
            {currentFiles.map((item, i) => (
              <FileRow
                key={item.id}
                item={item}
                where={searching ? folderPath(item.folderId) || undefined : undefined}
                selected={selection.has(item.id)}
                onSelectChange={(c) => {
                  toggleSelect(item.id, c)
                  lastIndexRef.current = i
                }}
                onRowClick={(e) => onFileRowClick(e, i, item.id)}
                onRename={() => setRenameTarget({ kind: "file", id: item.id, name: item.name })}
                onMove={() => setMoveTarget({ kind: "file", id: item.id })}
                onDelete={() => setDeleteTarget({ kind: "file", id: item.id, label: item.name })}
                onRetry={() => void run(() => retryMaterialProcessing(item.id))}
              />
            ))}
          </ul>
        )}
      </DndContext>

      {selection.size > 0 && (
        <div className="sticky bottom-24 z-20 mx-auto md:bottom-4">
          <div
            role="region"
            aria-label={t("selectedCount", { count: selection.size })}
            className="bp-toast flex-wrap justify-center py-2"
          >
            <span>{t("selectedCount", { count: selection.size })}</span>
            <button
              type="button"
              className="bp-toast__action inline-flex items-center gap-1"
              onClick={() => setMoveTarget({ kind: "selection" })}
            >
              <FolderInput className="size-4" aria-hidden="true" />
              {t("move")}
            </button>
            <button
              type="button"
              className="bp-toast__action inline-flex items-center gap-1"
              onClick={() =>
                setDeleteTarget({
                  kind: "selection",
                  label: t("selectedCount", { count: selection.size }),
                })
              }
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {t("deleteSelected")}
            </button>
            <button
              type="button"
              className="bp-toast__action inline-flex items-center gap-1"
              onClick={() => setSelection(new Set())}
            >
              <X className="size-4" aria-hidden="true" />
              {t("clearSelection")}
            </button>
          </div>
        </div>
      )}

      {newFolderParent !== undefined && (
        <FormDialog
          open
          onOpenChange={(open) => !open && setNewFolderParent(undefined)}
          title={t("newFolder")}
          submitLabel={t("newFolder")}
          onSubmit={async (form) => {
            const name = String(form.get("name") ?? "").trim()
            if (!name) return
            const parentId = newFolderParent
            await createFolder({ moduleId, parentId, name })
            router.refresh()
          }}
        >
          <TextField label={t("newFolderPrompt")} name="name" required maxLength={100} autoFocus />
        </FormDialog>
      )}

      {renameTarget && (
        <FormDialog
          open
          onOpenChange={(open) => !open && setRenameTarget(null)}
          title={t("rename")}
          submitLabel={t("rename")}
          onSubmit={async (form) => {
            const value = String(form.get("name") ?? "").trim()
            if (!value) return
            const target = renameTarget
            if (target.kind === "file") await renameMaterial(target.id, value)
            else await renameFolder(target.id, value)
            router.refresh()
          }}
        >
          <TextField
            label={t("name")}
            name="name"
            defaultValue={renameTarget.name}
            required
            maxLength={300}
            autoFocus
          />
        </FormDialog>
      )}

      <MovePicker
        open={moveTarget != null}
        onOpenChange={(open) => !open && setMoveTarget(null)}
        rows={moveRows}
        onPick={doMove}
      />

      <ConfirmDeleteDialog
        open={deleteTarget != null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        label={deleteTarget?.label ?? ""}
        consequence={
          deleteTarget?.kind === "folder"
            ? t("deleteFolderConsequence")
            : deleteTarget?.kind === "selection"
              ? t("deleteSelectionConsequence")
              : t("deleteConsequence")
        }
        onConfirm={doDelete}
      />

      <p className="sr-only" aria-live="polite">
        {searching
          ? t("search.results", { count: currentFiles.length + currentFolders.length })
          : ""}
      </p>
    </div>
  )
}
