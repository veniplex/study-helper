import type { ChunkLocator } from "@/lib/model"
import type { LlmUsage } from "@/lib/llm/types"

/** A leaf chunk as the F02/F03 functions see it. Structurally a `CourseChunk` without the index. */
export type PromptChunk = {
  /** The real chunk id (`material_chunk.id`). */
  id: string
  text: string
  materialId: string
  materialName: string
  locator: ChunkLocator | null
  headingPath: string[] | null
}

/**
 * What every knowledge function receives besides its input: who and which
 * course (for budgets and the usage ledger), the job it runs in, and two hooks
 * the job runner provides. Both are optional so functions run without a job.
 */
export type FunctionContext = {
  userId: string
  moduleId?: string | null
  jobId?: string | null
  /** Called after every model call (also failed ones) so the job can book the tokens. */
  onUsage?: (usage: LlmUsage, model?: string) => void | Promise<void>
  /** Throws when the job was canceled; called between model calls. */
  checkpoint?: () => void | Promise<void>
  /** Language override (ISO code); default: the material's language. */
  language?: string
}
