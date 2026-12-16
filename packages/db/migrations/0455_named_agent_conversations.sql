ALTER TABLE "channels" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "conversation_trashed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "conversation_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "conversation_rooms" ON "channels" USING btree ("org_id","conversation_id") WHERE "channels"."conversation_id" is not null;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "conversation_private" CHECK ("channels"."conversation_id" is null or ("channels"."visibility" = 'private' and ("channels"."kind" = 'dm' or ("channels"."kind" = 'task' and "channels"."conversation_id" = "channels"."id"))));--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "conversation_trash" CHECK ("channels"."conversation_trashed_at" is null or ("channels"."conversation_id" is not null and "channels"."conversation_id" = "channels"."id" and "channels"."archived_at" is not null));