import {
  type AnyPgColumn,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { relations, sql } from "drizzle-orm"
import type {
  ChunkLocator,
  CognitiveLevel,
  ContentOrigin,
  ContentStatus,
  ItemKind,
  ItemPayload,
  KnowledgeElementDetails,
  KnowledgeElementOrigin,
  KnowledgeType,
  LufDocument,
  SourceOwnerType,
  UnitPattern,
  ValidationRecord,
} from "@/lib/model"
import { user } from "./auth"
import { studyModule } from "./studies"
import { material } from "./materials"
import { materialChunk } from "./material-chunks"
import { outlineTopic } from "./outline"
import { deck, quiz } from "./learning"

/**
 * Dimension-less pgvector column, same scheme as `material_chunk.embedding`:
 * the vector plus the "providerId:modelId" it was made with. Used for the
 * near-duplicate check before promotion (9.1).
 */
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector",
  toDriver: (value) => `[${value.join(",")}]`,
  fromDriver: (value) => JSON.parse(value as string) as number[],
})

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID())

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}

// ---- Figures -------------------------------------------------------------------

/**
 * An image crop from a material (figure and label blocks). Chunks reference
 * figures through `material_chunk.figure_ids`. The file itself lives in the
 * upload storage at `storage_path`; deleting the row does not delete the file.
 */
export const figure = pgTable(
  "figure",
  {
    id: id(),
    materialId: text("material_id")
      .notNull()
      .references(() => material.id, { onDelete: "cascade" }),
    locator: jsonb("locator").$type<ChunkLocator>().notNull(),
    /** Relative path inside the upload storage (like `material.storage_path`). */
    storagePath: text("storage_path").notNull(),
    mimeType: text("mime_type"),
    width: integer("width"),
    height: integer("height"),
    caption: text("caption"),
    /** Alt text for screen readers; F01 writes one, the learner can edit it. */
    alt: text("alt"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("figure_material_idx").on(t.materialId)]
)

// ---- Knowledge elements --------------------------------------------------------

/**
 * One knowledge element (section 3). History hangs off this row — memory
 * state and attempts — so it never cascades from a material or a topic:
 * outline rebuilds delete topics (topic_id → null) and re-chunking deletes
 * chunks (source refs keep a snapshot). `module_id` is null only for legacy
 * elements migrated from decks that had no module.
 */
export const knowledgeElement = pgTable(
  "knowledge_element",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").references(() => studyModule.id, { onDelete: "cascade" }),
    topicId: text("topic_id").references(() => outlineTopic.id, { onDelete: "set null" }),
    type: text("type").$type<KnowledgeType>().notNull(),
    title: text("title").notNull(),
    statement: text("statement").notNull(),
    details: jsonb("details").$type<KnowledgeElementDetails>().notNull().default({}),
    /** Ids of knowledge elements of the same module that should come first. */
    prerequisites: jsonb("prerequisites").$type<string[]>().notNull().default([]),
    /** 1 (easy) – 5 (hard); null = not rated. */
    difficulty: integer("difficulty"),
    status: text("status").$type<ContentStatus>().notNull().default("draft"),
    origin: text("origin").$type<KnowledgeElementOrigin>().notNull(),
    /** "Fxx@version" of the prompt that produced it; null for legacy/manual. */
    promptVersion: text("prompt_version"),
    /** `legacyRef()` of the 1.x row this was migrated from (idempotent migration). */
    legacyRef: text("legacy_ref"),
    embedding: vector("embedding"),
    embeddingModel: text("embedding_model"),
    ...timestamps,
  },
  (t) => [
    index("knowledge_element_user_idx").on(t.userId),
    index("knowledge_element_module_status_idx").on(t.moduleId, t.status),
    index("knowledge_element_topic_idx").on(t.topicId),
    uniqueIndex("knowledge_element_legacy_ref_uq")
      .on(t.legacyRef)
      .where(sql`${t.legacyRef} IS NOT NULL`),
  ]
)

// ---- Items (cards and questions) -------------------------------------------------

