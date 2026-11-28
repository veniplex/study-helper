import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { Link } from "@/i18n/navigation"
import { requireSession } from "@/lib/auth/session"
import { isAiAvailable } from "@/lib/ai/registry"
import { getTopicDetail, topicBelongsToModule } from "@/lib/knowledge/queries"
import { getTopicReadiness } from "@/lib/practice/readiness-server"
import { ownModule } from "@/lib/studies/access"
import { KNOWLEDGE_TYPES } from "@/lib/model"
import { PageHeader } from "@/components/layout/page-header"
import {
  Badge,
  Banner,
  BentoGrid,
  SourcePill,
  Tile,
  TileEyebrow,
  TileMeta,
  TileValue,
  buttonVariants,
} from "@/components/bento"
import { placeText } from "@/components/knowledge/locator-text"
import { TopicItemsSlot } from "@/components/knowledge/topic-items-slot"
import { TopicRebuild } from "@/components/knowledge/topic-rebuild"
import { totalEffortMinutes } from "@/components/knowledge/topic-tree"
import { materialViewerHref, parseLocatorLabel } from "@/components/materials/locator"
import { cn } from "@/lib/utils"

export default async function TopicDetailPage({
  params,
}: {
  params: Promise<{ programId: string; moduleId: string; topicId: string }>
}) {
  const { programId, moduleId, topicId } = await params
  const session = await requireSession()
  const userId = session.user.id
  const mod = await ownModule(moduleId, userId)
  const detail = await getTopicDetail(userId, topicId)
  if (!detail || detail.topic.id !== topicId) notFound()
  // A topic id from another course must not open under this one.
  if (!(await topicBelongsToModule(userId, topicId, moduleId))) notFound()

  const t = await getTranslations("topics")
  const basePath = `/studies/${programId}/${moduleId}`
  const [readiness, aiAvailable] = await Promise.all([
    getTopicReadiness(userId, topicId),
    isAiAvailable(),
  ])
  const { topic, elements } = detail
  const state = readiness?.status ?? "new"
  const percent = readiness?.readiness != null ? Math.round(readiness.readiness * 100) : null
  const minutes = totalEffortMinutes(topic.effort)
  const place = t as unknown as Parameters<typeof placeText>[1]

  const byType = KNOWLEDGE_TYPES.map((type) => ({
    type,
    items: elements.filter((e) => e.type === type),
  })).filter((g) => g.items.length > 0)

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={topic.title}
        eyebrow={mod.name}
        backHref={`${basePath}/topics`}
        backLabel={t("detail.back")}
      />

      <BentoGrid>
        <Tile tone="inverse" span={4} className="justify-between gap-3">
          <TileEyebrow>{t("detail.readiness")}</TileEyebrow>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <TileValue xl>
              {percent != null ? (
                `${percent}%`
              ) : (
                <>
                  <span aria-hidden="true">{"–"}</span>
                  <span className="sr-only">{t("detail.notMeasured")}</span>
                </>
              )}
            </TileValue>
            <span className="bp-tile__title">{t(`state.${state}`)}</span>
          </div>
          <TileMeta>
            {[
              t("detail.elementCount", { count: topic.elements.total }),
              minutes != null ? t("minutes", { count: minutes }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </TileMeta>
        </Tile>
        <Tile span={2} className="gap-2">
          {topic.summary && (
            <>
              <TileEyebrow>{t("detail.summary")}</TileEyebrow>
              <TileMeta>{topic.summary}</TileMeta>
            </>
          )}
          {detail.prerequisiteTopics.length > 0 && (
            <>
              <TileEyebrow>{t("detail.after")}</TileEyebrow>
              <TileMeta>
                {detail.prerequisiteTopics.map((p, i) => (
                  <span key={p.id}>
                    {i > 0 && ", "}
                    <Link href={`${basePath}/topics/${p.id}`}>{p.title}</Link>
                  </span>
                ))}
              </TileMeta>
            </>
          )}
          {!topic.summary && detail.prerequisiteTopics.length === 0 && (
            <TileMeta>{t("detail.details", { count: topic.sources.length })}</TileMeta>
          )}
        </Tile>
      </BentoGrid>

      {topic.thin && (
        <Banner
          tone="warning"
          title={t("detail.thinTitle")}
          action={
            <Link
              href={`${basePath}/materials`}
              className={cn(buttonVariants({ variant: "onTile", size: "sm" }), "no-underline")}
            >
              {t("detail.addMaterial")}
            </Link>
          }
        >
          {t("detail.thinText")}
        </Banner>
      )}

      <TopicItemsSlot userId={userId} topicId={topicId} basePath={basePath} />

      <TopicRebuild
        moduleId={moduleId}
        topicId={topicId}
        aiAvailable={aiAvailable}
        isAdmin={session.user.role === "admin"}
      />

      <section className="flex flex-col gap-4" aria-labelledby="elements-heading">
        <h2 id="elements-heading" className="bp-title-md m-0">
          {t("detail.elementsHeading")}
        </h2>
        {byType.length === 0 ? (
          <div className="bp-list flex flex-col gap-1 py-4">
            <p className="bp-text-md m-0 font-bold">{t("detail.noElementsTitle")}</p>
            <p className="bp-text-sm m-0 text-muted-foreground">{t("detail.noElementsText")}</p>
          </div>
        ) : (
          byType.map(({ type, items }) => (
            <section key={type} className="flex flex-col gap-2" aria-labelledby={`type-${type}`}>
              <h3 id={`type-${type}`} className="bp-text-md m-0 font-bold">
                {t(`knowledgeType.${type}`)}{" "}
                <span className="bp-text-sm font-normal text-muted-foreground">
                  ({items.length})
                </span>
              </h3>
              <ul className="bp-list m-0 list-none">
                {items.map((el) => (
                  <li
                    key={el.id}
                    className="flex flex-col gap-2 border-b border-border py-4 last:border-b-0"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="bp-row__title">{el.title}</span>
                      {!el.verified && (
                        <Badge variant="lemon" title={t("detail.notVerifiedHint")}>
                          {t("detail.notVerified")}
                        </Badge>
                      )}
                    </div>
                    <p className="bp-text-md m-0">{el.statement}</p>
                    {!el.verified && (
                      <p className="bp-text-sm m-0 text-muted-foreground">
                        {t("detail.notVerifiedHint")}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2" aria-label={t("detail.sourcesLabel")}>
                      {el.sources.length === 0 && (
                        <Badge variant="outline">{t("detail.noSources")}</Badge>
                      )}
                      {el.sources.map((s, i) => {
                        const text = placeText(s.locator, place)
                        const name = s.materialName ?? t("detail.noSources")
                        const label = text ? `${name} · ${text}` : name
                        if (!s.materialId)
                          return (
                            <Badge key={i} variant="outline">
                              {label}
                            </Badge>
                          )
                        return (
                          <SourcePill
                            key={i}
                            as={Link}
                            href={materialViewerHref(s.materialId, parseLocatorLabel(s.locator))}
                            className="tap-target relative"
                            title={s.quote ?? undefined}
                            aria-label={t("openSource", { name, place: text ?? name })}
                          >
                            {label}
                          </SourcePill>
                        )
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </section>
    </div>
  )
}
