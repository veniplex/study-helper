import { NextResponse } from "next/server"
import type { GatewayError } from "@/lib/llm/types"
import { GradingTargetError } from "./service"

/** HTTP mapping shared by the grading routes: typed gateway errors keep their kind in the body. */
export function gatewayErrorResponse(error: GatewayError): NextResponse {
  const status =
    error.reason === "empty_input"
      ? 422
      : error.reason === "no_elements" || error.reason === "no_course"
        ? 409
        : error.kind === "unavailable"
          ? 503
          : error.kind === "rate_limited" || error.kind === "budget_exceeded"
            ? 429
            : 502
  return NextResponse.json({ error: { kind: error.kind, message: error.message, reason: error.reason ?? null, scope: error.scope ?? null } }, { status })
}

export function targetErrorResponse(error: GradingTargetError): NextResponse {
  const status = error.code === "not_found" ? 404 : error.code === "not_open_block" ? 409 : 422
  return NextResponse.json({ error: error.code }, { status })
}

export const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 })
export const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 })
export const badRequest = (detail?: unknown) => NextResponse.json({ error: "Invalid request", ...(detail ? { detail } : {}) }, { status: 400 })

/** Parses a JSON body; null when it is missing or not JSON. */
export async function readJson(request: Request): Promise<unknown | null> {
  try {
    return await request.json()
  } catch {
    return null
  }
}
