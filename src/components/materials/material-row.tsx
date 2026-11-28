"use client"

import * as React from "react"
import { useDraggable, useDroppable } from "@dnd-kit/core"
import {
  Archive,
  ExternalLink,
  File,
  FileCode,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  GripVertical,
  Image as ImageIcon,
  MoreHorizontal,
  Music,
  Pencil,
  Presentation,
  RefreshCw,
  Trash2,
  Video,
  type LucideIcon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { Badge, ProgressBar, Skeleton, Toggle, Button } from "@/components/bento"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { EntityContextMenu, type ContextMenuAction } from "@/components/entity-context-menu"
import { Link } from "@/i18n/navigation"
import { formatBytes } from "@/lib/utils"
import { materialKind, materialStatus, type MaterialKind } from "./material-status"

export type MaterialItem = {
  id: string
  kind: "file" | "link"
  name: string
  url: string | null
  mimeType: string | null
  sizeBytes: number | null
  folderId: string | null
  createdAt: string
  /** Processing state of a file (see `material-status`). */
  extractionStatus?: string | null
  extractionError?: string | null
  /** Indexing progress: leaf chunks total / already embedded. */
  chunksTotal?: number | null
  chunksEmbedded?: number | null
}

export type FolderNode = { id: string; parentId: string | null; name: string }

const ICONS: Record<MaterialKind, LucideIcon> = {
  link: ExternalLink,
  pdf: FileText,
  slides: Presentation,
  audio: Music,
  video: Video,
  image: ImageIcon,
  archive: Archive,
  code: FileCode,
  sheet: FileSpreadsheet,
  document: File,
}

const rowBox = "flex min-h-[60px] items-center gap-2 py-1"

type GripProps = Pick<
  ReturnType<typeof useDraggable>,
  "setActivatorNodeRef" | "attributes" | "listeners"
>

function Grip({
  label,
  grip: { setActivatorNodeRef, attributes, listeners },
}: {
  label: string
  grip: GripProps
}) {
  return (
    <button
      type="button"
      ref={setActivatorNodeRef}
      className="bp-iconbtn shrink-0 cursor-grab touch-none bg-transparent!"
      aria-label={label}
      {...attributes}
      {...listeners}
    >
      <GripVertical className="size-5" aria-hidden="true" />
    </button>
  )
}

function MoreMenu({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="bp-iconbtn shrink-0 bg-transparent!"
            aria-label={label}
          />
        }
      >
        <MoreHorizontal className="size-5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function FolderRow({
  folder,
  stats,
  subfolderCount,
  onOpen,
  onRename,
  onNewSubfolder,
  onMove,
  onDelete,
}: {
  folder: FolderNode
  stats: { files: number; size: number }
  subfolderCount: number
  onOpen: () => void
  onRename: () => void
  onNewSubfolder: () => void
  onMove: () => void
  onDelete: () => void
}) {
  const t = useTranslations("materials")
  const tCommon = useTranslations("common")
  const tStudies = useTranslations("studies")
  const {
    setNodeRef: setDragRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    isDragging,
  } = useDraggable({
    id: `folder:${folder.id}`,
  })
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `drop-folder:${folder.id}` })
  const actions: ContextMenuAction[] = [
    { label: t("open"), icon: Folder, onSelect: onOpen },
    { label: t("newSubfolder"), icon: FolderPlus, onSelect: onNewSubfolder },
    { label: t("rename"), icon: Pencil, onSelect: onRename },
    { label: t("moveTo"), icon: FolderInput, onSelect: onMove },
    {
      label: tCommon("delete"),
      icon: Trash2,
      destructive: true,
      onSelect: onDelete,
      separatorBefore: true,
    },
  ]
  return (
    <li
      ref={(node) => {
        setDragRef(node)
        setDropRef(node)
      }}
      style={{
        transform: transform ? `translate(${transform.x}px, ${transform.y}px)` : undefined,
        outline: isOver ? "2px solid var(--accent)" : undefined,
      }}
      className={`list-none border-b border-border last:border-b-0 ${isDragging ? "relative z-10 opacity-80" : ""}`}
    >
      <div className={rowBox}>
        <Grip
          label={`${tCommon("dragHandle")}: ${folder.name}`}
          grip={{ setActivatorNodeRef, attributes, listeners }}
        />
        <EntityContextMenu items={actions} label={folder.name}>
          <button
            type="button"
            onClick={onOpen}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left"
          >
            <Folder className="size-5 shrink-0" aria-hidden="true" />
            <span className="flex min-w-0 flex-col">
              <span className="bp-row__title truncate">{folder.name}</span>
              <span className="bp-row__sub">
                {t("folderHint", {
                  files: stats.files,
                  subfolders: subfolderCount,
                  size: formatBytes(stats.size) || "0 B",
                })}
              </span>
            </span>
          </button>
        </EntityContextMenu>
        <MoreMenu label={tStudies("actionsFor", { name: folder.name })}>
          <DropdownMenuItem onClick={onOpen}>
            <Folder aria-hidden="true" />
            {t("open")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onNewSubfolder}>
            <FolderPlus aria-hidden="true" />
            {t("newSubfolder")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onRename}>
            <Pencil aria-hidden="true" />
            {t("rename")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onMove}>
            <FolderInput aria-hidden="true" />
            {t("moveTo")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash2 aria-hidden="true" />
            {tCommon("delete")}
          </DropdownMenuItem>
        </MoreMenu>
      </div>
    </li>
  )
}

