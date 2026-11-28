CREATE TABLE "user_fonts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"blob_key" text NOT NULL,
	"format" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"family" text NOT NULL,
	"style" text NOT NULL,
	"weight" integer NOT NULL,
	"weight_range" jsonb,
	"italic" boolean DEFAULT false NOT NULL,
	"embedding" text NOT NULL,
	"metrics" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_fonts" ADD CONSTRAINT "user_fonts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_fonts_user_id_created_at_index" ON "user_fonts" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "user_fonts_user_id_sha256_index" ON "user_fonts" USING btree ("user_id","sha256");