# Data model v2

How the data model of `ai-functions-and-luf-spec.md` (section 8.1, "the concept") is laid onto the 1.x schema. Migration `drizzle/0045_rework_data_model_v2.sql`. Every 1.x feature and table stays; the concept's model is added alongside them.

Code locations:

- Tables: `src/db/schema/knowledge.ts` (figure, knowledge_element, item, unit, item_element, source_ref), `src/db/schema/practice.ts` (memory_state, attempt, grading, mock_exam, feedback_flag, plan_day), `src/db/schema/ai-jobs.ts` (ai_job), plus columns added to existing files.
- Value sets, JSON types and pure mappers: `src/lib/model` (`enums.ts`, `types.ts`, `mappers.ts`). Import from `@/lib/model`; do not redefine these unions anywhere else.
- Cleanup for polymorphic rows: `src/db/polymorphic.ts`.
- Smoke test with the cascade rules: `src/db/data-model-v2.db.test.ts` (`RUN_DB_TESTS=1`).

## Conventions (same as 1.x)

- `text` ids, `crypto.randomUUID()` on the client side; `created_at`/`updated_at` timestamptz with `defaultNow()` (`$onUpdate` for `updated_at`). Append-only tables have only `created_at`.
- Enum-like columns are `text` typed with `.$type<Union>()`, with no pgEnum and no CHECK. The unions come from the `as const` arrays in `src/lib/model/enums.ts`, so validate with them (for example `z.enum(KNOWLEDGE_TYPES)`) before writing. The only CHECKs are structural ones on `item_element`.
- JSON keys inside jsonb are camelCase, like `GoalConfig`. The concept's examples use snake_case. LUF documents are the exception, because they are stored as the LUF spec defines them.
- Embeddings use the existing scheme: a dimensionless `vector` column plus `embedding_model` ("providerId:modelId"). They are on `knowledge_element` and `item` for the near-duplicate check (9.1).
- Every new table carries `user_id → user ON DELETE CASCADE`. Module-scoped tables also carry `module_id → module ON DELETE CASCADE`. These two columns are what make polymorphic rows disappear with their module or user.

## Concept table → actual table

