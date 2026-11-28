import { z } from "zod"
import type { JsonSchemaObject, SchemaInput } from "./types"

export function isZodSchema<T>(schema: SchemaInput<T>): schema is z.ZodType<T> {
  return typeof (schema as { safeParse?: unknown }).safeParse === "function"
}

/** The JSON Schema of a schema input (zod 4 converts natively). */
export function toJsonSchema(schema: SchemaInput): JsonSchemaObject {
  if (isZodSchema(schema)) {
    const converted = { ...(z.toJSONSchema(schema) as JsonSchemaObject) }
    delete converted.$schema
    return converted
  }
  return schema
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; issues: string[] }

export function validateAgainst<T>(schema: SchemaInput<T>, value: unknown): ValidationResult<T> {
  if (isZodSchema(schema)) {
    const parsed = schema.safeParse(value)
    if (parsed.success) return { ok: true, value: parsed.data }
    return {
      ok: false,
      issues: parsed.error.issues
        .slice(0, 20)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    }
  }
  const issues: string[] = []
  validateJsonSchema(schema, value, "(root)", issues)
  return issues.length === 0
    ? { ok: true, value: value as T }
    : { ok: false, issues: issues.slice(0, 20) }
}

/**
 * Extracts JSON from model text: tolerates a markdown fence and prose around a
 * single top-level object/array. Returns undefined when nothing parses.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidates = [trimmed, fenced?.[1]?.trim()].filter((c): c is string => Boolean(c))
  const firstOpen = trimmed.search(/[{[]/)
  if (firstOpen >= 0) {
    const closer = trimmed[firstOpen] === "{" ? "}" : "]"
    const last = trimmed.lastIndexOf(closer)
    if (last > firstOpen) candidates.push(trimmed.slice(firstOpen, last + 1))
  }
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      // try the next candidate
    }
  }
  return undefined
}

// ---- Minimal JSON Schema validator (draft-07 subset used for plain schemas) --

type Json = Record<string, unknown>

function typeOf(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number"
  return typeof value
}

function matchesType(expected: string, value: unknown): boolean {
  const actual = typeOf(value)
  return actual === expected || (expected === "number" && actual === "integer")
}

function validateJsonSchema(schema: Json, value: unknown, path: string, issues: string[]): void {
  if (!schema || typeof schema !== "object") return
  const alternatives = (schema.anyOf ?? schema.oneOf) as Json[] | undefined
  if (Array.isArray(alternatives)) {
    const ok = alternatives.some((o) => {
      const sub: string[] = []
      validateJsonSchema(o, value, path, sub)
      return sub.length === 0
    })
    if (!ok) issues.push(`${path}: does not match any allowed shape`)
    return
  }
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    issues.push(`${path}: must equal ${JSON.stringify(schema.const)}`)
    return
  }
  if (
    Array.isArray(schema.enum) &&
    !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))
  ) {
    issues.push(`${path}: must be one of ${JSON.stringify(schema.enum)}`)
    return
  }
  const types =
    schema.type === undefined ? [] : ([] as string[]).concat(schema.type as string | string[])
  if (types.length > 0 && !types.some((t) => matchesType(t, value))) {
    issues.push(`${path}: expected ${types.join(" | ")}, got ${typeOf(value)}`)
    return
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      issues.push(`${path}: shorter than ${schema.minLength}`)
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      issues.push(`${path}: longer than ${schema.maxLength}`)
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value))
      issues.push(`${path}: does not match pattern`)
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum)
      issues.push(`${path}: below ${schema.minimum}`)
    if (typeof schema.maximum === "number" && value > schema.maximum)
      issues.push(`${path}: above ${schema.maximum}`)
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      issues.push(`${path}: fewer than ${schema.minItems} items`)
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      issues.push(`${path}: more than ${schema.maxItems} items`)
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      value.forEach((item, i) =>
        validateJsonSchema(schema.items as Json, item, `${path}[${i}]`, issues)
      )
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Json
    const props = (schema.properties ?? {}) as Record<string, Json>
    for (const key of (schema.required as string[] | undefined) ?? []) {
      if (!(key in obj)) issues.push(`${path}.${key}: required`)
    }
    for (const [key, sub] of Object.entries(props)) {
      if (key in obj) validateJsonSchema(sub, obj[key], `${path}.${key}`, issues)
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) issues.push(`${path}.${key}: unexpected property`)
      }
    }
  }
}
