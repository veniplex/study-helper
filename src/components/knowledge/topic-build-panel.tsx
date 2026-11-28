"use client"

import * as React from "react"
import { Loader2, Network } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Banner, Button, EmptyState, buttonVariants } from "@/components/bento"
import { cn } from "@/lib/utils"
import { Link, useRouter } from "@/i18n/navigation"
import { rebuildCourseKnowledge, type StartJobResult } from "@/app/[locale]/(app)/knowledge-actions"
import type { JobDto } from "@/lib/jobs/ai-job-dto"
import { isActiveJob } from "./job-text"
import { JobProgress } from "./job-progress"
import { useJobStream } from "./use-job-stream"

const FUNCTIONS = ["F02", "F03", "F04"] as const

type Props = {
  moduleId: string
  /** `/studies/{programId}/{moduleId}`. */
  basePath: string
  hasTopics: boolean
  /** Materials of this course that are ready to be read. */
  readyMaterials: number
  /** Materials still being processed. */
  processingMaterials: number
  /** True when at least one AI model is configured. */
  aiAvailable: boolean
  isAdmin: boolean
  initialJob: JobDto | null
}

/**
 * Everything about building the map: the empty state with its one action, the live
 * progress of a running build, the paused / failed / canceled states, the quiet
 * "Rebuild" for an existing map, and the honest "no AI model" note. The app stays fully
 * usable without a model: this panel only explains what the map needs.
 */
export function TopicBuildPanel({
  moduleId,
  basePath,
  hasTopics,
  readyMaterials,
  processingMaterials,
  aiAvailable,
  isAdmin,
  initialJob,
}: Props) {
  const t = useTranslations("topics")
  const router = useRouter()
  const [starting, setStarting] = React.useState(false)
  const [startError, setStartError] = React.useState<"unavailable" | "budget" | null>(null)
  const [followId, setFollowId] = React.useState<string | null>(null)

  // The panel listens for any course knowledge job so a build started elsewhere shows up too.
  const stream = useJobStream({
    moduleId,
    jobId: followId,
    functions: FUNCTIONS,
    enabled: aiAvailable,
  })
  const job =
    stream.job ?? (initialJob && (!followId || initialJob.id === followId) ? initialJob : null)
  const running = isActiveJob(job) && job?.status !== "paused"

  async function start(force = false) {
    setStarting(true)
    setStartError(null)
    let res: StartJobResult
    try {
      res = await rebuildCourseKnowledge(moduleId, { force })
    } catch {
      toast.error(t("errors.generic"))
      return
    } finally {
      setStarting(false)
    }
    if (!res.ok) {
      if (res.error.kind === "unavailable") setStartError("unavailable")
      else if (res.error.kind === "budget_exceeded") setStartError("budget")
      else
        toast.error(
          res.error.kind === "rate_limited" ? t("errors.rateLimited") : t("errors.generic")
        )
      return
    }
    if (res.joined) toast(t("alreadyRunning"))
    setFollowId(res.jobId)
  }

  const noModel = !aiAvailable || startError === "unavailable"

  const modelBanner = (
    <Banner
      tone="info"
      title={t("noModel.title")}
      action={
        isAdmin ? (
          <Link
            href="/admin/ai"
            className={cn(buttonVariants({ variant: "onTile", size: "sm" }), "no-underline")}
          >
            {t("noModel.adminAction")}
          </Link>
        ) : undefined
      }
    >
      {isAdmin ? t("noModel.adminText") : t("noModel.userText")}
    </Banner>
  )

  const progress = aiAvailable ? (
    <JobProgress
      moduleId={moduleId}
      stream={stream}
      jobId={followId}
      functions={FUNCTIONS}
      initialJob={initialJob}
      title={t("build.panelTitle")}
      onRetry={() => start()}
      onSettled={() => router.refresh()}
    />
  ) : null

  if (!hasTopics) {
    const noMaterial = readyMaterials === 0
    return (
      <div className="flex flex-col gap-3">
        {noModel && modelBanner}
        {startError === "budget" && (
          <Banner tone="warning" title={t("budget.title")}>
            {t("budget.text")}
          </Banner>
        )}
        {progress}
        {!running && !isActiveJob(job) && (
          <EmptyState
            icon={Network}
            title={t("empty.title")}
            description={
              noMaterial
                ? processingMaterials > 0
                  ? t("empty.processing", { count: processingMaterials })
                  : t("empty.noMaterial")
                : t("empty.text")
            }
            action={
              noMaterial ? (
                <Link
                  href={`${basePath}/materials`}
                  className={cn(buttonVariants({ variant: "secondary" }), "no-underline")}
                >
                  {t("empty.addMaterial")}
                </Link>
              ) : noModel ? undefined : (
                <Button onClick={() => start()} disabled={starting}>
                  {starting && <Loader2 className="animate-spin" aria-hidden="true" />}
                  {t("build.action")}
                </Button>
              )
            }
          />
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {noModel && modelBanner}
      {startError === "budget" && (
        <Banner tone="warning" title={t("budget.title")}>
          {t("budget.text")}
        </Banner>
      )}
      {progress}
      {!noModel && !running && !isActiveJob(job) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="bp-text-sm m-0 max-w-prose text-muted-foreground">{t("rebuild.text")}</p>
          <Button size="sm" variant="outline" onClick={() => start()} disabled={starting}>
            {starting && <Loader2 className="animate-spin" aria-hidden="true" />}
            {t("rebuild.action")}
          </Button>
        </div>
      )}
    </div>
  )
}
