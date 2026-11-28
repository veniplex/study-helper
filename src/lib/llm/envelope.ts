import type { LlmUsage } from "./types"

/** Shared result envelope of every AI function (spec 4.5). */

export type EnvelopeSource = {
  chunk_id: string
  material_id?: string
  locator?: string
}

export type SelfCheck = { grounded: boolean; notes: string }

export type FunctionEnvelope<R> = {
  function: string
  prompt_version: string
  language: string
  result: R
  sources: EnvelopeSource[]
  self_check: SelfCheck
  usage: { input_tokens: number; output_tokens: number; model: string }
}

export function buildEnvelope<R>(parts: {
  functionId: string
  promptVersion: string
  language: string
  result: R
  sources?: EnvelopeSource[]
  selfCheck?: Partial<SelfCheck>
  usage: Pick<LlmUsage, "inputTokens" | "outputTokens">
  model: string
}): FunctionEnvelope<R> {
  const sources = parts.sources ?? []
  return {
    function: parts.functionId,
    prompt_version: parts.promptVersion,
    language: parts.language,
    result: parts.result,
    sources,
    // Without any source a function cannot claim to be grounded (principle 2).
    self_check: {
      grounded: parts.selfCheck?.grounded ?? sources.length > 0,
      notes: parts.selfCheck?.notes ?? "",
    },
    usage: {
      input_tokens: parts.usage.inputTokens,
      output_tokens: parts.usage.outputTokens,
      model: parts.model,
    },
  }
}
