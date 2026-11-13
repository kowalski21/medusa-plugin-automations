import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261111120120 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation_version" drop constraint if exists "automation_version_automation_id_version_unique";`);
    this.addSql(`create table if not exists "automation_version" ("id" text not null, "automation_id" text not null, "version" integer not null, "graph" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "automation_version_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_version_deleted_at" ON "automation_version" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_automation_version_automation_id_version_unique" ON "automation_version" ("automation_id", "version") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "automation_run" drop constraint if exists "automation_run_status_check";`);

    this.addSql(`alter table if exists "automation" add column if not exists "execution_mode" text check ("execution_mode" in ('simple', 'durable')) not null default 'simple', add column if not exists "version" integer not null default 1;`);

    this.addSql(`alter table if exists "automation_run" add column if not exists "execution_mode" text check ("execution_mode" in ('simple', 'durable')) not null default 'simple', add column if not exists "version" integer null, add column if not exists "waiting_until" timestamptz null, add column if not exists "wait_step_id" text null;`);
    this.addSql(`alter table if exists "automation_run" add constraint "automation_run_status_check" check("status" in ('running', 'waiting', 'success', 'failed'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "automation_version" cascade;`);

    this.addSql(`alter table if exists "automation_run" drop constraint if exists "automation_run_status_check";`);

    this.addSql(`alter table if exists "automation" drop column if exists "execution_mode", drop column if exists "version";`);

    this.addSql(`alter table if exists "automation_run" drop column if exists "execution_mode", drop column if exists "version", drop column if exists "waiting_until", drop column if exists "wait_step_id";`);

    this.addSql(`alter table if exists "automation_run" add constraint "automation_run_status_check" check("status" in ('running', 'success', 'failed'));`);
  }

}
