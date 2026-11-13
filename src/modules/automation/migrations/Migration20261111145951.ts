import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261111145951 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation_workflow_override" drop constraint if exists "automation_workflow_override_workflow_id_unique";`);
    this.addSql(`create table if not exists "automation_workflow_override" ("id" text not null, "workflow_id" text not null, "label" text null, "description" text null, "category" text null, "hidden" boolean not null default false, "input" jsonb null, "output" jsonb null, "definitions" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "automation_workflow_override_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_workflow_override_deleted_at" ON "automation_workflow_override" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_automation_workflow_override_workflow_id_unique" ON "automation_workflow_override" ("workflow_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "automation_workflow_override" cascade;`);
  }

}
