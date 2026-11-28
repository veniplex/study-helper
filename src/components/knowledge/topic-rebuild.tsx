"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Banner, Button, buttonVariants } from "@/components/bento"
import { Link, useRouter } from "@/i18n/navigation"
import { rebuildTopicElements } from "@/app/[locale]/(app)/knowledge-actions"
import { cn } from "@/lib/utils"
import { JobProgress } from "./job-progress"

/**
 * "Rebuild elements for this topic": starts F03 for one topic and shows its progress with
 * the shared job panel. Without an AI model it says what is missing instead of failing.
 */
export function TopicRebuild({
  moduleId,
  topicId,
  aiAvailable,
  isAdmin,
}: {
  moduleId: string
  topicId: string
  aiAvailable: boolean
  isAdmin: boolean
}) {
  const t = useTranslations("topics")
  const router = useRouter()
  const [starting, setStarting] = React.useState(false)
  const [jobId, setJobId] = React.useState<string | null>(null)
  const [noModel, setNoModel] = React.useState(!aiAvailable)

  async function start() {
    setStarting(true)
    try {
      const res = await rebuildTopicElements(moduleId, topicId)
      if (!res.ok) {
        if (res.error.kind === "unavailable") setNoModel(true)
        else
          toast.error(
            res.error.kind === "budget_exceeded" ? t("budget.title") : t("errors.generic")
          )
        return
      }
      setJobId(res.jobId)
    } catch {
      toast.error(t("errors.generic"))
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {noModel ? (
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
      ) : (
        <>
          {jobId && (
            <JobProgress
              moduleId={moduleId}
              jobId={jobId}
              functions={["F03"]}
              title={t("detail.rebuildPanel")}
              onRetry={() => start()}
              onSettled={() => router.refresh()}
            />
          )}
          {!jobId && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="bp-text-sm m-0 max-w-prose text-muted-foreground">
                {t("detail.rebuildHint")}
              </p>
              <Button size="sm" variant="outline" onClick={start} disabled={starting}>
                {starting && <Loader2 className="animate-spin" aria-hidden="true" />}
                {t("detail.rebuildElements")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
