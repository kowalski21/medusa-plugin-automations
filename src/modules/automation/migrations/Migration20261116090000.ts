import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261116090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation_credential" drop constraint if exists "automation_credential_name_unique";`);
    this.addSql(`create table if not exists "automation_credential" ("id" text not null, "name" text not null, "type" text check ("type" in ('bearer', 'basic', 'header', 'query', 'custom')) not null, "description" text null, "allowed_hosts" jsonb null, "data" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "automation_credential_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_automation_credential_deleted_at" ON "automation_credential" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_automation_credential_name_unique" ON "automation_credential" ("name") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "automation_credential" cascade;`);
  }

}
