CREATE TABLE "card_recurrence_run" (
	"recurrence_id" uuid NOT NULL,
	"occurrence_date" date NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"source_card_id" uuid,
	"card_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_recurrence_run_recurrence_id_occurrence_date_pk" PRIMARY KEY("recurrence_id","occurrence_date"),
	CONSTRAINT "card_recurrence_runs_status_ck" CHECK ("card_recurrence_run"."status" in ('created', 'skipped', 'failed')),
	CONSTRAINT "card_recurrence_runs_reason_ck" CHECK ("card_recurrence_run"."reason" in ('previousOpen', 'missed', 'noList', 'noOwner', 'error'))
);
--> statement-breakpoint
CREATE TABLE "card_recurrence" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"current_card_id" uuid NOT NULL,
	"rule" jsonb NOT NULL,
	"last_date" date NOT NULL,
	"next_date" date,
	"next_run_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"occurrences_created" integer DEFAULT 0 NOT NULL,
	"stopped_reason" text,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_recurrences_current_card_key" UNIQUE("current_card_id"),
	CONSTRAINT "card_recurrences_stopped_reason_ck" CHECK ("card_recurrence"."stopped_reason" in ('ended', 'archived', 'plan'))
);
--> statement-breakpoint
DROP VIEW "public"."card_summary_view";--> statement-breakpoint
ALTER TABLE "card" ADD COLUMN "recurrence" jsonb;--> statement-breakpoint
ALTER TABLE "card_recurrence_run" ADD CONSTRAINT "card_recurrence_run_recurrence_id_card_recurrence_id_fk" FOREIGN KEY ("recurrence_id") REFERENCES "public"."card_recurrence"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_recurrence_run" ADD CONSTRAINT "card_recurrence_run_card_id_card_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."card"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_recurrence" ADD CONSTRAINT "card_recurrence_current_card_id_card_id_fk" FOREIGN KEY ("current_card_id") REFERENCES "public"."card"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_recurrence" ADD CONSTRAINT "card_recurrence_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "card_recurrence_runs_source_card_idx" ON "card_recurrence_run" USING btree ("source_card_id");--> statement-breakpoint
CREATE INDEX "card_recurrence_runs_card_idx" ON "card_recurrence_run" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "card_recurrences_next_run_idx" ON "card_recurrence" USING btree ("next_run_at") WHERE "card_recurrence"."next_run_at" is not null;--> statement-breakpoint
CREATE VIEW "public"."card_summary_view" AS (
  select
    c.id,
    c.workspace_id,
    c.organisation_key,
    c.number,
    c.key,
    c.list_id,
    c.board_id,
    c.title,
    c.position,
    c.due_date_local_date,
    c.due_date_slot,
    c.due_date_timezone,
    c.start_date_local_date,
    c.completed_at,
    c.archived_at,
    c.cover_attachment_id,
    c.created_at,
    c.updated_at,
    c.in_progress_since,
    c.in_progress_seconds,
    c.recurrence,
    c.description is not null as has_description,
    coalesce(comment_counts.comment_count, 0)::integer as comment_count,
    coalesce(attachment_counts.attachment_count, 0)::integer as attachment_count,
    coalesce(checklist_counts.done_count, 0)::integer as checklist_done_count,
    coalesce(checklist_counts.total_count, 0)::integer as checklist_total_count,
    coalesce(blocker_counts.blocked_by_count, 0)::integer as blocked_by_count,
    coalesce(label_ids.label_ids, '{}'::uuid[]) as label_ids,
    coalesce(assignee_ids.assignee_ids, '{}'::uuid[]) as assignee_ids,
    coalesce(custom_field_values.custom_field_values, '[]'::json) as custom_field_values,
    cover.file_key as cover_file_key,
    cover.url as cover_url,
    cover.thumbnail_file_key as cover_thumbnail_file_key,
    cover.thumbnail_url as cover_thumbnail_url,
    cover.cover_image_file_key,
    cover.cover_image_url,
    cover.cover_image_width,
    cover.cover_image_height,
    cover.cover_image_color
  from card c
  left join card_attachment cover on cover.id = c.cover_attachment_id
  left join lateral (
    select count(*)::integer as comment_count
    from comment cm
    where cm.card_id = c.id
  ) comment_counts on true
  left join lateral (
    select count(*)::integer as attachment_count
    from card_attachment ca
    where ca.card_id = c.id
  ) attachment_counts on true
  left join lateral (
    select
      count(*)::integer as total_count,
      count(*) filter (where ci.completed_at is not null)::integer as done_count
    from card_checklist cl
    inner join card_checklist_item ci on ci.checklist_id = cl.id
    where cl.card_id = c.id
      and cl.parent_item_id is null
  ) checklist_counts on true
  left join lateral (
    -- Open blockers only, including ones on boards the viewer cannot open: the count reveals no
    -- titles, and tiles must show "Blocked" either way. Keep in step with lib/card-relations.ts.
    select count(*)::integer as blocked_by_count
    from card_relation cr
    inner join card blocker on blocker.id = cr.source_card_id
    where cr.target_card_id = c.id
      and cr.kind = 'blocks'
      and blocker.completed_at is null
      and blocker.archived_at is null
  ) blocker_counts on true
  left join lateral (
    select array_agg(cla.label_id order by cla.assigned_at, cla.label_id) as label_ids
    from card_label_assignment cla
    where cla.card_id = c.id
  ) label_ids on true
  left join lateral (
    select array_agg(ca.user_id order by ca.assigned_at, ca.user_id) as assignee_ids
    from card_assignee ca
    where ca.card_id = c.id
  ) assignee_ids on true
  left join lateral (
    select json_agg(
      json_build_object(
        'cardId', cfv.card_id,
        'fieldId', cfv.field_id,
        'valueText', cfv.value_text,
        'valueNumber', cfv.value_number::text,
        'valueCheckbox', cfv.value_checkbox,
        'valueDate', cfv.value_date,
        'valueUrl', cfv.value_url,
        'valueOptionIds', cfv.value_option_ids,
        'valueUserIds', cfv.value_user_ids,
        'updatedAt', cfv.updated_at
      )
      order by cfv.field_id
    ) as custom_field_values
    from card_custom_field_value cfv
    where cfv.card_id = c.id
  ) custom_field_values on true
);