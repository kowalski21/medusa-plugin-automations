import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261115090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation_run" drop constraint if exists "automation_run_status_check";`);
    this.addSql(`alter table if exists "automation_run" add constraint "automation_run_status_check" check("status" in ('running', 'waiting', 'success', 'failed', 'canceled'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`update "automation_run" set "status" = 'failed' where "status" = 'canceled';`);
    this.addSql(`alter table if exists "automation_run" drop constraint if exists "automation_run_status_check";`);
    this.addSql(`alter table if exists "automation_run" add constraint "automation_run_status_check" check("status" in ('running', 'waiting', 'success', 'failed'));`);
  }

}