export function FileRow({
  item,
  where,
  selected,
  onSelectChange,
  onRowClick,
  onRename,
  onMove,
  onDelete,
  onRetry,
}: {
  item: MaterialItem
  /** Folder path shown in search results. */
  where?: string
  selected: boolean
  onSelectChange: (checked: boolean) => void
  onRowClick: (e: React.MouseEvent) => void
  onRename: () => void
  onMove: () => void
  onDelete: () => void
  onRetry: () => void
}) {
  const t = useTranslations("materials")
  const tCommon = useTranslations("common")
  const tStudies = useTranslations("studies")
  const format = useFormatter()
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, isDragging } =
    useDraggable({ id: item.id })
  const kind = materialKind(item)
  const Icon = ICONS[kind]
  const status = materialStatus(item)
  const canRetry = status?.key === "failed" || status?.key === "skipped"

  const sub = [
    t(`kind.${kind}`),
    item.sizeBytes != null ? formatBytes(item.sizeBytes) : null,
    format.dateTime(new Date(item.createdAt), { dateStyle: "medium" }),
    where,
  ].filter(Boolean)

  const actions: ContextMenuAction[] = [
    { label: t("rename"), icon: Pencil, onSelect: onRename },
    { label: t("moveTo"), icon: FolderInput, onSelect: onMove },
    ...(canRetry ? [{ label: t("retry"), icon: RefreshCw, onSelect: onRetry }] : []),
    {
      label: tCommon("delete"),
      icon: Trash2,
      destructive: true,
      onSelect: onDelete,
      separatorBefore: true,
    },
  ]

  const nameClass = "bp-row__title truncate underline-offset-4 hover:underline"
  const name =
    item.kind === "link" ? (
      <a href={item.url ?? "#"} target="_blank" rel="noreferrer" className={nameClass}>
        {item.name}
      </a>
    ) : (
      <Link href={`/materials/${item.id}`} className={nameClass}>
        {item.name}
      </Link>
    )

  return (
    <li
      ref={setNodeRef}
      style={{ transform: transform ? `translate(${transform.x}px, ${transform.y}px)` : undefined }}
      onClick={onRowClick}
      className={`list-none border-b border-border last:border-b-0 ${isDragging ? "relative z-10 opacity-80" : ""}`}
      aria-busy={status?.running || undefined}
    >
      <div className={rowBox}>
        <Toggle
          kind="check"
          checked={selected}
          onChange={(e) => onSelectChange(e.target.checked)}
          onClick={(e) => e.stopPropagation()}
          label={<span className="sr-only">{t("select", { name: item.name })}</span>}
          className="shrink-0"
        />
        <Grip
          label={`${tCommon("dragHandle")}: ${item.name}`}
          grip={{ setActivatorNodeRef, attributes, listeners }}
        />
        <EntityContextMenu items={actions} label={item.name}>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Icon className="size-5 shrink-0" aria-hidden="true" />
            <span className="flex min-w-0 flex-col">
              {name}
              <span className="bp-row__sub">{sub.join(" · ")}</span>
            </span>
          </div>
        </EntityContextMenu>
        {status && (
          <Badge variant={status.tone} className="hidden shrink-0 sm:inline-flex">
            {t(`status.${status.key}`)}
          </Badge>
        )}
        <MoreMenu label={tStudies("actionsFor", { name: item.name })}>
          {item.kind === "file" && (
            <DropdownMenuItem render={<Link href={`/materials/${item.id}`} />}>
              <FileText aria-hidden="true" />
              {t("open")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={onRename}>
            <Pencil aria-hidden="true" />
            {t("rename")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onMove}>
            <FolderInput aria-hidden="true" />
            {t("moveTo")}
          </DropdownMenuItem>
          {canRetry && (
            <DropdownMenuItem onClick={onRetry}>
              <RefreshCw aria-hidden="true" />
              {t("retry")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash2 aria-hidden="true" />
            {tCommon("delete")}
          </DropdownMenuItem>
        </MoreMenu>
      </div>

      {status && status.key !== "ready" && (
        <div className="flex flex-col gap-2 pb-3 pl-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={status.tone} className="sm:hidden">
              {t(`status.${status.key}`)}
            </Badge>
            {status.running && (
              <span className="bp-text-sm text-muted-foreground">
                {t(`statusHint.${status.key}`)} ({status.step} / 5)
              </span>
            )}
          </div>
          {status.running &&
            (status.percent != null ? (
              <div className="flex items-center gap-3">
                <ProgressBar
                  value={status.percent}
                  label={`${item.name}: ${t(`status.${status.key}`)}`}
                  className="flex-1"
                />
                <span className="bp-text-sm tabular-nums text-muted-foreground">
                  {status.percent}%
                </span>
              </div>
            ) : (
              <Skeleton width="60%" />
            ))}
          {status.key === "failed" && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="bp-text-sm">
                {item.extractionError
                  ? t("failedReason", { reason: item.extractionError })
                  : t("failedNoReason")}
              </span>
              <Button size="sm" variant="outline" onClick={onRetry}>
                {t("retry")}
              </Button>
            </div>
          )}
          {status.key === "skipped" && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="bp-text-sm">{item.extractionError ?? t("statusHint.skipped")}</span>
              <Button size="sm" variant="outline" onClick={onRetry}>
                {t("retry")}
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  )
}
