import { and, asc, desc, eq, sql } from "drizzle-orm"
import { db } from "@/db"
import { material, materialFolder, outlineTopic } from "@/db/schema"
import { isAiAvailable } from "@/lib/ai/registry"
import { requireSession } from "@/lib/auth/session"
import { findPendingMaterialIds } from "@/lib/ingest/reingest"
import { listStreamJobs } from "@/lib/jobs/ai-job-queries"
import { getSetting } from "@/lib/settings"
import { ownModule } from "@/lib/studies/access"
import { MaterialsBrowser } from "@/components/materials/materials-browser"
import { pickJob } from "@/components/knowledge/job-text"

export default async function ModuleMaterialsPage({
  params,
}: {
  params: Promise<{ programId: string; moduleId: string }>
}) {
  const { programId, moduleId } = await params
  const session = await requireSession()
  const userId = session.user.id
  const mod = await ownModule(moduleId, userId)

  const [materials, folders, ai, aiAvailable, topicCount, stale, jobs] = await Promise.all([
    db.query.material.findMany({
      where: and(eq(material.userId, userId), eq(material.moduleId, moduleId)),
      orderBy: [desc(material.createdAt)],
    }),
    db.query.materialFolder.findMany({
      where: and(eq(materialFolder.userId, userId), eq(materialFolder.moduleId, moduleId)),
      orderBy: [asc(materialFolder.name)],
    }),
    getSetting("ai"),
    isAiAvailable(),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(outlineTopic)
      .where(
        and(
          eq(outlineTopic.userId, userId),
          eq(outlineTopic.moduleId, moduleId),
          eq(outlineTopic.learnerState, "active")
        )
      ),
    findPendingMaterialIds({ userId, moduleId }),
    listStreamJobs(userId, { moduleId }),
  ])

  return (
    <MaterialsBrowser
      moduleId={mod.id}
      basePath={`/studies/${programId}/${moduleId}`}
      indexingEnabled={Boolean(ai?.defaultEmbeddingModel)}
      aiAvailable={aiAvailable}
      hasTopics={(topicCount[0]?.n ?? 0) > 0}
      staleReferences={stale.length}
      initialRefJob={pickJob(jobs, { functions: ["F01"] })}
      materials={materials.map((m) => ({
        id: m.id,
        kind: m.kind,
        name: m.name,
        url: m.url,
        mimeType: m.mimeType,
        sizeBytes: m.sizeBytes,
        folderId: m.folderId,
        createdAt: m.createdAt.toISOString(),
        extractionStatus: m.extractionStatus,
        extractionError: m.extractionError,
        chunksTotal: m.chunksTotal,
        chunksEmbedded: m.chunksEmbedded,
      }))}
      folders={folders.map((f) => ({ id: f.id, parentId: f.parentId, name: f.name }))}
    />
  )
}
