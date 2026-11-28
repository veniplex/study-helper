import "server-only"
import { and, eq, inArray } from "drizzle-orm"
import { aiJob, material } from "@/db/schema"
import { db } from "@/db"

/** Material states in which a worker is expected to be running. */
const IN_FLIGHT = ["pending", "extracting", "embedding"] as const

export const EMBED_DEAD_REASON =
  "Processing did not finish after several attempts (it timed out or the worker stopped). Retry via the material menu."

/**
 * Terminal failure of the embed queue (pg-boss dead letter: retries exhausted or
 * the lease expired every time). A material still in an in-flight state would
 * otherwise show "processing" forever; it ends as `failed` with a readable
 * reason. A material that already failed with its own, more specific error keeps
 * that error.
 */
export async function failStuckMaterial(
  materialId: string,
  reason: string = EMBED_DEAD_REASON
): Promise<void> {
  await db
    .update(material)
    .set({ extractionStatus: "failed", extractionError: reason })
    .where(and(eq(material.id, materialId), inArray(material.extractionStatus, [...IN_FLIGHT])))
}

/**
 * Terminal failure of the summary queue. The material is searchable already
 * (its chunks exist), so it ends as `ready` and only the missing summary is
 * noted; it is never left in "summarizing".
 */
export async function releaseSummarizingMaterial(materialId: string): Promise<void> {
  await db
    .update(material)
    .set({
      extractionStatus: "ready",
      extractionError: "The summary could not be generated after several attempts.",
    })
    .where(and(eq(material.id, materialId), eq(material.extractionStatus, "summarizing")))
}

/** Terminal failure of the re-ingestion queue: the ai_job must not stay running. */
export async function failStuckReingestJob(aiJobId: string): Promise<void> {
  await db
    .update(aiJob)
    .set({
      status: "failed",
      finishedAt: new Date(),
      error:
        "The re-indexing job stopped unexpectedly after several attempts. Start it again to continue where it stopped.",
    })
    .where(and(eq(aiJob.id, aiJobId), inArray(aiJob.status, ["queued", "running"])))
}
