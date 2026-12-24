ALTER TABLE "agent_run" ADD COLUMN "now_note" text;--> statement-breakpoint
ALTER TABLE "agent_run" ADD COLUMN "steps" jsonb DEFAULT '[]'::jsonb NOT NULL;