| Concept | Actual | Notes |
|---|---|---|
| `course` | `module` (existing) + `profile jsonb` (`CourseProfile`), `language text` | Not a second table. `profile.exam` is not stored in `profile`: a module can have several exams, so exam data lives on `module_goal`. Ownership is still `module → semester → degree_program.user_id`. |
| `exam` | `module_goal` (existing) + `format text` (`ExamFormat`), `duration_min int` | `due_date` is the date, `weight` is the weight. `question_styles`, `aids_allowed` and F05 point weights go into `config` (`GoalConfig & ExamStyleProfile`, no migration needed). Events and attempts stay as they are. |
| `material` | `material` (existing), unchanged | Keeps the finer `extraction_status`. `toConceptMaterialStatus()` maps it to uploaded, processing, mapped or failed. |
| `chunk` | `material_chunk` + `locator jsonb` (`ChunkLocator`), `heading_path jsonb string[]`, `figure_ids jsonb string[]` | Leaf chunks are `level = 0` (`CHUNK_LEVELS.leaf`, `isLeafChunk()`), and summaries are `level ≥ 1`. Retrieval for grounding and citation must filter `level = 0`. The new columns are null for summary rows and for every chunk created before 2.0. |
| `figure` | `figure` (new) | `storage_path` (the concept's `image_path`, named like `material.storage_path`), `locator`, `caption`, `alt`, size. Deleting a figure row does not delete its file. |
| `topic` | `outline_topic` + `prerequisites jsonb string[]`, `effort_learn_min`, `effort_consolidate_min`, `effort_simulate_min` (int, null = not estimated), `status text` (`ok`/`thin`, default `ok`) | Effort is stored in columns rather than jsonb so the plan can `SUM()` per module. Readiness is **computed, not stored** (see below). Prerequisites are topic ids of the same outline version. |
| `knowledge_element` | `knowledge_element` (new) | Adds `user_id`, `module_id` (nullable, legacy only), `status` (same lifecycle as items), `origin` (generated, legacy or manual), `prompt_version`, `legacy_ref`, embedding. Its sources are in `source_ref` with owner_type `knowledge_element`, not a json column. |
| `item` | `item` (new) | `kind` (card or question), `payload` (`CardPayload` or `QuestionPayload`; a question is one LUF input block), `level`, `status`, `origin` (generated, legacy, anki, manual or original_exam), `prompt_version`, `validation` (`ValidationRecord`), `deck_id`/`quiz_id` groupings, `parent_item_id` (F12 variants), `sort_order`, `legacy_ref`, embedding. |
| `unit` | `unit` (new) | `pattern`, `luf` (`LufDocument`, currently a placeholder alias; the LUF package tightens it), `luf_version`, `status`, `validation`, `prompt_version`, `unmet_need`, `estimated_minutes`, `language`, `topic_id`. |
| `item_element` | `item_element` (new) | One row per (item → element) or (unit [+ block] → element). `block_id` null means the unit as a whole, which replaces the LUF document's `knowledge_element_ids`. CHECKs: exactly one of `item_id`/`unit_id`, and `block_id` only together with `unit_id`. |
| `source_ref` | `source_ref` (new) | Polymorphic owner (`SourceOwnerType`) + `block_id`, `chunk_id → material_chunk SET NULL`, `material_id → material SET NULL`, snapshot columns `locator`, `material_name`, `quote`. |
| `memory_state` | `memory_state` (new) | Unique (user, element). Every FSRS column of `flashcard` with identical names, types and defaults, plus `last_rating` and `introduced_at` (a finished unit moves its topic from Learn to Consolidate). |
| `attempt` | `attempt` (new) | See "Attempts". |
| `grading` | `grading` (new) | `result` (`GradingResult`), `score`/`max_score` (copied out for SQL), `grader` (ai, self or rule), `model`, `prompt_version`, `confidence`, `disputed`/`disputed_at`, `cache_key`. There can be several per attempt; the newest one counts. |
| `mock_exam` | `mock_exam` (new) | `goal_id → module_goal SET NULL` (the exam being simulated), `composition`, `started_at`, `finished_at`, `result`. Its attempts point back via `attempt.mock_exam_id`. |
| `plan_day` | `plan_day` (new) | Unique (user, date), `tasks` (`PlanDayTask[]`), `planned_min`, `done_min`. It sits next to the 1.x semester plan (`plan_session`/`plan_task`), which keeps the calendar blocks. Dates are local dates in `user_prefs.time_zone`. |
| `ai_job` | `ai_job` (new) | `function` (F01..F20), `input_ref` (`AiJobInputRef`), `status`, `progress` (`{done,total,label}`), `error`, `usage`, `prompt_version`, `model`, `boss_job_id` (the pg-boss job), `dedupe_key`, start and finish times. `generation_job` and `generation_coverage` stay until generation is ported. |
| `feedback_flag` | `feedback_flag` (new) | Polymorphic owner + `block_id`, `reason` (wrong, unclear, off_topic or duplicate), `note`, a `prompt_version` snapshot, `resolved_at`. |
| — | `user_prefs.time_zone` | IANA name, null means server TZ. |
| — | `review_log_user_reviewed_idx` | (user_id, reviewed_at), for per-user history by time. |

## Decisions and reasons

- **History belongs to the element and the user, never to the source.** `memory_state` and `attempt` never cascade from `material`, `material_chunk` or `outline_topic`. Outline rebuilds *delete* the topics they don't carry over (`outline.ts`), and re-chunking deletes chunks (`rag.ts`). So `knowledge_element.topic_id` and `unit.topic_id` are `SET NULL`, and the `source_ref` snapshot keeps a source pill renderable after its chunk or material is gone.
- **Retire rather than delete.** Elements, items and units have `status = retired`. Hard deletes are for user intent (deleting a deck, quiz, module or account).
- **Decks and quizzes stay user-visible groupings.** `item.deck_id` and `item.quiz_id` are `CASCADE`: deleting a deck deletes its items, which matches 1.x where deleting a deck deleted its cards. The element and its `memory_state` survive. An element whose items are all gone keeps its state but has nothing to show; the scheduler only queues elements with at least one `ready` item or unit block.
- **Polymorphic owners** (`source_ref`, `attempt`, `feedback_flag`) cannot cascade from their owner. They cascade from `module_id` and `user_id` instead. When one owner is hard-deleted, call `deleteSourceRefs(tx, type, ids)` in the same transaction. Attempts and flags are kept on purpose as history and evaluation data. An attempt stays attributable through `knowledge_element_id` (`SET NULL` if the element is ever hard-deleted).
- **Grounding rule and legacy exemption.** `requiresSources(origin)` is true only for `generated` and `original_exam`. Promotion to `ready` for those origins requires ≥ 1 `source_ref` and a passing `validation`. Legacy, Anki and manual rows are visible without either.
- **Readiness is not stored.** It derives from `memory_state` (retrievability from stability and the time since `last_review`), `introduced_at`, and the newest non-disputed `grading` per attempt. Storing it would mean updating every topic of every user whenever time passes. If the topic-map query turns out slow, add a cache table keyed by (user, topic) in the scheduling package rather than a column on the shared `outline_topic`.
- **Exam data stays on `module_goal`.** It already has date, weight, attempts and event sync, and a module can have several exams with different formats. `examFormatFromGoalType()` gives the safe 1.x default (`oral_exam → oral`, `term_paper → essay`, everything else null).
- **Indexes for the main access paths:** due states (`memory_state(user_id, due)`), items, units and elements by (module_id, status), attempts by (user_id, attempted_at) and by (owner_type, owner_id), source_ref by owner and by chunk, elements by topic, `ai_job(status, created_at)`, `plan_day(user_id, date)` unique, flags by owner. Every FK used for a cascade or set-null has an index.
- **`ai_job.dedupe_key`** has a partial unique index over the active statuses (`queued`, `running`), so a double click or retry joins the running job instead of starting a second one.

### Attempts

- Append-only. The only update allowed is filling `score`, `max_score`, `rating` and `graded_at` once, when an open answer that was stored ungraded gets graded. The details of the grading stay in `grading`.
- `idempotency_key` is generated by the client for each attempt and is UNIQUE per user. Insert with `onConflictDoNothing()` so offline replays are no-ops.
- `attempted_at` is the client's time of the attempt; `created_at` is when the server inserted the row. Stats and FSRS use `attempted_at`.
- `attempt_no` (1-based), `confidence` (guess, unsure or sure), `duration_ms`, and `rating` (the FSRS rating actually applied, null when the attempt had no effect on the schedule). `ratingFromResult()` implements the 7.4 mapping and reports `overconfident` for "sure but wrong".

## Cascade rules

| Delete | Effect on new tables |
|---|---|
| user | everything of that user (all tables carry `user_id CASCADE`; `ai_job.user_id` is nullable for system jobs) |
| module | knowledge_element, item, unit, item_element, memory_state (via element), attempt, grading (via attempt), source_ref, feedback_flag, mock_exam, ai_job |
| material | figure (cascade); source_ref.chunk_id and material_id set null, so the snapshot remains; nothing else |
| material_chunk | source_ref.chunk_id set null |
| outline_topic | knowledge_element.topic_id and unit.topic_id set null |
| deck / quiz | their items and the items' item_element rows; elements and memory states remain |
| item / unit | item_element rows; item variants' `parent_item_id` set null; source_refs need `deleteSourceRefs` |
| knowledge_element | memory_state, item_element; attempt.knowledge_element_id set null |
| attempt | grading |
| mock_exam | attempt.mock_exam_id set null |
| module_goal | mock_exam.goal_id set null |

## Why the migration is safe on existing data

It contains 106 statements: 13 `CREATE TABLE`, 13 `ADD COLUMN`, 34 FKs on the new tables, and 46 `CREATE INDEX`. Drizzle generated all of it; none of it was edited by hand.

- `ADD COLUMN` is either nullable without a default (`module`, `module_goal`, `user_prefs`, `material_chunk`) or has a constant default (`outline_topic.prerequisites '[]'`, `status 'ok'`). On PG ≥ 11 both are catalog-only changes with no table rewrite. `material_chunk`, the largest table, only gets nullable columns.
- New FKs are declared on the new (empty) tables. They take a short lock on the referenced table and have no rows to validate.
- The only index built on an existing table is on `review_log`. That build blocks writes to `review_log` while it runs, which takes seconds even for large logs. The migrator runs inside one transaction, so `CONCURRENTLY` is not possible there.
- Nothing can fail on existing rows: there are no new NOT NULL constraints without a default, no unique constraints on existing data, and no type changes.

## What the data-migration job has to do

The job runs later in the background and must be resumable. Every step is idempotent through `legacy_ref` (unique where not null on `knowledge_element` and `item`) or through `attempt (user_id, idempotency_key)`. Run each step in batches with `INSERT … ON CONFLICT DO NOTHING`, using `legacyRef(source, id)` from `@/lib/model`.

1. **Cards.** For each `flashcard` (joined to its `deck`, which gives user_id and the nullable module_id):
   - Create a `knowledge_element` with `type fact`, `origin legacy`, `status ready`, `title = front` (truncated), `statement = back`, `topic_id null`, no source_refs, and `legacy_ref = flashcard:<id>`.
   - Create an `item` with `kind card`, `origin legacy`, `status ready`, `payload = legacyCardPayload(card)`, `deck_id`, `module_id = deck.module_id`, and the same `legacy_ref`.
   - Create one `item_element` linking the two.
   - Create a `memory_state` for the deck owner with `memoryStateFromFlashcard(card)` (a 1:1 copy). Set `last_rating` from the newest `review_log` row.
2. **Questions.** Same for each `question` (via `quiz`): `kind question`, `payload = legacyQuestionPayload(q)`, `quiz_id`, `sort_order`, `legacy_ref = question:<id>`. Each question gets a fresh `memory_state` (New), because 1.x questions had no FSRS state.
3. **Review history.** Each `review_log` becomes an `attempt`: owner `item` (found via `legacy_ref`), `knowledge_element_id`, `rating = review_log.rating`, `score/max_score` 1/1 for rating ≥ 2 and 0/1 for rating 1, `attempted_at = reviewed_at`, `idempotency_key = review_log:<id>`.
4. **Quiz history.** Each `answer_log` (via `quiz_attempt` for user and time) becomes an `attempt`: owner `item`, `answer = {text}`, score 1/0 from `correct` (null when ungraded), `rating null` (1.x quizzes did not schedule), `attempted_at = quiz_attempt.started_at`, `idempotency_key = answer_log:<id>`.
5. **Exams.** For each `module_goal` with `format is null`, set `format = examFormatFromGoalType(type)` where that is non-null.
6. **Material chunks.** Done by the re-ingestion job (`src/lib/ingest/reingest.ts`, `enqueueReingest`, ai_job function F01): it re-extracts each material from its stored original and swaps the chunks in one transaction. A material still needs it while it has a leaf chunk with a null `heading_path` (the 2.0 chunker always writes an array). Nothing starts it automatically yet.
7. **Chunk dedupe, then the unique constraint**: done, in migration `0046` (see the next section).
8. Do **not** drop or alter the old tables in the same release. 1.x screens keep reading them until the UI packages switch over; dropping them is a separate, later migration.

Write-through during the transition: until the review UI moves to `memory_state`, a review on a migrated card must update both `flashcard` and `memory_state`. Otherwise run steps 1 and 3 again incrementally (they are idempotent), and decide which side is the source of truth during the switch.

### Chunk duplicates: dedupe and unique index (migration 0046)

Existing databases can contain duplicates of (material_id, embedding_model, level, chunk_index): `embedMaterialText` used to insert the missing indices with no constraint and no lock, so two overlapping runs (a pg-boss retry after a lease expiry, a re-trigger) both inserted them. Migration `0046_powerful_doctor_strange.sql` therefore removes them and then builds the unique index, in the migrator's one transaction:

1. A temp table (`ON COMMIT DROP`) lists every non-keeper row. The keeper of a group is the row with an embedding and a locator if there is one, otherwise the lowest id.
2. `source_ref.chunk_id` and `material_chunk.parent_chunk_id` are re-pointed at the keeper.
3. The duplicates are deleted, then `material_chunk_identity_uq` is created.

The index is `(material_id, coalesce(embedding_model, ''), level, chunk_index)`. The coalesce covers summary rows of a material that has no embedding model (a plain unique index treats nulls as distinct), and works on every PostgreSQL version, where `NULLS NOT DISTINCT` would need 15. All chunk inserts (`insertChunkRows` in `src/lib/ingest/chunks.ts`, `summarize.ts`) use `ON CONFLICT DO NOTHING`, so overlapping runs converge.

Why it is safe to do this inside the migration: measured on a 204,000-row `material_chunk` (1.3 GB with 1024-dim vectors, 4,000 duplicates) on PostgreSQL 17, the temp table took 0.4 s, the delete 33 ms and the index build 0.2 s, so about 1 s per 100,000 rows; the work is linear. The index build blocks writes to `material_chunk` for that time, which is invisible because the migrator runs at container start, before the app serves. Tests: `src/lib/ingest/ingest.db.test.ts` (dedupe SQL with references to repoint) and the upgrade path was run by migrating a database to 0045, seeding duplicates, then applying 0046.

## Where this deviates from the concept

- `course`/`exam` are `module`/`module_goal`; there are no new tables for them. The profile's `exam` block is split onto the goals.
- `material.status` keeps the 1.x pipeline values and maps to the concept's four on read.
- Ownership: every new table has a `user_id`, and most have a `module_id`. `module_id` is nullable on `knowledge_element`, `item`, `attempt`, `source_ref`, `feedback_flag` and `ai_job` because legacy decks and quizzes may have no module.
- Status on elements: the concept has no status for knowledge elements. We added the item and unit lifecycle so elements can be drafted, flagged and retired without losing memory state.
- Effort is three integer columns, not one json `effort_min`.
- Locators are structured (`ChunkLocator {kind,start,end?,label}`) everywhere. The concept's string locator is the `label`.
- `attempt` has extra columns: `attempt_no`, `rating`, `graded_at`, `knowledge_element_id`, `mock_exam_id`, `module_id`, `attempted_at` and `idempotency_key`. `grading` adds `grader`, `score`/`max_score`, `cache_key` and `disputed_at`.
- `item.validation` exists because 9.4 requires "a passed validation record" for every visible generated object, not only for units.

## Open points for later packages

- **Confidence scale.** `AttemptConfidence` (guess, unsure, sure) is a proposal; the concept only names "sure".
- **Readiness formula** (scheduling): a retrievability threshold, how to weight elements without memory state, and how disputed gradings are excluded.
- **Item ↔ element cardinality.** The concept allows several elements per item, but FSRS needs one rating per element per attempt. Decide whether a multi-element item rates all of its elements or only the primary one; `item_element` would need a `primary` flag for the latter.
- **Topic identity across rebuilds.** Prerequisites hold topic ids, and rebuilds only keep ids for carried-over titles. F02 must rewrite prerequisites on every rebuild.
- **Figures and LUF.** `figure_id`s in LUF documents are not FKs. Deleting a material leaves units with dead figure references, so the unit validator should re-check them and flag those units.
- **`plan_day` vs the semester plan.** Two planners exist side by side. The scheduling package has to decide whether `plan_day` is derived from `plan_session`, or replaces it for modules with 2.0 content.
- **Sharing (concept 9.5).** All content rows are per user. Sharing units between users would need content without `user_id` plus per-user state, which `memory_state` already is.
