"use server"

/**
 * Server actions of the check-and-coach package (F13-F15, F18). Thin wrappers
 * over `src/lib/grading`; the routes under `/api` expose the same services.
 * Every action is owner-scoped through the session; typed model failures come
 * back as `{ ok: false, error }` instead of throwing, so the UI can fall back
 * (self-grade, "AI unavailable").
 */
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { requireSession } from "@/lib/auth/session"
import { runExplain } from "@/lib/grading/explain"
import { GradingTargetError, gradeInlineOrJob } from "@/lib/grading/service"
import { diagnoseTopic, listMistakes } from "@/lib/grading/mistakes"
import { runRecall } from "@/lib/grading/recall"
import { getGradingCapability as loadGradingCapability } from "@/lib/llm/functions/grade-open-answer"

/** Can open answers be graded by a model right now? `self_grade` = show the rubric (small-model mode, no model, budget used). */
export async function getGradingCapability() {
  const session = await requireSession()
  const cap = await loadGradingCapability(session.user.id)
  return cap.mode === "ai" ? { mode: "ai" as const } : { mode: "self_grade" as const, reason: cap.reason }
}

const gradeSchema = z.object({ attemptId: z.string().min(1).max(100), force: z.boolean().optional(), async: z.boolean().optional() })

/** Grades or re-grades one stored open attempt (same as `POST /api/attempts/[id]/grade`). */
export async function gradeAttemptAction(input: unknown) {
  const session = await requireSession()
  const data = gradeSchema.parse(input)
  try {
    const out = await gradeInlineOrJob(session.user.id, data.attemptId, { force: data.force, ...(data.async ? { timeoutMs: 0 } : {}) })
    revalidatePath("/")
    return { ok: true as const, ...out }
  } catch (error) {
    if (error instanceof GradingTargetError) return { ok: false as const, error: error.code }
    throw error
  }
}

const textSchema = z.object({ id: z.string().min(1).max(100), text: z.string().min(1).max(8_000), clientId: z.uuid().optional() })

/** F15 (same as `POST /api/explain`). */
export async function explainElementAction(input: unknown) {
  const session = await requireSession()
  const data = textSchema.parse(input)
  const run = await runExplain(session.user.id, data.id, data.text, { clientId: data.clientId })
  if (!run) return { ok: false as const, error: "not_found" as const }
  revalidatePath("/")
  return { ok: true as const, ...run }
}

/** F14 (same as `POST /api/recall`). */
export async function recallTopicAction(input: unknown) {
  const session = await requireSession()
  const data = textSchema.parse(input)
  const run = await runRecall(session.user.id, data.id, data.text, { clientId: data.clientId })
  if (!run) return { ok: false as const, error: "not_found" as const }
  revalidatePath("/")
  return { ok: true as const, ...run }
}

/**
 * F18: diagnoses the recent wrong attempts of a topic and stores the diagnosis.
 * Returns the misconceptions and, for the top cause only, the remedial request the
 * caller hands to the item generators. `force` re-runs a diagnosis that is current.
 */
export async function diagnoseMistakesAction(input: unknown) {
  const session = await requireSession()
  const data = z.object({ topicId: z.string().min(1).max(100), force: z.boolean().optional() }).parse(input)
  const out = await diagnoseTopic(session.user.id, data.topicId, { force: data.force })
  if (!out) return { ok: false as const, error: "not_found" as const }
  if (out.ok) revalidatePath("/")
  return out
}

/** The mistake list: wrong attempts grouped by misconception, with block, answer and sources. */
export async function getMistakeList(input: unknown) {
  const session = await requireSession()
  const data = z
    .object({ topicId: z.string().min(1).max(100).optional(), moduleId: z.string().min(1).max(100).optional(), limit: z.number().int().min(1).max(200).optional() })
    .refine((v) => Boolean(v.topicId) !== Boolean(v.moduleId))
    .parse(input)
  return listMistakes(session.user.id, data.topicId ? { topicId: data.topicId } : { moduleId: data.moduleId! }, { limit: data.limit })
}
