"use client"

import * as React from "react"
import { Loader2, Sparkles, Trash2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import {
  createAnnotation,
  deleteAnnotation,
  updateAnnotationNote,
} from "@/app/[locale]/(app)/materials-actions"
import { explainSnippet } from "@/app/[locale]/(app)/ai/actions"
import type { AnnotationColor, AnnotationRect } from "@/db/schema/materials"
import { Markdown } from "@/components/ai/markdown"
import { Banner, Button, Sheet, Skeleton, TextField } from "@/components/bento"
import { cn } from "@/lib/utils"

export type PdfAnnotation = {
  id: string
  page: number
  rect: AnnotationRect
  color: AnnotationColor
  note: string | null
}

// Highlighter marker colours: fixed on purpose, they are ink on a page and not theme colours.
const COLORS: Record<AnnotationColor, { fill: string; swatch: string }> = {
  yellow: { fill: "rgba(250, 204, 21, 0.35)", swatch: "#facc15" },
  green: { fill: "rgba(74, 222, 128, 0.35)", swatch: "#4ade80" },
  red: { fill: "rgba(248, 113, 113, 0.35)", swatch: "#f87171" },
  blue: { fill: "rgba(96, 165, 250, 0.35)", swatch: "#60a5fa" },
}

type PageInfo = { pageNumber: number; aspect: number }

/**
 * PDF viewer with rectangle highlights + notes. Drag on a page to mark an
 * area; click a highlight to edit its note or delete it. Rects are stored in
 * normalized page coordinates so they survive any zoom level.
 */
export function PdfAnnotator({
  materialId,
  fileUrl,
  initialAnnotations,
  citedPage = null,
  citedLabel = null,
}: {
  materialId: string
  fileUrl: string
  initialAnnotations: PdfAnnotation[]
  /** The page a source points to (from the page or slide parameter): scrolled to and marked. */
  citedPage?: number | null
  /** The same place in words, for the notices ("slide 13"). */
  citedLabel?: string | null
}) {
  const t = useTranslations("materials.annotator")
  const tViewer = useTranslations("materials.viewer")
  const tCommon = useTranslations("common")
  const [pages, setPages] = React.useState<PageInfo[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [annotations, setAnnotations] = React.useState(initialAnnotations)
  const [color, setColor] = React.useState<AnnotationColor>("yellow")
  const [selected, setSelected] = React.useState<PdfAnnotation | null>(null)
  const [note, setNote] = React.useState("")
  const pdfRef = React.useRef<unknown>(null)
  const pageCount = pages.length
  const citedInRange =
    citedPage != null && citedPage >= 1 && citedPage <= pageCount ? citedPage : null

  // Land on the cited page once the page frames exist. Their height is known from the
  // aspect ratio, so the position does not move while the pages render lazily.
  React.useEffect(() => {
    if (citedInRange == null) return
    const frame = requestAnimationFrame(() => {
      document.getElementById(`pdf-page-${citedInRange}`)?.scrollIntoView({ block: "start" })
    })
    return () => cancelAnimationFrame(frame)
  }, [citedInRange])

  React.useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const pdfjs = await import("pdfjs-dist")
        // The worker is copied to public/ at build time (scripts/copy-pdf-worker.mjs)
        // — a stable same-origin URL that works under every bundler; the version
        // query busts caches when pdfjs-dist is upgraded.
        pdfjs.GlobalWorkerOptions.workerSrc = `/pdf.worker.min.mjs?v=${pdfjs.version}`
        const pdf = await pdfjs.getDocument({ url: fileUrl }).promise
        if (cancelled) return
        pdfRef.current = pdf
        const infos: PageInfo[] = []
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i)
          const viewport = page.getViewport({ scale: 1 })
          infos.push({ pageNumber: i, aspect: viewport.height / viewport.width })
        }
        if (!cancelled) setPages(infos)
      } catch (err) {
        if (cancelled) return
        // Distinguish "the stored file is gone" (e.g. lost to a redeploy before
        // uploads were volume-backed) from a real render error — the former
        // needs a human-readable explanation, not a pdf.js stack message.
        try {
          const probe = await fetch(fileUrl, { headers: { Range: "bytes=0-0" } })
          if (probe.status === 404) {
            setError(t("fileMissing"))
            return
          }
        } catch {
          // probe failed — fall through to the generic error
        }
        setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [fileUrl, t])

  async function onCreate(page: number, rect: AnnotationRect) {
    const temp: PdfAnnotation = { id: `tmp-${crypto.randomUUID()}`, page, rect, color, note: null }
    setAnnotations((list) => [...list, temp])
    try {
      const result = await createAnnotation(materialId, { page, rect, color })
      setAnnotations((list) => list.map((a) => (a.id === temp.id ? { ...a, id: result.id } : a)))
    } catch (err) {
      setAnnotations((list) => list.filter((a) => a.id !== temp.id))
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  async function onDelete(id: string) {
    setAnnotations((list) => list.filter((a) => a.id !== id))
    setSelected(null)
    try {
      await deleteAnnotation(id)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  async function onSaveNote() {
    if (!selected) return
    setAnnotations((list) =>
      list.map((a) => (a.id === selected.id ? { ...a, note: note || null } : a))
    )
    setSelected(null)
    try {
      await updateAnnotationNote(selected.id, note)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const [explaining, setExplaining] = React.useState(false)
  const [explanation, setExplanation] = React.useState<string | null>(null)

  /** Text of the page region covered by an annotation (pdf.js text layer). */
  async function extractRectText(annotation: PdfAnnotation): Promise<{
    snippet: string
    pageText: string
  }> {
    const pdf = pdfRef.current as {
      getPage: (n: number) => Promise<{
        getViewport: (o: { scale: number }) => { width: number; height: number }
        getTextContent: () => Promise<{
          items: { str?: string; transform?: number[]; width?: number; height?: number }[]
        }>
      }>
    } | null
    if (!pdf) return { snippet: "", pageText: "" }
    const page = await pdf.getPage(annotation.page)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const parts: string[] = []
    const all: string[] = []
    const r = annotation.rect
    for (const item of content.items) {
      if (!item.str || !item.transform) continue
      all.push(item.str)
      // transform[4]/[5] are the item's origin in PDF units (bottom-left based);
      // annotation rects are normalized with y from the top.
      // pdf.js always emits a 6-element transform matrix for text items
      const cx = (item.transform[4]! + (item.width ?? 0) / 2) / viewport.width
      const cy = 1 - item.transform[5]! / viewport.height
      const pad = 0.01
      if (cx >= r.x - pad && cx <= r.x + r.w + pad && cy >= r.y - pad && cy <= r.y + r.h + pad) {
        parts.push(item.str)
      }
    }
    return { snippet: parts.join(" ").trim(), pageText: all.join(" ").trim() }
  }

  async function onExplain() {
    if (!selected) return
    setExplaining(true)
    setExplanation(null)
    try {
      const { snippet, pageText } = await extractRectText(selected)
      // A rect over a diagram may cover no text — fall back to the note or page.
      const effective = snippet || selected.note || pageText.slice(0, 1000)
      if (!effective) throw new Error(t("explainEmpty"))
      const result = await explainSnippet(materialId, effective, pageText)
      setExplanation(result.explanation)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setExplaining(false)
    }
  }

  if (error) {
    return (
      <Banner tone="danger" title={tViewer("loadFailed")}>
        {error}
      </Banner>
    )
  }
  if (pages.length === 0) {
    return (
      <div className="flex flex-col gap-3" role="status" aria-label={tCommon("loading")}>
        <Skeleton variant="tile" className="h-[60vh]" />
      </div>
    )
  }

  const editor = (
    <>
      {explanation && (
        <div className="max-h-60 overflow-y-auto rounded-md bg-surface-2 p-3 text-sm">
          <Markdown>{explanation}</Markdown>
        </div>
      )}
      <TextField
        label={t("noteLabel")}
        multiline
        rows={3}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t("notePlaceholder")}
        autoFocus
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => selected && void onDelete(selected.id)}>
          <Trash2 aria-hidden="true" />
          {tCommon("delete")}
        </Button>
        <Button variant="outline" size="sm" disabled={explaining} onClick={() => void onExplain()}>
          {explaining ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles aria-hidden="true" />
          )}
          {t("explain")}
        </Button>
        <span className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setSelected(null)}>
            {tCommon("cancel")}
          </Button>
          <Button size="sm" onClick={() => void onSaveNote()}>
            {tCommon("save")}
          </Button>
        </span>
      </div>
    </>
  )

  return (
    <div className="flex flex-col gap-3">
      {citedPage != null && (
        <Banner
          tone={citedInRange != null ? "info" : "warning"}
          title={tViewer("cited", { place: citedLabel ?? String(citedPage) })}
        >
          {citedInRange == null
            ? tViewer("citedOutOfRange", { place: citedLabel ?? String(citedPage) })
            : null}
        </Banner>
      )}
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface px-4 py-2">
        <span className="bp-text-sm min-w-0 flex-1 text-muted-foreground">{t("hint")}</span>
        <span className="flex items-center" role="group" aria-label={t("colorLabel")}>
          {(Object.keys(COLORS) as AnnotationColor[]).map((c) => (
            <button
              key={c}
              type="button"
              aria-label={t(`colors.${c}`)}
              aria-pressed={color === c}
              onClick={() => setColor(c)}
              className="flex size-11 items-center justify-center rounded-full"
            >
              <span
                className={cn(
                  "size-6 rounded-full border-2",
                  color === c ? "border-ink" : "border-transparent"
                )}
                style={{ backgroundColor: COLORS[c].swatch }}
              />
            </button>
          ))}
        </span>
      </div>

      <div className="flex flex-col gap-4">
        {pages.map((p) => (
          <PdfPage
            key={p.pageNumber}
            pdfRef={pdfRef}
            info={p}
            cited={p.pageNumber === citedInRange}
            annotations={annotations.filter((a) => a.page === p.pageNumber)}
            onCreate={(rect) => void onCreate(p.pageNumber, rect)}
            onSelect={(a) => {
              setSelected(a)
              setNote(a.note ?? "")
              setExplanation(null)
            }}
          />
        ))}
      </div>

      <Sheet
        open={selected != null}
        onOpenChange={(open) => !open && setSelected(null)}
        title={t("sheetTitle")}
      >
        {editor}
      </Sheet>
    </div>
  )
}

function PdfPage({
  pdfRef,
  info,
  cited,
  annotations,
  onCreate,
  onSelect,
}: {
  pdfRef: React.RefObject<unknown>
  info: PageInfo
  cited: boolean
  annotations: PdfAnnotation[]
  onCreate: (rect: AnnotationRect) => void
  onSelect: (a: PdfAnnotation) => void
}) {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const renderedRef = React.useRef(false)
  const [drag, setDrag] = React.useState<AnnotationRect | null>(null)
  const dragStart = React.useRef<{ x: number; y: number } | null>(null)

  // Render lazily when the page scrolls near the viewport.
  React.useEffect(() => {
    const el = containerRef.current
    if (!el) return

    async function renderPage() {
      const pdf = pdfRef.current as {
        getPage: (n: number) => Promise<{
          getViewport: (o: { scale: number }) => { width: number; height: number }
          render: (o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => {
            promise: Promise<void>
          }
        }>
      } | null
      const canvas = canvasRef.current
      const container = containerRef.current
      if (!pdf || !canvas || !container) return
      const page = await pdf.getPage(info.pageNumber)
      const cssWidth = container.clientWidth
      const base = page.getViewport({ scale: 1 })
      const scale = (cssWidth / base.width) * Math.min(window.devicePixelRatio || 1, 2)
      const viewport = page.getViewport({ scale })
      canvas.width = viewport.width
      canvas.height = viewport.height
      const ctx = canvas.getContext("2d")
      if (!ctx) return
      await page.render({ canvasContext: ctx, viewport }).promise
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || renderedRef.current) return
        renderedRef.current = true
        void renderPage()
        observer.disconnect()
      },
      { rootMargin: "600px" }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [info.pageNumber, pdfRef])

  function relPoint(e: React.PointerEvent): { x: number; y: number } {
    const rect = containerRef.current!.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return
    // Taps on existing highlights select instead of drawing.
    if ((e.target as HTMLElement).dataset.annotation) return
    dragStart.current = relPoint(e)
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!dragStart.current) return
    const p = relPoint(e)
    const s = dragStart.current
    setDrag({
      x: Math.min(s.x, p.x),
      y: Math.min(s.y, p.y),
      w: Math.abs(p.x - s.x),
      h: Math.abs(p.y - s.y),
    })
  }
  function onPointerUp() {
    const rect = drag
    dragStart.current = null
    setDrag(null)
    if (rect && rect.w > 0.01 && rect.h > 0.005) onCreate(rect)
  }

  return (
    <div
      ref={containerRef}
      id={`pdf-page-${info.pageNumber}`}
      data-cited={cited || undefined}
      aria-current={cited ? "location" : undefined}
      className={cn(
        "relative w-full scroll-mt-24 cursor-crosshair touch-none overflow-hidden rounded-lg bg-white",
        cited ? "outline-4 outline-offset-2 outline-accent-brand" : "border border-border"
      )}
      style={{ aspectRatio: `${1 / info.aspect}` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <canvas ref={canvasRef} className="h-full w-full" />
      {annotations.map((a) => (
        <button
          key={a.id}
          type="button"
          data-annotation="true"
          title={a.note ?? undefined}
          onClick={() => onSelect(a)}
          className={cn("absolute rounded-[2px]", a.note && "ring-2 ring-foreground/30")}
          style={{
            left: `${a.rect.x * 100}%`,
            top: `${a.rect.y * 100}%`,
            width: `${a.rect.w * 100}%`,
            height: `${a.rect.h * 100}%`,
            backgroundColor: COLORS[a.color].fill,
          }}
        />
      ))}
      {drag && (
        <div
          className="border-foreground/40 pointer-events-none absolute border border-dashed"
          style={{
            left: `${drag.x * 100}%`,
            top: `${drag.y * 100}%`,
            width: `${drag.w * 100}%`,
            height: `${drag.h * 100}%`,
          }}
        />
      )}
    </div>
  )
}
