-- Existing databases can hold duplicate chunks: embedMaterialText inserted the
-- indices it found missing with no constraint and no lock, so two overlapping runs
-- (a pg-boss retry after a lease expiry, a re-trigger while a run was active) both
-- inserted the same ones. The unique index below would abort the whole upgrade on
-- those installs, so the duplicates are removed first, in the same transaction.
-- Everything that points at a duplicate is re-pointed at the row that is kept (the
-- one with an embedding and a locator if there is one, otherwise the lowest id).
-- Written by hand on top of the drizzle-kit output; the index statement at the end
-- is the generated one. See docs/rework/data-model.md ("Chunk duplicates").
CREATE TEMP TABLE "chunk_dupes" ON COMMIT DROP AS
SELECT "id", "keeper"
FROM (
  SELECT "id",
         first_value("id") OVER w AS "keeper"
  FROM "material_chunk"
  WINDOW w AS (
    PARTITION BY "material_id", coalesce("embedding_model", ''), "level", "chunk_index"
    ORDER BY ("embedding" IS NULL), ("locator" IS NULL), "id"
  )
) AS ranked
WHERE "id" <> "keeper";
--> statement-breakpoint
UPDATE "source_ref" AS r SET "chunk_id" = d."keeper" FROM "chunk_dupes" AS d WHERE r."chunk_id" = d."id";
--> statement-breakpoint
UPDATE "material_chunk" AS c SET "parent_chunk_id" = d."keeper" FROM "chunk_dupes" AS d WHERE c."parent_chunk_id" = d."id";
--> statement-breakpoint
DELETE FROM "material_chunk" AS c USING "chunk_dupes" AS d WHERE c."id" = d."id";
--> statement-breakpoint
CREATE UNIQUE INDEX "material_chunk_identity_uq" ON "material_chunk" USING btree ("material_id",coalesce("embedding_model", ''),"level","chunk_index");
