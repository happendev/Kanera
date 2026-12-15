ALTER TABLE "card_priority" ADD COLUMN "auto_promoted_due_date" date;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "auto_queue_enabled" boolean DEFAULT true NOT NULL;