/**
 * A card or question (8.1). Decks and quizzes stay as user-visible groupings:
 * deleting one deletes its items, as deleting a deck deleted its cards in
 * 1.x. Learning history is per knowledge element (memory_state) and per user
 * (attempt), so it survives the item.
 */
export const item = pgTable(
  "item",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").references(() => studyModule.id, { onDelete: "cascade" }),
    deckId: text("deck_id").references(() => deck.id, { onDelete: "cascade" }),
    quizId: text("quiz_id").references(() => quiz.id, { onDelete: "cascade" }),
    /** F12 variants point at the item they were adapted from. */
    parentItemId: text("parent_item_id").references((): AnyPgColumn => item.id, {
      onDelete: "set null",
    }),
    kind: text("kind").$type<ItemKind>().notNull(),
    payload: jsonb("payload").$type<ItemPayload>().notNull(),
    level: text("level").$type<CognitiveLevel>().notNull().default("recall"),
    status: text("status").$type<ContentStatus>().notNull().default("draft"),
    origin: text("origin").$type<ContentOrigin>().notNull(),
    promptVersion: text("prompt_version"),
    /** Validators' record (7.2); required before a generated item is `ready`. */
    validation: jsonb("validation").$type<ValidationRecord>(),
    sortOrder: integer("sort_order").notNull().default(0),
    legacyRef: text("legacy_ref"),
    embedding: vector("embedding"),
    embeddingModel: text("embedding_model"),
    ...timestamps,
  },
  (t) => [
    index("item_user_idx").on(t.userId),
    index("item_module_status_idx").on(t.moduleId, t.status),
    index("item_deck_idx").on(t.deckId),
    index("item_quiz_idx").on(t.quizId),
    index("item_parent_idx").on(t.parentItemId),
    uniqueIndex("item_legacy_ref_uq")
      .on(t.legacyRef)
      .where(sql`${t.legacyRef} IS NOT NULL`),
  ]
)

// ---- Units -----------------------------------------------------------------------

/** A generated LUF learning unit (sections 5–7). Visible only when `ready`. */
export const unit = pgTable(
  "unit",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id")
      .notNull()
      .references(() => studyModule.id, { onDelete: "cascade" }),
    topicId: text("topic_id").references(() => outlineTopic.id, { onDelete: "set null" }),
    pattern: text("pattern").$type<UnitPattern>().notNull(),
    title: text("title"),
    /** The LUF document; null while the generation job is still planning. */
    luf: jsonb("luf").$type<LufDocument>(),
    lufVersion: text("luf_version"),
    status: text("status").$type<ContentStatus>().notNull().default("draft"),
    validation: jsonb("validation").$type<ValidationRecord>(),
    promptVersion: text("prompt_version"),
    /** Block the generator would have needed (6.6) — backlog for new block types. */
    unmetNeed: text("unmet_need"),
    estimatedMinutes: integer("estimated_minutes"),
    language: text("language"),
    ...timestamps,
  },
  (t) => [
    index("unit_user_idx").on(t.userId),
    index("unit_module_status_idx").on(t.moduleId, t.status),
    index("unit_topic_idx").on(t.topicId),
  ]
)

// ---- Practice → knowledge element links ------------------------------------------

/**
 * Links an item, or a unit / one of its blocks, to the knowledge elements it
 * practises (8.1 `item_element`). Exactly one of item_id / unit_id is set;
 * block_id is only meaningful with unit_id (null = the unit as a whole).
 */
