import { and, eq, sql } from "drizzle-orm"
import { getTranslations } from "next-intl/server"
import { db } from "@/db"
import { material } from "@/db/schema"
import { requireSession } from "@/lib/auth/session"
import { isAiAvailable } from "@/lib/ai/registry"
import { listStreamJobs } from "@/lib/jobs/ai-job-queries"
import { getTopicMap } from "@/lib/knowledge/queries"
import { getCourseReadiness, getTopicReadiness } from "@/lib/practice/readiness-server"
import { ownModule } from "@/lib/studies/access"
import { Link } from "@/i18n/navigation"
import {
  BentoGrid,
  Tile,
  TileEyebrow,
  TileMeta,
  TileValue,
  buttonVariants,
} from "@/components/bento"
import { TopicBuildPanel } from "@/components/knowledge/topic-build-panel"
import {
  TopicMapView,
  type TopicRowData,
  type TopicStateName,
} from "@/components/knowledge/topic-map-view"
import { pickJob } from "@/components/knowledge/job-text"
import { totalEffortMinutes, weakestTopic } from "@/components/knowledge/topic-tree"
import { cn } from "@/lib/utils"

export default async function ModuleTopicsPage({
  params,
}: {
  params: Promise<{ programId: string; moduleId: string }>
}) {
  const { programId, moduleId } = await params
  const session = await requireSession()
  const userId = session.user.id
  await ownModule(moduleId, userId)
  const t = await getTranslations("topics")
  const basePath = `/studies/${programId}/${moduleId}`

  const [map, readiness, aiAvailable, jobs, materialStates] = await Promise.all([
    getTopicMap(userId, moduleId),
    getCourseReadiness(userId, moduleId),
    isAiAvailable(),
    listStreamJobs(userId, { moduleId }),
    db
      .select({ status: material.extractionStatus, n: sql<number>`count(*)::int` })
      .from(material)
      .where(
        and(eq(material.userId, userId), eq(material.moduleId, moduleId), eq(material.kind, "file"))
      )
      .groupBy(material.extractionStatus),
  ])
  const perTopic = await Promise.all(map.topics.map((topic) => getTopicReadiness(userId, topic.id)))
  const readyMaterials = materialStates
    .filter((m) => m.status === "ready")
    .reduce((sum, m) => sum + m.n, 0)
  const processingMaterials = materialStates
    .filter((m) => ["pending", "extracting", "embedding", "summarizing"].includes(m.status))
    .reduce((sum, m) => sum + m.n, 0)
  const initialJob = pickJob(jobs, { functions: ["F02", "F03", "F04"] })

  const titles = new Map(map.topics.map((topic) => [topic.id, topic.title]))
  const rows: TopicRowData[] = map.topics.map((topic, i) => ({
    id: topic.id,
    parentId: topic.parentId,
    title: topic.title,
    summary: topic.summary,
    thin: topic.thin,
    relevant: topic.learnerState !== "not_relevant",
    edited: topic.edited.length > 0,
    state: (perTopic[i]?.status ?? "new") as TopicStateName,
    elementCount: topic.elements.total,
    minutes: totalEffortMinutes(topic.effort),
    after: topic.prerequisites
      .map((id) => titles.get(id))
      .filter((name): name is string => Boolean(name)),
  }))

  const weakestId = weakestTopic(
    map.topics.map((topic, i) => ({
      id: topic.id,
      readiness: perTopic[i]?.readiness ?? null,
      elements: topic.elements.total,
      thin: topic.thin,
      relevant: topic.learnerState !== "not_relevant",
    }))
  )

  const memory =
    readiness?.source === "memory" && readiness.summary.readiness != null ? readiness.summary : null
  const percent = memory ? Math.round(memory.readiness! * 100) : null
  const elementTotal = map.topics.reduce((sum, topic) => sum + topic.elements.total, 0)
  const hasTopics = map.topics.length > 0

  return (
    <div className="flex flex-col gap-4">
      {hasTopics && (
        <BentoGrid>
          <Tile tone="inverse" span={4} className="justify-between gap-3">
            <TileEyebrow>{t("hero.eyebrow")}</TileEyebrow>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <TileValue xl>
                {percent != null ? (
                  `${percent}%`
                ) : (
                  <>
                    <span aria-hidden="true">{"–"}</span>
                    <span className="sr-only">{t("hero.none")}</span>
                  </>
                )}
              </TileValue>
              {memory && <span className="bp-tile__title">{t(`state.${memory.status}`)}</span>}
            </div>
            <TileMeta>
              {percent != null
                ? t("hero.summary", { topics: map.topics.length })
                : t("hero.noneText")}
            </TileMeta>
            <div>
              {weakestId ? (
                <Link
                  href={`${basePath}/topics/${weakestId}`}
                  className={cn(buttonVariants({ variant: "accent" }), "no-underline")}
                >
                  {t("hero.practise")}
                </Link>
              ) : (
                <Link
                  href={`${basePath}/materials`}
                  className={cn(buttonVariants({ variant: "accent" }), "no-underline")}
                >
                  {t("hero.openTopics")}
                </Link>
              )}
            </div>
          </Tile>
          <Tile span={2} className="justify-between gap-2">
            <TileEyebrow>{t("stat.eyebrow")}</TileEyebrow>
            <TileValue>{map.topics.length}</TileValue>
            <TileMeta>
              {t("stat.thin", { count: map.thinCount })}
              <br />
              {t("stat.elements", { count: elementTotal })}
            </TileMeta>
          </Tile>
        </BentoGrid>
      )}

      <TopicBuildPanel
        moduleId={moduleId}
        basePath={basePath}
        hasTopics={hasTopics}
        readyMaterials={readyMaterials}
        processingMaterials={processingMaterials}
        aiAvailable={aiAvailable}
        isAdmin={session.user.role === "admin"}
        initialJob={initialJob}
      />

      {hasTopics && (
        <section className="flex flex-col gap-2" aria-labelledby="topics-heading">
          <h2 id="topics-heading" className="bp-title-md m-0">
            {t("title")}
          </h2>
          <TopicMapView moduleId={moduleId} basePath={basePath} topics={rows} />
        </section>
      )}
    </div>
  )
}
