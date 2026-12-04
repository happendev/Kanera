CREATE TABLE "service_import" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"created_by_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"status" text DEFAULT 'analyzing' NOT NULL,
	"source_name" text NOT NULL,
	"manifest" jsonb,
	"source" jsonb,
	"mappings" jsonb,
	"result" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_imports_provider_ck" CHECK ("service_import"."provider" in ('azure-devops', 'clickup', 'github')),
	CONSTRAINT "service_imports_status_ck" CHECK ("service_import"."status" in ('analyzing', 'ready', 'importing', 'completed', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "service_import" ADD CONSTRAINT "service_import_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_import" ADD CONSTRAINT "service_import_client_id_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_import" ADD CONSTRAINT "service_import_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_import_workspace_created_at_idx" ON "service_import" USING btree ("workspace_id","created_at");