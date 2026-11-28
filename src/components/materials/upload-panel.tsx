"use client"

import * as React from "react"
import { FolderUp } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Dropzone, ProgressBar } from "@/components/bento"
import {
  describeUploadError,
  readDroppedItems,
  uploadFiles,
  type UploadItem,
  type UploadProgress,
} from "./upload-client"

/**
 * Upload area of the material library: a Dropzone with a real "Choose files" button, a
 * "Choose folder" button (both reachable by keyboard; the file inputs are visually hidden
 * but not removed), resumable tus upload for large files, zip support and folder drops.
 * A drop anywhere on the page also uploads, as in 1.x.
 */
export function UploadPanel({
  moduleId,
  folderId,
  onUploaded,
}: {
  moduleId: string
  folderId: string | null
  /** Called after an upload run ended, with the number of files that were sent. */
  onUploaded: (sent: number) => void
}) {
  const t = useTranslations("materials")
  const [progress, setProgress] = React.useState<UploadProgress | null>(null)
  const busy = React.useRef(false)
  const folderInput = React.useRef<HTMLInputElement>(null)
  const [pageDrag, setPageDrag] = React.useState(false)

  const upload = React.useCallback(
    async (items: UploadItem[]) => {
      if (items.length === 0 || busy.current) return
      busy.current = true
      setProgress({ done: 0, total: items.length, percent: 0 })
      try {
        const { queued } = await uploadFiles(items, { moduleId, folderId, onProgress: setProgress })
        toast.success(queued > 0 ? t("unpacking") : t("uploaded"))
        onUploaded(items.length)
      } catch (error) {
        toast.error(t("uploadFailed", { error: describeUploadError(error, t) }))
        onUploaded(0)
      } finally {
        busy.current = false
        setProgress(null)
      }
    },
    [moduleId, folderId, onUploaded, t]
  )

  // A file dropped anywhere on the page, not only on the Dropzone.
  React.useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files")
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth++
      setPageDrag(true)
    }
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth--
      if (depth <= 0) setPageDrag(false)
    }
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer || !hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setPageDrag(false)
      void readDroppedItems(e.dataTransfer).then(upload)
    }
    window.addEventListener("dragenter", enter)
    window.addEventListener("dragover", over)
    window.addEventListener("dragleave", leave)
    window.addEventListener("drop", drop)
    return () => {
      window.removeEventListener("dragenter", enter)
      window.removeEventListener("dragover", over)
      window.removeEventListener("dragleave", leave)
      window.removeEventListener("drop", drop)
    }
  }, [upload])

  const overall = progress
    ? Math.round(((progress.done + progress.percent / 100) / progress.total) * 100)
    : 0

  return (
    <div className="flex flex-col gap-3">
      <Dropzone
        buttonLabel={t("dropzone.button")}
        disabled={progress != null}
        onFiles={(files) => void upload(files.map((file) => ({ file })))}
        onDataTransfer={(dt) => void readDroppedItems(dt).then(upload)}
        actions={
          <>
            <button
              type="button"
              className="bp-btn bp-btn--sm bp-btn--tonal"
              disabled={progress != null}
              onClick={() => folderInput.current?.click()}
            >
              <FolderUp className="size-5" aria-hidden="true" />
              {t("dropzone.folder")}
            </button>
            <input
              ref={folderInput}
              type="file"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              // Non-standard directory picker attributes.
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              onChange={(e) => {
                const list = e.target.files
                if (list && list.length > 0) {
                  void upload(
                    Array.from(list).map((file) => ({
                      file,
                      relativePath:
                        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
                        undefined,
                    }))
                  )
                }
                e.target.value = ""
              }}
            />
          </>
        }
      >
        {t("dropzone.text")}
      </Dropzone>

      {progress && (
        <div className="bp-list flex flex-col gap-2 py-4" role="status" aria-live="polite">
          <p className="bp-text-md m-0 font-bold">
            {t("uploadProgress", {
              done: Math.min(progress.done + 1, progress.total),
              total: progress.total,
            })}
          </p>
          <div className="flex items-center gap-3">
            <ProgressBar value={overall} label={t("uploadLabel")} className="flex-1" />
            <span className="bp-text-sm tabular-nums text-muted-foreground">{overall}%</span>
          </div>
        </div>
      )}

      {pageDrag && (
        <div
          className="pointer-events-none fixed inset-4 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-input bg-background/80"
          aria-hidden="true"
        >
          <p className="bp-title-md m-0">{t("dropToUpload")}</p>
        </div>
      )}
    </div>
  )
}
