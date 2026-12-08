CREATE TABLE "sso_connection" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"client_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"oidc_client_id" text NOT NULL,
	"token_auth_method" text,
	"oidc_client_secret" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"auto_join" boolean DEFAULT false NOT NULL,
	"require_sso" boolean DEFAULT false NOT NULL,
	"last_sign_in_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sso_connection_token_auth_method_ck" CHECK ("sso_connection"."token_auth_method" in ('client_secret_basic', 'client_secret_post'))
);
--> statement-breakpoint
CREATE TABLE "sso_domain" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"client_id" uuid NOT NULL,
	"domain" "citext" NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_sso_identity" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"email" "citext" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "refresh_token" DROP CONSTRAINT "refresh_token_auth_method_ck";--> statement-breakpoint
ALTER TABLE "auth_provider_flow" DROP CONSTRAINT "auth_provider_flow_provider_ck";--> statement-breakpoint
ALTER TABLE "refresh_token" ADD COLUMN "sso_connection_id" uuid;--> statement-breakpoint
ALTER TABLE "auth_provider_flow" ADD COLUMN "sso_connection_id" uuid;--> statement-breakpoint
ALTER TABLE "auth_provider_flow" ADD COLUMN "oidc_nonce" text;--> statement-breakpoint
ALTER TABLE "sso_connection" ADD CONSTRAINT "sso_connection_client_id_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_domain" ADD CONSTRAINT "sso_domain_client_id_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sso_identity" ADD CONSTRAINT "user_sso_identity_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sso_identity" ADD CONSTRAINT "user_sso_identity_connection_id_sso_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."sso_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sso_connection_client_uq" ON "sso_connection" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sso_domain_client_domain_uq" ON "sso_domain" USING btree ("client_id","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "sso_domain_verified_domain_uq" ON "sso_domain" USING btree ("domain") WHERE "sso_domain"."verified_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "user_sso_identity_subject_uq" ON "user_sso_identity" USING btree ("connection_id","subject");--> statement-breakpoint
CREATE UNIQUE INDEX "user_sso_identity_user_uq" ON "user_sso_identity" USING btree ("connection_id","user_id");--> statement-breakpoint
CREATE INDEX "user_sso_identity_user_idx" ON "user_sso_identity" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "refresh_token" ADD CONSTRAINT "refresh_token_sso_connection_id_sso_connection_id_fk" FOREIGN KEY ("sso_connection_id") REFERENCES "public"."sso_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_provider_flow" ADD CONSTRAINT "auth_provider_flow_sso_connection_id_sso_connection_id_fk" FOREIGN KEY ("sso_connection_id") REFERENCES "public"."sso_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_token" ADD CONSTRAINT "refresh_token_auth_method_ck" CHECK ("refresh_token"."auth_method" in ('password', 'google', 'microsoft', 'github', 'sso'));--> statement-breakpoint
ALTER TABLE "auth_provider_flow" ADD CONSTRAINT "auth_provider_flow_provider_ck" CHECK ("auth_provider_flow"."provider" in ('google', 'microsoft', 'github', 'sso'));