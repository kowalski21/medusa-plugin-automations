import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261118090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "automation_run" add column "scope_id" text null, add column "loop_id" text null,
      add column "iteration" integer null, add column "result_data" text null, add column "input_data" text null, add column "redaction_data" text null;`)
    this.addSql(`create unique index "automation_run_loop_iteration" on "automation_run" ("loop_id", "iteration") where loop_id IS NOT NULL;`)
    this.addSql(`create table "automation_loop" (
      "id" text not null primary key, "parent_run_id" text not null, "node_id" text not null, "step_id" text not null,
      "items" text not null, "batch_size" integer not null, "total" integer not null, "cursor" integer not null default 0,
      "active_child_id" text null, "status" text not null default 'active' check (status in ('active', 'success', 'failed', 'canceled')),
      "next_check_at" timestamptz null, "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null,
      constraint "automation_loop_parent_run_id_foreign" foreign key ("parent_run_id") references "automation_run" ("id") on update cascade on delete cascade
    );`)
    this.addSql(`create unique index "automation_loop_parent_node" on "automation_loop" ("parent_run_id", "node_id");`)
    this.addSql(`create index "automation_loop_due" on "automation_loop" ("next_check_at") where status = 'active' AND deleted_at IS NULL;`)
    this.addSql(`create index "IDX_automation_loop_deleted_at" on "automation_loop" ("deleted_at") where deleted_at IS NULL;`)
    this.addSql(`create index "IDX_automation_loop_parent_run_id" on "automation_loop" ("parent_run_id") where deleted_at IS NULL;`)
  }
  override async down(): Promise<void> {
    this.addSql(`drop table "automation_loop";`)
    this.addSql(`alter table "automation_run" drop column "scope_id", drop column "loop_id", drop column "iteration", drop column "result_data", drop column "input_data", drop column "redaction_data";`)
  }
}
