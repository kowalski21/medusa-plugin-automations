import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261123090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "automation_credential" drop constraint if exists "automation_credential_type_check";`)
    this.addSql(`alter table "automation_credential" add constraint "automation_credential_type_check" check ("type" in ('bearer', 'basic', 'header', 'query', 's3', 'sftp', 'custom'));`)
  }

  override async down(): Promise<void> {
    this.addSql(`update "automation_credential" set "type" = 'custom' where "type" = 'sftp';`)
    this.addSql(`alter table "automation_credential" drop constraint if exists "automation_credential_type_check";`)
    this.addSql(`alter table "automation_credential" add constraint "automation_credential_type_check" check ("type" in ('bearer', 'basic', 'header', 'query', 's3', 'custom'));`)
  }
}
