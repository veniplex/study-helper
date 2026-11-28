import { lufJsonSchema, PATTERNS, type BlockType, type PatternId, type StepKind } from "@/lib/luf"

/**
 * The JSON Schema of the write call (concept 7.1 stage 4): the LUF schema,
 * restricted to the chosen pattern and to the block types of the validated
 * outline, and without the fields code owns (`id`, `course_id`, `topic_id`,
 * `knowledge_element_ids`, `luf_version`, `language`: set by `normalizeUnit`,
 * never trusted from the model). A smaller schema keeps the prompt small and the
 * structured output cheap; the full `unitSchema` still validates the result.
 */

type Json = Record<string, unknown>

/** Top-level fields code sets; the model neither needs to write nor can influence them. */
export const CODE_OWNED_FIELDS = ["luf_version", "id", "course_id", "topic_id", "knowledge_element_ids", "language"] as const

const asObject = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {})

export function narrowedUnitJsonSchema(opts: { pattern: PatternId; blockTypes: readonly BlockType[] }): Json {
  const full = lufJsonSchema()
  const schema = structuredClone(full) as Json
  delete schema.$schema
  delete schema.$id
  const props = asObject(schema.properties)
  for (const f of CODE_OWNED_FIELDS) delete props[f]
  schema.required = ((schema.required as string[] | undefined) ?? []).filter((r) => !(CODE_OWNED_FIELDS as readonly string[]).includes(r))
  props.pattern = { type: "string", const: opts.pattern }

  const steps = asObject(props.steps)
  const stepItem = asObject(steps.items)
  const stepProps = asObject(stepItem.properties)
  const kinds = [...new Set(PATTERNS[opts.pattern].sequence.map((s) => s.kind))] as StepKind[]
  stepProps.kind = { type: "string", enum: kinds }
  const blocks = asObject(stepProps.blocks)
  const blockItems = asObject(blocks.items)
  const allowed = new Set<string>(opts.blockTypes)
  const variants = (blockItems.oneOf as Json[] | undefined) ?? []
  blockItems.oneOf = variants.filter((v) => {
    const t = asObject(asObject(asObject(v).properties).type).const
    return typeof t === "string" && allowed.has(t)
  })
  return schema
}

/** The block types of the narrowed schema that the unit really offers (for tests and the prompt). */
export function blockTypesInSchema(schema: Json): string[] {
  const steps = asObject(asObject(schema.properties).steps)
  const blocks = asObject(asObject(asObject(asObject(steps.items).properties).blocks).items)
  return ((blocks.oneOf as Json[] | undefined) ?? [])
    .map((v) => asObject(asObject(asObject(v).properties).type).const)
    .filter((t): t is string => typeof t === "string")
}
