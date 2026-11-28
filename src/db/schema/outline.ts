import {
  type AnyPgColumn,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import { relations } from "drizzle-orm"
import type { TopicEditField, TopicLearnerState, TopicStatus } from "@/lib/model"
import { user } from "./auth"
import { studyModule } from "./studies"
import { materialChunk } from "./material-chunks"

export type OutlineStatus = "idle" | "building" | "ready" | "failed"

/**
 * One row per module tracking its topic outline: the current version and a
 * fingerprint over the module's material set, so the (expensive) outline is
 * only rebuilt when the materials actually changed — new requests reuse it.
 */
export const moduleOutline = pgTable("module_outline", {
  moduleId: text("module_id")
    .primaryKey()
    .references(() => studyModule.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(0),
  /** Hash over the module's ready materials (content hashes) at build time. */
  fingerprint: text("fingerprint"),
  status: text("status").$type<OutlineStatus>().notNull().default("idle"),
  topicCount: integer("topic_count").notNull().default(0),
  error: text("error"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})

/**
 * A topic in a module's outline — the unit of coverage-driven generation. The
 * whole material corpus is distilled into these topics so generation can iterate
 * over ALL of them (complete coverage) instead of a single top-k retrieval.
 */
export const outlineTopic = pgTable(
  "outline_topic",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    moduleId: text("module_id")
      .notNull()
      .references(() => studyModule.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Outline version this topic belongs to. */
    version: integer("version").notNull(),
    /** Optional parent topic (for subtopics). */
    parentId: text("parent_id").references((): AnyPgColumn => outlineTopic.id, {
      onDelete: "cascade",
    }),
    title: text("title").notNull(),
    /** Normalized title, used to carry topic identity across rebuilds (reuse). */
    titleKey: text("title_key").notNull(),
    summary: text("summary"),
    /** Ids of the materials that back this topic (for grounding retrieval). */
    sourceMaterialIds: jsonb("source_material_ids").$type<string[]>().notNull().default([]),
    /** Relative importance / share of the corpus (1–10). */
    weight: integer("weight").notNull().default(5),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Ids of topics (same module and version) to learn first (F02). */
    prerequisites: jsonb("prerequisites").$type<string[]>().notNull().default([]),
    /** F19 effort estimate in minutes per phase; null = not estimated yet.
     *  Columns rather than json so the plan can SUM them per module in SQL. */
    effortLearnMin: integer("effort_learn_min"),
    effortConsolidateMin: integer("effort_consolidate_min"),
    effortSimulateMin: integer("effort_simulate_min"),
    /** `thin` = not enough material (F02 asks for more instead of inventing). */
    status: text("status").$type<TopicStatus>().notNull().default("ok"),
    /**
     * Normalised title as F02 first produced it. A learner rename changes
     * `title_key` but not this, so the next rebuild still recognises the topic
     * (and keeps the learner's title). Null on topics created before 2.0.
     */
    originKey: text("origin_key"),
    /** What the learner did: active, not_relevant, or deleted (tombstone). */
    learnerState: text("learner_state").$type<TopicLearnerState>().notNull().default("active"),
    /** Attributes the learner changed by hand; a rebuild leaves these alone. */
    edited: jsonb("edited").$type<TopicEditField[]>().notNull().default([]),
    /** Set on a tombstone left by a merge: the topic this one was merged into. */
    mergedIntoId: text("merged_into_id").references((): AnyPgColumn => outlineTopic.id, {
      onDelete: "set null",
    }),
    /** Hash of the chunks + prompt version F03 last ran with; equal = nothing to redo. */
    elementsFingerprint: text("elements_fingerprint"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("outline_topic_module_idx").on(t.moduleId),
    index("outline_topic_module_version_idx").on(t.moduleId, t.version),
    index("outline_topic_merged_into_idx").on(t.mergedIntoId),
  ]
)

/**
 * The chunks a topic relies on (F02 output). Cascades from both sides: a
 * re-ingested material gets new chunk ids, so its links go with the old rows and
 * the next topic-map build recreates them. `position` is the reading order of
 * the topic's chunks (material order, then chunk index).
 */
export const topicChunk = pgTable(
  "topic_chunk",
  {
    topicId: text("topic_id")
      .notNull()
      .references(() => outlineTopic.id, { onDelete: "cascade" }),
    chunkId: text("chunk_id")
      .notNull()
      .references(() => materialChunk.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.topicId, t.chunkId] }),
    index("topic_chunk_chunk_idx").on(t.chunkId),
  ]
)

export const moduleOutlineRelations = relations(moduleOutline, ({ one }) => ({
  module: one(studyModule, {
    fields: [moduleOutline.moduleId],
    references: [studyModule.id],
  }),
}))

export const outlineTopicRelations = relations(outlineTopic, ({ one, many }) => ({
  module: one(studyModule, {
    fields: [outlineTopic.moduleId],
    references: [studyModule.id],
  }),
  chunks: many(topicChunk),
}))

export const topicChunkRelations = relations(topicChunk, ({ one }) => ({
  topic: one(outlineTopic, { fields: [topicChunk.topicId], references: [outlineTopic.id] }),
  chunk: one(materialChunk, { fields: [topicChunk.chunkId], references: [materialChunk.id] }),
}))
