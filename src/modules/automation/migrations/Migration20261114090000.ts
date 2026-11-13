import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261114090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "automation" add column if not exists "triggers" jsonb null;`);
    // what the columns say becomes the list: one trigger per automation that has one
    this.addSql(`update "automation" set "triggers" = jsonb_build_array(jsonb_build_object('id', 'trg_event', 'type', 'event', 'event', coalesce("trigger_event", ''))) where "triggers" is null and "trigger_type" = 'event';`);
    this.addSql(`update "automation" set "triggers" = jsonb_build_array(jsonb_build_object('id', 'trg_cron', 'type', 'cron', 'cron', coalesce("trigger_cron", ''), 'timezone', "trigger_timezone", 'next_run_at', "next_run_at")) where "triggers" is null and "trigger_type" = 'cron';`);
    this.addSql(`update "automation" set "triggers" = jsonb_build_array(jsonb_build_object('id', 'trg_webhook', 'type', 'webhook')) where "triggers" is null and "trigger_type" = 'webhook';`);
    this.addSql(`update "automation" set "triggers" = '[]'::jsonb where "triggers" is null and "trigger_type" = 'manual';`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "automation" drop column if exists "triggers";`);
  }

}
