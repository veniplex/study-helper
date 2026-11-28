CREATE TABLE "ai_job" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"module_id" text,
	"function" text NOT NULL,
	"input_ref" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" jsonb,
	"error" text,
	"usage" jsonb,
	"prompt_version" text,
	"model" text,
	"boss_job_id" text,
	"dedupe_key" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "figure" (
	"id" text PRIMARY KEY NOT NULL,
	"material_id" text NOT NULL,
	"locator" jsonb NOT NULL,
	"storage_path" text NOT NULL,
	"mime_type" text,
	"width" integer,
	"height" integer,
	"caption" text,
	"alt" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "item" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text,
	"deck_id" text,
	"quiz_id" text,
	"parent_item_id" text,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"level" text DEFAULT 'recall' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"origin" text NOT NULL,
	"prompt_version" text,
	"validation" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"legacy_ref" text,
	"embedding" vector,
	"embedding_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "item_element" (
	"id" text PRIMARY KEY NOT NULL,
	"item_id" text,
	"unit_id" text,
	"block_id" text,
	"knowledge_element_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_element_owner_chk" CHECK (("item_element"."item_id" IS NULL) <> ("item_element"."unit_id" IS NULL)),
	CONSTRAINT "item_element_block_chk" CHECK ("item_element"."block_id" IS NULL OR "item_element"."unit_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "knowledge_element" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text,
	"topic_id" text,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"statement" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prerequisites" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"difficulty" integer,
	"status" text DEFAULT 'draft' NOT NULL,
	"origin" text NOT NULL,
	"prompt_version" text,
	"legacy_ref" text,
	"embedding" vector,
	"embedding_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_ref" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"block_id" text,
	"chunk_id" text,
	"material_id" text,
	"locator" jsonb,
	"material_name" text,
	"quote" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "unit" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"topic_id" text,
	"pattern" text NOT NULL,
	"title" text,
	"luf" jsonb,
	"luf_version" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"validation" jsonb,
	"prompt_version" text,
	"unmet_need" text,
	"estimated_minutes" integer,
	"language" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attempt" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"block_id" text,
	"knowledge_element_id" text,
	"mock_exam_id" text,
	"answer" jsonb,
	"score" real,
	"max_score" real,
	"attempt_no" integer DEFAULT 1 NOT NULL,
	"confidence" text,
	"duration_ms" integer,
	"rating" integer,
	"graded_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_flag" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"block_id" text,
	"reason" text NOT NULL,
	"note" text,
	"prompt_version" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "grading" (
	"id" text PRIMARY KEY NOT NULL,
	"attempt_id" text NOT NULL,
	"grader" text DEFAULT 'ai' NOT NULL,
	"result" jsonb NOT NULL,
	"score" real NOT NULL,
	"max_score" real NOT NULL,
	"model" text,
	"prompt_version" text,
	"confidence" real,
	"disputed" boolean DEFAULT false NOT NULL,
	"disputed_at" timestamp with time zone,
	"cache_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_state" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"knowledge_element_id" text NOT NULL,
	"due" timestamp with time zone DEFAULT now() NOT NULL,
	"stability" real DEFAULT 0 NOT NULL,
	"difficulty" real DEFAULT 0 NOT NULL,
	"elapsed_days" real DEFAULT 0 NOT NULL,
	"scheduled_days" real DEFAULT 0 NOT NULL,
	"learning_steps" integer DEFAULT 0 NOT NULL,
	"reps" integer DEFAULT 0 NOT NULL,
	"lapses" integer DEFAULT 0 NOT NULL,
	"state" integer DEFAULT 0 NOT NULL,
	"last_review" timestamp with time zone,
	"last_rating" integer,
	"introduced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mock_exam" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"module_id" text NOT NULL,
	"goal_id" text,
	"composition" jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_day" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"date" date NOT NULL,
	"tasks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"planned_min" integer DEFAULT 0 NOT NULL,
	"done_min" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "module_goal" ADD COLUMN "format" text;--> statement-breakpoint
ALTER TABLE "module_goal" ADD COLUMN "duration_min" integer;--> statement-breakpoint
ALTER TABLE "module" ADD COLUMN "profile" jsonb;--> statement-breakpoint
ALTER TABLE "module" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "user_prefs" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "material_chunk" ADD COLUMN "locator" jsonb;--> statement-breakpoint
ALTER TABLE "material_chunk" ADD COLUMN "heading_path" jsonb;--> statement-breakpoint
ALTER TABLE "material_chunk" ADD COLUMN "figure_ids" jsonb;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "prerequisites" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "effort_learn_min" integer;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "effort_consolidate_min" integer;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "effort_simulate_min" integer;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "status" text DEFAULT 'ok' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_job" ADD CONSTRAINT "ai_job_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_job" ADD CONSTRAINT "ai_job_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "figure" ADD CONSTRAINT "figure_material_id_material_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."material"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item" ADD CONSTRAINT "item_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item" ADD CONSTRAINT "item_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item" ADD CONSTRAINT "item_deck_id_deck_id_fk" FOREIGN KEY ("deck_id") REFERENCES "public"."deck"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item" ADD CONSTRAINT "item_quiz_id_quiz_id_fk" FOREIGN KEY ("quiz_id") REFERENCES "public"."quiz"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item" ADD CONSTRAINT "item_parent_item_id_item_id_fk" FOREIGN KEY ("parent_item_id") REFERENCES "public"."item"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_element" ADD CONSTRAINT "item_element_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_element" ADD CONSTRAINT "item_element_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_element" ADD CONSTRAINT "item_element_knowledge_element_id_knowledge_element_id_fk" FOREIGN KEY ("knowledge_element_id") REFERENCES "public"."knowledge_element"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_element" ADD CONSTRAINT "knowledge_element_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_element" ADD CONSTRAINT "knowledge_element_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_element" ADD CONSTRAINT "knowledge_element_topic_id_outline_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."outline_topic"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_ref" ADD CONSTRAINT "source_ref_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_ref" ADD CONSTRAINT "source_ref_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_ref" ADD CONSTRAINT "source_ref_chunk_id_material_chunk_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."material_chunk"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_ref" ADD CONSTRAINT "source_ref_material_id_material_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."material"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit" ADD CONSTRAINT "unit_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit" ADD CONSTRAINT "unit_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit" ADD CONSTRAINT "unit_topic_id_outline_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."outline_topic"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_knowledge_element_id_knowledge_element_id_fk" FOREIGN KEY ("knowledge_element_id") REFERENCES "public"."knowledge_element"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attempt" ADD CONSTRAINT "attempt_mock_exam_id_mock_exam_id_fk" FOREIGN KEY ("mock_exam_id") REFERENCES "public"."mock_exam"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_flag" ADD CONSTRAINT "feedback_flag_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_flag" ADD CONSTRAINT "feedback_flag_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grading" ADD CONSTRAINT "grading_attempt_id_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."attempt"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_state" ADD CONSTRAINT "memory_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_state" ADD CONSTRAINT "memory_state_knowledge_element_id_knowledge_element_id_fk" FOREIGN KEY ("knowledge_element_id") REFERENCES "public"."knowledge_element"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam" ADD CONSTRAINT "mock_exam_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam" ADD CONSTRAINT "mock_exam_module_id_module_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."module"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_exam" ADD CONSTRAINT "mock_exam_goal_id_module_goal_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."module_goal"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_day" ADD CONSTRAINT "plan_day_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_job_status_idx" ON "ai_job" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "ai_job_user_created_idx" ON "ai_job" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_job_module_idx" ON "ai_job" USING btree ("module_id");--> statement-breakpoint
CREATE INDEX "ai_job_boss_idx" ON "ai_job" USING btree ("boss_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_job_dedupe_active_uq" ON "ai_job" USING btree ("dedupe_key") WHERE "ai_job"."dedupe_key" IS NOT NULL AND "ai_job"."status" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "figure_material_idx" ON "figure" USING btree ("material_id");--> statement-breakpoint
CREATE INDEX "item_user_idx" ON "item" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "item_module_status_idx" ON "item" USING btree ("module_id","status");--> statement-breakpoint
CREATE INDEX "item_deck_idx" ON "item" USING btree ("deck_id");--> statement-breakpoint
CREATE INDEX "item_quiz_idx" ON "item" USING btree ("quiz_id");--> statement-breakpoint
CREATE INDEX "item_parent_idx" ON "item" USING btree ("parent_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "item_legacy_ref_uq" ON "item" USING btree ("legacy_ref") WHERE "item"."legacy_ref" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "item_element_item_ke_uq" ON "item_element" USING btree ("item_id","knowledge_element_id");--> statement-breakpoint
CREATE UNIQUE INDEX "item_element_unit_block_ke_uq" ON "item_element" USING btree ("unit_id",COALESCE("block_id", ''),"knowledge_element_id");--> statement-breakpoint
CREATE INDEX "item_element_ke_idx" ON "item_element" USING btree ("knowledge_element_id");--> statement-breakpoint
CREATE INDEX "knowledge_element_user_idx" ON "knowledge_element" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "knowledge_element_module_status_idx" ON "knowledge_element" USING btree ("module_id","status");--> statement-breakpoint
CREATE INDEX "knowledge_element_topic_idx" ON "knowledge_element" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_element_legacy_ref_uq" ON "knowledge_element" USING btree ("legacy_ref") WHERE "knowledge_element"."legacy_ref" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "source_ref_owner_idx" ON "source_ref" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "source_ref_chunk_idx" ON "source_ref" USING btree ("chunk_id");--> statement-breakpoint
CREATE INDEX "source_ref_material_idx" ON "source_ref" USING btree ("material_id");--> statement-breakpoint
CREATE INDEX "source_ref_module_idx" ON "source_ref" USING btree ("module_id");--> statement-breakpoint
CREATE INDEX "source_ref_user_idx" ON "source_ref" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "unit_user_idx" ON "unit" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "unit_module_status_idx" ON "unit" USING btree ("module_id","status");--> statement-breakpoint
CREATE INDEX "unit_topic_idx" ON "unit" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attempt_user_idempotency_uq" ON "attempt" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "attempt_user_time_idx" ON "attempt" USING btree ("user_id","attempted_at");--> statement-breakpoint
CREATE INDEX "attempt_owner_idx" ON "attempt" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "attempt_ke_idx" ON "attempt" USING btree ("knowledge_element_id");--> statement-breakpoint
CREATE INDEX "attempt_module_idx" ON "attempt" USING btree ("module_id");--> statement-breakpoint
CREATE INDEX "attempt_mock_exam_idx" ON "attempt" USING btree ("mock_exam_id");--> statement-breakpoint
CREATE INDEX "feedback_flag_owner_idx" ON "feedback_flag" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "feedback_flag_user_idx" ON "feedback_flag" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "feedback_flag_module_idx" ON "feedback_flag" USING btree ("module_id");--> statement-breakpoint
CREATE INDEX "grading_attempt_idx" ON "grading" USING btree ("attempt_id");--> statement-breakpoint
CREATE INDEX "grading_cache_key_idx" ON "grading" USING btree ("cache_key");--> statement-breakpoint
CREATE UNIQUE INDEX "memory_state_user_ke_uq" ON "memory_state" USING btree ("user_id","knowledge_element_id");--> statement-breakpoint
CREATE INDEX "memory_state_user_due_idx" ON "memory_state" USING btree ("user_id","due");--> statement-breakpoint
CREATE INDEX "memory_state_ke_idx" ON "memory_state" USING btree ("knowledge_element_id");--> statement-breakpoint
CREATE INDEX "mock_exam_user_idx" ON "mock_exam" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "mock_exam_module_idx" ON "mock_exam" USING btree ("module_id","created_at");--> statement-breakpoint
CREATE INDEX "mock_exam_goal_idx" ON "mock_exam" USING btree ("goal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_day_user_date_uq" ON "plan_day" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "review_log_user_reviewed_idx" ON "review_log" USING btree ("user_id","reviewed_at");