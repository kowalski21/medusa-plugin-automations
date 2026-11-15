import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261117090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "automation_run"
      add column "wait_checkpoint" text null,
      add column "resume_command" text null,
      add column "resume_retry_at" timestamptz null,
      add column "reminder_at" timestamptz null,
      add column "start_key" text null,
      add column "start_pending" boolean not null default false,
      add column "start_retry_at" timestamptz null,
      add column "resume_from_run_id" text null;`)
    this.addSql(`create unique index "automation_run_start_key_unique" on "automation_run" ("start_key") where "start_key" is not null;`)
    this.addSql(`create index "automation_run_resume_retry" on "automation_run" ("resume_retry_at") where "resume_retry_at" is not null and "deleted_at" is null;`)
    this.addSql(`create index "automation_run_reminder" on "automation_run" ("reminder_at") where "reminder_at" is not null and "deleted_at" is null;`)
    this.addSql(`create index "automation_run_start_retry" on "automation_run" ("start_retry_at") where "start_pending" = true and "deleted_at" is null;`)
    // Populate due reminders for waits created before this migration.
    this.addSql(`update "automation_run" r set "reminder_at" = (
      select (item->'pending'->>'remind_at')::timestamptz
      from jsonb_array_elements(r.node_runs->'items') item
      where item->>'status' = 'waiting' and item->'pending'->>'kind' = 'approval'
        and item->'pending'->>'remind_at' is not null and item->'pending'->>'reminded_at' is null limit 1
    ) where r.status = 'waiting';`)
  }
  override async down(): Promise<void> {
    this.addSql(`alter table "automation_run"
      drop column "wait_checkpoint", drop column "resume_command", drop column "resume_retry_at",
      drop column "reminder_at", drop column "start_key", drop column "start_pending",
      drop column "start_retry_at", drop column "resume_from_run_id";`)
  }
}
