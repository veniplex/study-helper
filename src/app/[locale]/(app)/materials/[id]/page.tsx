import { notFound } from "next/navigation"
import { and, asc, eq } from "drizzle-orm"
import { Download } from "lucide-react"
import { getTranslations } from "next-intl/server"
import { db } from "@/db"
import { material, materialAnnotation } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { fileSize } from "@/lib/storage"
import { PageHeader } from "@/components/layout/page-header"
import { Banner, buttonVariants } from "@/components/bento"
import { localizeLocator } from "@/components/knowledge/locator-text"
import { AskDocumentButton } from "@/components/materials/ask-document-button"
import { mediaSecondsFor, parseViewerLocator, pdfPageFor } from "@/components/materials/locator"
import { MediaPlayer } from "@/components/materials/media-player"
import { PdfAnnotator } from "@/components/materials/pdf-annotator"
import { cn } from "@/lib/utils"

/**
 * The material viewer. `?page=`, `?slide=`, `?t=` (seconds) and `?line=` say where a source
 * points: the PDF opens at that page, the player at that moment; other files get a note
 * naming the place, because they cannot be shown here.
 */
export default async function MaterialViewerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ page?: string; slide?: string; t?: string; line?: string }>
}) {
  const { id } = await params
  const query = await searchParams
  const session = await requireSession()
  const t = await getTranslations("materials")
  const tTopics = await getTranslations("topics")

  const row = await db.query.material.findFirst({
    where: and(eq(material.id, id), eq(material.userId, session.user.id)),
    with: { module: { with: { semester: true } } },
  })
  if (!row || row.kind !== "file") notFound()

  const backHref = `/studies/${row.module.semester.programId}/${row.moduleId}/materials`
  const fileUrl = `/api/materials/${row.id}/file`
  const mime = row.mimeType ?? ""
  const locator = parseViewerLocator(query)
  const place = locator
    ? localizeLocator(locator, tTopics as unknown as Parameters<typeof localizeLocator>[1])
    : null

  // The DB row can outlive the stored file (e.g. uploads lost to a redeploy before the
  // storage volume was mounted). Detect that here and explain it, instead of every viewer
  // failing with its own cryptic error.
  let fileAvailable = Boolean(row.storagePath)
  if (fileAvailable) {
    try {
      await fileSize(row.storagePath!)
    } catch {
      fileAvailable = false
    }
  }

  const isPdf = mime === "application/pdf"
  const isVideo = mime.startsWith("video/")
  const isAudio = mime.startsWith("audio/")
  const isImage = mime.startsWith("image/")
  const previewable = isPdf || isVideo || isAudio || isImage

  const annotations = isPdf
    ? await db.query.materialAnnotation.findMany({
        where: eq(materialAnnotation.materialId, row.id),
        orderBy: [asc(materialAnnotation.createdAt)],
      })
    : []

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={row.name}
        eyebrow={row.module.name}
        backHref={backHref}
        backLabel={t("viewer.back")}
      />

      <div className="flex flex-wrap items-center justify-end gap-2">
        <AskDocumentButton materialId={row.id} extractionStatus={row.extractionStatus} />
        <a
          href={fileUrl}
          download={row.name}
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "no-underline")}
        >
          <Download aria-hidden="true" />
          {t("download")}
        </a>
      </div>

      {["pending", "extracting", "embedding", "summarizing"].includes(row.extractionStatus) && (
        <Banner tone="info" title={t("viewer.processingTitle")}>
          {t(`status.${row.extractionStatus}`)}. {t("viewer.processingHint")}
        </Banner>
      )}
      {row.extractionStatus === "failed" && (
        <Banner tone="danger" title={t("viewer.processingFailedTitle")}>
          {row.extractionError ?? t("failedNoReason")}
        </Banner>
      )}

      {locator && place && fileAvailable && (!previewable || isImage) && (
        <Banner tone="info" title={t("viewer.cited", { place })}>
          {t("viewer.citedNoPreview", { place })}
        </Banner>
      )}

      {!fileAvailable ? (
        <div className="bp-list flex flex-col gap-1 py-6 text-center">
          <p className="bp-text-md m-0 font-bold">{t("viewer.fileMissing")}</p>
          <p className="bp-text-sm m-0 text-muted-foreground">{t("viewer.fileMissingHint")}</p>
        </div>
      ) : isPdf ? (
        <PdfAnnotator
          materialId={row.id}
          fileUrl={fileUrl}
          citedPage={pdfPageFor(locator)}
          citedLabel={place}
          initialAnnotations={annotations.map((a) => ({
            id: a.id,
            page: a.page,
            rect: a.rect,
            color: a.color,
            note: a.note,
          }))}
        />
      ) : isVideo ? (
        <MediaPlayer
          materialId={row.id}
          src={fileUrl}
          kind="video"
          startSeconds={mediaSecondsFor(locator)}
        />
      ) : isAudio ? (
        <MediaPlayer
          materialId={row.id}
          src={fileUrl}
          kind="audio"
          startSeconds={mediaSecondsFor(locator)}
        />
      ) : isImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={fileUrl} alt={row.name} className="max-h-[80vh] max-w-full rounded-xl" />
      ) : (
        <div className="bp-list py-6 text-center">
          <p className="bp-text-md m-0 text-muted-foreground">{t("viewer.unsupported")}</p>
        </div>
      )}
    </div>
  )
}