export const itemElement = pgTable(
  "item_element",
  {
    id: id(),
    itemId: text("item_id").references(() => item.id, { onDelete: "cascade" }),
    unitId: text("unit_id").references(() => unit.id, { onDelete: "cascade" }),
    blockId: text("block_id"),
    knowledgeElementId: text("knowledge_element_id")
      .notNull()
      .references(() => knowledgeElement.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("item_element_item_ke_uq").on(t.itemId, t.knowledgeElementId),
    // COALESCE folds the unit-level link (block_id null) into one key, as in
    // material_folder_sibling_uniq.
    uniqueIndex("item_element_unit_block_ke_uq").on(
      t.unitId,
      sql`COALESCE(${t.blockId}, '')`,
      t.knowledgeElementId
    ),
    index("item_element_ke_idx").on(t.knowledgeElementId),
    check("item_element_owner_chk", sql`(${t.itemId} IS NULL) <> (${t.unitId} IS NULL)`),
    check("item_element_block_chk", sql`${t.blockId} IS NULL OR ${t.unitId} IS NOT NULL`),
  ]
)

// ---- Grounding -------------------------------------------------------------------

/**
 * Grounding of a generated object (principle 2). Polymorphic owner; rows go
 * with the module / user, and code that hard-deletes a single owner removes
 * its refs (see `deleteSourceRefs` in src/db/polymorphic.ts). The chunk may
 * be regenerated or the material deleted: chunk_id / material_id then become
 * null and the snapshot (`locator`, `material_name`, `quote`) still renders
 * the pill and lets a re-link job find the new chunk.
 */
export const sourceRef = pgTable(
  "source_ref",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").references(() => studyModule.id, { onDelete: "cascade" }),
    ownerType: text("owner_type").$type<SourceOwnerType>().notNull(),
    ownerId: text("owner_id").notNull(),
    /** For unit-owned refs: the block that states the content (null = whole unit). */
    blockId: text("block_id"),
    chunkId: text("chunk_id").references(() => materialChunk.id, { onDelete: "set null" }),
    materialId: text("material_id").references(() => material.id, { onDelete: "set null" }),
    locator: jsonb("locator").$type<ChunkLocator>(),
    materialName: text("material_name"),
    /** Short excerpt of the cited chunk text, for re-linking after re-chunking. */
    quote: text("quote"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("source_ref_owner_idx").on(t.ownerType, t.ownerId),
    index("source_ref_chunk_idx").on(t.chunkId),
    index("source_ref_material_idx").on(t.materialId),
    index("source_ref_module_idx").on(t.moduleId),
    index("source_ref_user_idx").on(t.userId),
  ]
)

// ---- Relations -------------------------------------------------------------------

export const figureRelations = relations(figure, ({ one }) => ({
  material: one(material, { fields: [figure.materialId], references: [material.id] }),
}))

export const knowledgeElementRelations = relations(knowledgeElement, ({ one, many }) => ({
  module: one(studyModule, {
    fields: [knowledgeElement.moduleId],
    references: [studyModule.id],
  }),
  topic: one(outlineTopic, {
    fields: [knowledgeElement.topicId],
    references: [outlineTopic.id],
  }),
  links: many(itemElement),
}))

export const itemRelations = relations(item, ({ one, many }) => ({
  module: one(studyModule, { fields: [item.moduleId], references: [studyModule.id] }),
  deck: one(deck, { fields: [item.deckId], references: [deck.id] }),
  quiz: one(quiz, { fields: [item.quizId], references: [quiz.id] }),
  parent: one(item, {
    fields: [item.parentItemId],
    references: [item.id],
    relationName: "itemVariants",
  }),
  variants: many(item, { relationName: "itemVariants" }),
  elements: many(itemElement),
}))

export const unitRelations = relations(unit, ({ one, many }) => ({
  module: one(studyModule, { fields: [unit.moduleId], references: [studyModule.id] }),
  topic: one(outlineTopic, { fields: [unit.topicId], references: [outlineTopic.id] }),
  elements: many(itemElement),
}))

export const itemElementRelations = relations(itemElement, ({ one }) => ({
  item: one(item, { fields: [itemElement.itemId], references: [item.id] }),
  unit: one(unit, { fields: [itemElement.unitId], references: [unit.id] }),
  knowledgeElement: one(knowledgeElement, {
    fields: [itemElement.knowledgeElementId],
    references: [knowledgeElement.id],
  }),
}))

export const sourceRefRelations = relations(sourceRef, ({ one }) => ({
  chunk: one(materialChunk, { fields: [sourceRef.chunkId], references: [materialChunk.id] }),
  material: one(material, { fields: [sourceRef.materialId], references: [material.id] }),
  module: one(studyModule, { fields: [sourceRef.moduleId], references: [studyModule.id] }),
}))
