CREATE TABLE "browser_proxies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"scheme" text NOT NULL,
	"has_auth" boolean NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"wrapped_data_key" text NOT NULL,
	"kek_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_proxies_orgId_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "browser_proxy_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"proxy_id" uuid NOT NULL,
	"agent_id" uuid,
	"profile_id" uuid,
	"pinned_machine_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_proxy_bindings_one_target" CHECK (("browser_proxy_bindings"."agent_id" is null) <> ("browser_proxy_bindings"."profile_id" is null))
);
--> statement-breakpoint
ALTER TABLE "browser_proxies" ADD CONSTRAINT "browser_proxies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_proxy_bindings" ADD CONSTRAINT "browser_proxy_bindings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_proxy_bindings" ADD CONSTRAINT "browser_proxy_bindings_org_id_proxy_id_browser_proxies_org_id_id_fk" FOREIGN KEY ("org_id","proxy_id") REFERENCES "public"."browser_proxies"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_proxy_bindings" ADD CONSTRAINT "browser_proxy_bindings_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_proxy_bindings" ADD CONSTRAINT "browser_proxy_bindings_org_id_profile_id_browser_profiles_org_id_id_fk" FOREIGN KEY ("org_id","profile_id") REFERENCES "public"."browser_profiles"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "browser_proxies_name" ON "browser_proxies" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "browser_proxy_bindings_agent" ON "browser_proxy_bindings" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "browser_proxy_bindings_profile" ON "browser_proxy_bindings" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "browser_proxy_bindings_org_id_proxy_id_index" ON "browser_proxy_bindings" USING btree ("org_id","proxy_id");