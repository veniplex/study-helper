"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { Banner } from "@/components/bento"
import { formatClock } from "./locator"

/**
 * Video/audio player. It remembers the playback position per material, unless a source
 * pointed at a moment (`startSeconds`, from the `t` parameter): then it opens there.
 */
export function MediaPlayer({
  materialId,
  src,
  kind,
  startSeconds = null,
}: {
  materialId: string
  src: string
  kind: "video" | "audio"
  startSeconds?: number | null
}) {
  const t = useTranslations("materials.viewer")
  const ref = React.useRef<HTMLVideoElement | HTMLAudioElement>(null)
  const storageKey = `media-pos:${materialId}`
  const [beyondEnd, setBeyondEnd] = React.useState(false)

  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const seek = () => {
      if (startSeconds != null) {
        if (Number.isFinite(el.duration) && startSeconds > el.duration) setBeyondEnd(true)
        else el.currentTime = startSeconds
        return
      }
      try {
        const saved = Number(localStorage.getItem(storageKey) ?? 0)
        if (saved > 5) el.currentTime = saved
      } catch {
        // Storage is blocked: start from the beginning.
      }
    }
    if (el.readyState >= 1) seek()
    else el.addEventListener("loadedmetadata", seek, { once: true })
    const save = () => {
      try {
        if (el.currentTime > 5 && el.currentTime < el.duration - 10) {
          localStorage.setItem(storageKey, String(Math.floor(el.currentTime)))
        } else {
          localStorage.removeItem(storageKey)
        }
      } catch {
        // Not saving the position is fine.
      }
    }
    const interval = setInterval(save, 5000)
    el.addEventListener("pause", save)
    return () => {
      clearInterval(interval)
      el.removeEventListener("pause", save)
      el.removeEventListener("loadedmetadata", seek)
    }
  }, [storageKey, startSeconds])

  return (
    <div className="flex flex-col gap-3">
      {startSeconds != null && (
        <Banner
          tone={beyondEnd ? "warning" : "info"}
          title={t("cited", { place: formatClock(startSeconds) })}
        >
          {beyondEnd ? t("citedOutOfRange", { place: formatClock(startSeconds) }) : null}
        </Banner>
      )}
      {kind === "video" ? (
        <video
          ref={ref as React.RefObject<HTMLVideoElement>}
          src={src}
          controls
          className="max-h-[70vh] w-full rounded-xl bg-black"
        />
      ) : (
        <audio
          ref={ref as React.RefObject<HTMLAudioElement>}
          src={src}
          controls
          className="w-full"
        />
      )}
    </div>
  )
}
