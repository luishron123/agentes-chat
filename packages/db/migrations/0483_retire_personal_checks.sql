-- Quiesce older workers before upgrading. Preserve private history, decisions and account-level exclusions.
-- Invalidate any in-flight generation, including on a return to a compatible older server.
UPDATE "initiative_profiles"
SET "mode" = 'off',
    "preferences" = jsonb_set("preferences", '{mode}', '"off"'::jsonb),
    "next_check" = NULL,
    "checkpoints" = "checkpoints" - 'lease' - 'leasedUntil',
    "generation" = gen_random_uuid(),
    "revision" = "revision" + 1,
    "updated_at" = now()
WHERE "mode" <> 'off' OR "next_check" IS NOT NULL OR "checkpoints" ? 'lease' OR "checkpoints" ? 'leasedUntil'
   OR "preferences" ->> 'mode' IN ('active', 'observe');
--> statement-breakpoint
UPDATE "initiative_items" SET "review_at" = NULL WHERE "review_at" IS NOT NULL;
--> statement-breakpoint
-- These two retired handlers cannot finish or be reclaimed. Leave a terminal receipt and keep other jobs intact.
UPDATE "outbox"
SET "status" = 'done', "completed_at" = now(), "locked_by" = NULL, "locked_until" = NULL
WHERE "kind" IN ('personal.check', 'personal.publish') AND "status" IN ('pending', 'processing');
