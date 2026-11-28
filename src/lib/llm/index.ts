/**
 * LLM gateway — public API. Every new AI function (F01..F20) imports from here.
 * See docs/rework/ai-functions-and-luf-spec.md section 8.3.
 */
export {
  capabilities,
  embed,
  functionAvailability,
  generate,
  speak,
  transcribe,
} from "./gateway"
export type { EmbedResult, SpeakResult, TranscribeResult } from "./gateway"
export { inSmallModelMode, isSmallModelMode, resolveTierModel, resolveTierRef } from "./tiers"
export {
  FUNCTION_REQUIREMENTS,
  hasCapability,
  modelTraits,
  requireCapability,
  withCapability,
} from "./capabilities"
export { cacheKey, gradingCacheKey, setLlmCacheStore, createLruCache, getLlmCacheStore } from "./cache"
export type { LlmCacheStore, CacheEntry } from "./cache"
export { composePrompt, loadPrompt, loadSharedPreamble, renderTemplate, languageRule } from "./prompts"
export { createDataWrapper, wrapChunks, wrapLearnerText } from "./untrusted"
export { buildEnvelope } from "./envelope"
export type { FunctionEnvelope, EnvelopeSource, SelfCheck } from "./envelope"
export { fitChunks, fitChunksForTier } from "./context"
export { checkBudgets } from "./budget"
export { classifyError } from "./errors"
export { extractJson, toJsonSchema, validateAgainst } from "./schema"
export { LlmError, unwrap } from "./types"
export type {
  AudioRef,
  Capabilities,
  Capability,
  GatewayError,
  GatewayErrorKind,
  GenerateFail,
  GenerateOk,
  GenerateRequest,
  GenerateResult,
  ImageRef,
  JsonSchemaObject,
  LlmMessage,
  LlmUsage,
  SchemaInput,
  Tier,
} from "./types"
export { detectCourseProfile } from "./functions/detect-course-profile"
export { buildTopicMap } from "./functions/build-topic-map"
export { extractKnowledgeElements } from "./functions/extract-knowledge-elements"
export { gatewayGroundingChecker, skipGroundingChecker } from "./functions/check-grounding"
export type { GroundingChecker } from "./functions/check-grounding"
export { gradeOpenAnswer, getGradingCapability } from "./functions/grade-open-answer"
export { checkFreeRecall } from "./functions/check-free-recall"
export { explainGap } from "./functions/explain-gap"
export { diagnoseMistakes } from "./functions/diagnose-mistakes"
export { generateRecallCards } from "./functions/generate-recall-cards"
export { generateQuestions } from "./functions/generate-questions"
export { elaborationPrompts } from "./functions/elaboration-prompts"
export { memoryAid } from "./functions/memory-aid"
export { adaptItem } from "./functions/adapt-item"
export { estimateEffort } from "./functions/estimate-effort"
export { generateInsightNarrative, narrativeFromTemplates, INSIGHT_ACTION_VERBS } from "./functions/insight-narrative"
export { stream, estimateInputTokens } from "./stream"
export type { StreamRequest, StreamStart } from "./stream"
