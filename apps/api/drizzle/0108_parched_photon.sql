CREATE INDEX "activity_events_created_at_idx" ON "activity_event" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "activity_events_agent_grant_id_idx" ON "activity_event" USING btree ("agent_grant_id") WHERE "activity_event"."agent_grant_id" is not null;--> statement-breakpoint
CREATE INDEX "activity_events_api_key_id_idx" ON "activity_event" USING btree ("api_key_id") WHERE "activity_event"."api_key_id" is not null;--> statement-breakpoint
CREATE INDEX "activity_events_support_session_id_idx" ON "activity_event" USING btree ("support_session_id") WHERE "activity_event"."support_session_id" is not null;--> statement-breakpoint
CREATE INDEX "notifications_created_at_idx" ON "notification" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "notifications_read_at_idx" ON "notification" USING btree ("read_at") WHERE "notification"."read_at" is not null;--> statement-breakpoint
CREATE INDEX "notifications_board_id_idx" ON "notification" USING btree ("board_id") WHERE "notification"."board_id" is not null;--> statement-breakpoint
CREATE INDEX "notifications_workspace_id_idx" ON "notification" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "oauth_codes_grant_idx" ON "oauth_authorization_code" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "oauth_clients_revoked_at_idx" ON "oauth_client" USING btree ("revoked_at") WHERE "oauth_client"."revoked_at" is not null;--> statement-breakpoint
CREATE INDEX "oauth_grants_revoked_at_idx" ON "oauth_grant" USING btree ("revoked_at") WHERE "oauth_grant"."revoked_at" is not null;--> statement-breakpoint
CREATE INDEX "oauth_tokens_grant_idx" ON "oauth_token" USING btree ("grant_id") WHERE "oauth_token"."grant_id" is not null;--> statement-breakpoint
CREATE INDEX "oauth_tokens_expiry_idx" ON "oauth_token" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "oauth_tokens_revoked_at_idx" ON "oauth_token" USING btree ("revoked_at") WHERE "oauth_token"."revoked_at" is not null;