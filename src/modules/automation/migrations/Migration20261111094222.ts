import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261111094222 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation" drop constraint if exists "automation_webhook_token_unique";`);
    this.addSql(`create table if not exists "automation" ("id" text not null, "name" text not null, "description" text null, "is_active" boolean not null default false, "trigger_type" text check ("trigger_type" in ('manual', 'event', 'webhook')) not null default 'manual', "trigger_event" text null, "webhook_token" text not null, "graph" jsonb not null, "variables" jsonb null, "metadata" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "automation_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_automation_webhook_token_unique" ON "automation" ("webhook_token") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_deleted_at" ON "automation" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_trigger_type_trigger_event" ON "automation" ("trigger_type", "trigger_event") WHERE deleted_at IS NULL AND is_active = true;`);

    this.addSql(`create table if not exists "automation_run" ("id" text not null, "status" text check ("status" in ('running', 'success', 'failed')) not null default 'running', "trigger" jsonb not null, "node_runs" jsonb not null, "error" text null, "transaction_id" text null, "finished_at" timestamptz null, "automation_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "automation_run_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_run_automation_id" ON "automation_run" ("automation_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_run_deleted_at" ON "automation_run" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "automation_run" add constraint "automation_run_automation_id_foreign" foreign key ("automation_id") references "automation" ("id") on update cascade on delete cascade;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "automation_run" drop constraint if exists "automation_run_automation_id_foreign";`);

    this.addSql(`drop table if exists "automation" cascade;`);

    this.addSql(`drop table if exists "automation_run" cascade;`);
  }

}
