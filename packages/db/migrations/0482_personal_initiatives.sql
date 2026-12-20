CREATE TABLE "initiative_decisions" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" text NOT NULL,
	"category" text NOT NULL,
	"reason" text NOT NULL,
	"simulated" boolean NOT NULL,
	"zone" text NOT NULL,
	"seconds_left" integer,
	"revision" integer NOT NULL,
	"effect" text,
	"message_id" uuid,
	"cost_nano_usd" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "initiative_items" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"topic" text NOT NULL,
	"fingerprint" text NOT NULL,
	"state" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"review_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "initiative_profiles" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"mode" text DEFAULT 'off' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checkpoints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled_at" timestamp with time zone NOT NULL,
	"next_check" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "initiative_profiles_org_id_user_id_agent_id_pk" PRIMARY KEY("org_id","user_id","agent_id"),
	CONSTRAINT "initiative_mode" CHECK ("initiative_profiles"."mode" in ('off','observe','active'))
);
--> statement-breakpoint
ALTER TABLE "initiative_decisions" ADD CONSTRAINT "initiative_decisions_org_id_user_id_agent_id_initiative_profiles_org_id_user_id_agent_id_fk" FOREIGN KEY ("org_id","user_id","agent_id") REFERENCES "public"."initiative_profiles"("org_id","user_id","agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "initiative_items" ADD CONSTRAINT "initiative_items_org_id_user_id_agent_id_initiative_profiles_org_id_user_id_agent_id_fk" FOREIGN KEY ("org_id","user_id","agent_id") REFERENCES "public"."initiative_profiles"("org_id","user_id","agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "initiative_profiles" ADD CONSTRAINT "initiative_profiles_org_id_user_id_organization_members_org_id_user_id_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "initiative_profiles" ADD CONSTRAINT "initiative_profiles_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "initiative_effect" ON "initiative_decisions" USING btree ("org_id","user_id","agent_id","simulated","effect") WHERE "initiative_decisions"."effect" is not null;--> statement-breakpoint
CREATE INDEX "initiative_attention" ON "initiative_decisions" USING btree ("org_id","user_id","agent_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "initiative_topic" ON "initiative_items" USING btree ("org_id","user_id","agent_id","topic");--> statement-breakpoint
CREATE INDEX "initiative_review" ON "initiative_items" USING btree ("org_id","user_id","review_at");--> statement-breakpoint
CREATE INDEX "initiative_expiry" ON "initiative_items" USING btree ("org_id","expires_at");--> statement-breakpoint
CREATE INDEX "initiative_due" ON "initiative_profiles" USING btree ("org_id","next_check") WHERE "initiative_profiles"."next_check" is not null;