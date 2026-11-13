import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261112060000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation" drop constraint if exists "automation_trigger_type_check";`);

    this.addSql(`alter table if exists "automation" add column if not exists "trigger_cron" text null, add column if not exists "trigger_timezone" text null, add column if not exists "next_run_at" timestamptz null;`);
    this.addSql(`alter table if exists "automation" add constraint "automation_trigger_type_check" check ("trigger_type" in ('manual', 'event', 'webhook', 'cron'));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_next_run_at" ON "automation" ("next_run_at") WHERE deleted_at IS NULL AND next_run_at IS NOT NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_automation_next_run_at";`);
    this.addSql(`alter table if exists "automation" drop constraint if exists "automation_trigger_type_check";`);

    this.addSql(`alter table if exists "automation" drop column if exists "trigger_cron", drop column if exists "trigger_timezone", drop column if exists "next_run_at";`);

    this.addSql(`alter table if exists "automation" add constraint "automation_trigger_type_check" check("trigger_type" in ('manual', 'event', 'webhook'));`);
  }

}
