import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261113120000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation" add column if not exists "error_automation_id" text null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "automation" drop column if exists "error_automation_id";`);
  }

}
