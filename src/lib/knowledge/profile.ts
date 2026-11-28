import "server-only"
import { and, asc, eq, isNotNull } from "drizzle-orm"
import { db } from "@/db"
import { moduleGoal, studyModule } from "@/db/schema"
import { detectCourseProfile } from "@/lib/llm/functions/detect-course-profile"
import type { GatewayError } from "@/lib/llm/types"
import type { CourseProfile } from "@/lib/model"
import { countCourseChunks, sampleCourseChunks } from "@/lib/retrieval"
import type { FunctionContext } from "./types"

/** Chunks F04 looks at; spread over the whole course, not the first pages. */
export const PROFILE_SAMPLE_CHUNKS = 30

export type ProfileResult = {
  profile: CourseProfile
  language: string
  /** `module.language` was written (it was empty, or an earlier detection the learner never edited). */
  languageUpdated: boolean
}

/**
 * Wiring of F04 (concept 4.1): detect or refresh the course profile from a
 * sample of the course's chunks and store it in `module.profile` and
 * `module.language`.
 *
 * Learner edits are never overwritten:
 * - profile keys listed in `profile.userEdited` keep the learner's value
 *   (`detectCourseProfile` merges them),
 * - `module.language` is only written when it is empty, or when it came from an
 *   earlier detection (the profile has `detectedAt`) and `language` is not in
 *   `userEdited`. A language somebody set before the first detection stays.
 */
export async function runDetectProfile(
  args: { userId: string; moduleId: string },
  ctx: FunctionContext
): Promise<{ ok: true; value: ProfileResult } | { ok: false; error: GatewayError }> {
  const { userId, moduleId } = args
  const row = await db.query.studyModule.findFirst({
    where: eq(studyModule.id, moduleId),
    columns: { profile: true, language: true },
  })
  if (!row) return { ok: false, error: { kind: "invalid_output", reason: "no_course", message: "Course not found." } }

  const counts = await countCourseChunks(userId, moduleId)
  const sample = await sampleCourseChunks(userId, moduleId, PROFILE_SAMPLE_CHUNKS, {
    onlyV2: counts.v2 > 0,
  })
  if (sample.length === 0) {
    return { ok: false, error: { kind: "invalid_output", reason: "no_material", message: "There is no material to analyse yet." } }
  }

  const [goal] = await db
    .select({ format: moduleGoal.format })
    .from(moduleGoal)
    .where(and(eq(moduleGoal.moduleId, moduleId), isNotNull(moduleGoal.format)))
    .orderBy(asc(moduleGoal.createdAt))
    .limit(1)

  const existing = row.profile ?? undefined
  const languageEdited = existing?.userEdited?.includes("language") ?? false
  const out = await detectCourseProfile(
    {
      chunks: sample.map((c) => ({
        id: c.chunkId,
        text: c.text,
        materialId: c.materialId,
        locator: c.locator?.label,
        headingPath: c.headingPath?.join(" > "),
      })),
      learner: {
        examFormat: goal?.format ?? undefined,
        language: languageEdited && row.language ? row.language : undefined,
      },
      existing,
    },
    { userId, moduleId, jobId: ctx.jobId, onUsage: ctx.onUsage }
  )
  if (!out.ok) return { ok: false, error: out.error }

  const { profile, language } = out.envelope.result
  const overwriteLanguage =
    !languageEdited && (!row.language || Boolean(existing?.detectedAt))
  await db
    .update(studyModule)
    .set({ profile, ...(overwriteLanguage ? { language } : {}) })
    .where(eq(studyModule.id, moduleId))
  return { ok: true, value: { profile, language, languageUpdated: overwriteLanguage && row.language !== language } }
}
