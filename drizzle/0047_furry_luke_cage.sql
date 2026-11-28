CREATE TABLE "topic_chunk" (
	"topic_id" text NOT NULL,
	"chunk_id" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "topic_chunk_topic_id_chunk_id_pk" PRIMARY KEY("topic_id","chunk_id")
);
--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "origin_key" text;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "learner_state" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "edited" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "merged_into_id" text;--> statement-breakpoint
ALTER TABLE "outline_topic" ADD COLUMN "elements_fingerprint" text;--> statement-breakpoint
ALTER TABLE "topic_chunk" ADD CONSTRAINT "topic_chunk_topic_id_outline_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."outline_topic"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topic_chunk" ADD CONSTRAINT "topic_chunk_chunk_id_material_chunk_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."material_chunk"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "topic_chunk_chunk_idx" ON "topic_chunk" USING btree ("chunk_id");--> statement-breakpoint
ALTER TABLE "outline_topic" ADD CONSTRAINT "outline_topic_merged_into_id_outline_topic_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."outline_topic"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outline_topic_merged_into_idx" ON "outline_topic" USING btree ("merged_into_id");