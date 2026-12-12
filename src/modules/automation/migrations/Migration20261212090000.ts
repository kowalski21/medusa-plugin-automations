import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261212090000 extends Migration {
  override async up() {
    this.addSql(`create table automation_state (
      id text primary key, automation_id text not null, payload text not null, expires_at timestamptz,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz
    )`)
    this.addSql("create index automation_state_owner on automation_state (automation_id)")
    this.addSql("create index automation_state_expiry on automation_state (expires_at)")
    this.addSql("alter table automation_run add column wait_key text")
    this.addSql("create index automation_run_event on automation_run (wait_key) where wait_key is not null and status = 'waiting'")
  }

  override async down() {
    this.addSql("alter table automation_run drop column wait_key")
    this.addSql("drop table automation_state")
  }
}
