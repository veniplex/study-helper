import type { GatewayError } from "./types"

type ErrorLike = {
  name?: string
  message?: string
  statusCode?: number
  status?: number
  responseHeaders?: Record<string, string>
  lastError?: unknown
  cause?: unknown
  finishReason?: string
}

/**
 * Maps whatever the provider layer threw to a typed gateway error. Duck-typed on
 * purpose (APICallError / RetryError / fetch errors / plain Errors) so it never
 * depends on SDK classes.
 */
export function classifyError(error: unknown): GatewayError {
  const chain: ErrorLike[] = []
  let current: unknown = error
  for (let i = 0; i < 4 && current && typeof current === "object"; i++) {
    chain.push(current as ErrorLike)
    const e = current as ErrorLike
    current = e.lastError ?? e.cause
  }
  const message = (chain[0]?.message ?? (typeof error === "string" ? error : "AI request failed")).slice(0, 300)
  const status = chain.map((e) => e.statusCode ?? e.status).find((s) => typeof s === "number")

  if (status === 429) {
    const header = chain.map((e) => e.responseHeaders?.["retry-after"]).find(Boolean)
    const seconds = header ? Number(header) : NaN
    return {
      kind: "rate_limited",
      message,
      ...(Number.isFinite(seconds) ? { retryAfterMs: Math.round(seconds * 1000) } : {}),
    }
  }
  if (
    chain.some((e) => e.finishReason === "content-filter") ||
    /content[ _-]?(filter|policy)|safety|refus|not allowed to (answer|respond)/i.test(message)
  ) {
    return { kind: "refused", message }
  }
  if (chain.some((e) => e.name === "AbortError")) {
    return { kind: "unavailable", message, reason: "aborted" }
  }
  return { kind: "unavailable", message, ...(status ? { reason: `http_${status}` } : {}) }
}
