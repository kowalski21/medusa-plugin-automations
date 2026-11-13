import { model } from "@medusajs/framework/utils"
import AutomationRun from "./automation-run"

const Automation = model
  .define("automation", {
    id: model.id({ prefix: "auto" }).primaryKey(),
    name: model.text().searchable(),
    description: model.text().nullable(),
    is_active: model.boolean().default(false),
    trigger_type: model.enum(["manual", "event", "webhook", "cron"]).default("manual"),
    /** Event name that starts the automation when `trigger_type` is `event`. */
    trigger_event: model.text().nullable(),
    /** Five-field cron schedule when `trigger_type` is `cron`. */
    trigger_cron: model.text().nullable(),
    /** IANA time zone the schedule is read in; null means UTC. */
    trigger_timezone: model.text().nullable(),
    /** When the schedule fires next. Null unless the automation is active and on a cron trigger. */
    next_run_at: model.dateTime().nullable(),
    /**
     * Every way this automation starts, as `TriggerConfig[]` (see `src/triggers.ts`).
     * The four `trigger_*` columns above mirror the first one. Null on rows
     * saved before triggers were a list: those are read from the columns.
     */
    triggers: model.json().nullable(),
    /** Another automation to run when a run of this one fails. */
    error_automation_id: model.text().nullable(),
    /** Secret path segment of the automation's webhook URL. */
    webhook_token: model.text().unique(),
    execution_mode: model.enum(["simple", "durable"]).default("simple"),
    /**
     * Active version of the graph. Every change to the graph or the
     * execution mode creates a new version row; new runs use this one.
     */
    version: model.number().default(1),
    /** `AutomationGraph`: the nodes and the connections between them. */
    graph: model.json(),
    /** Values exposed to expressions as `$vars`. */
    variables: model.json().nullable(),
    metadata: model.json().nullable(),
    runs: model.hasMany(() => AutomationRun, { mappedBy: "automation" }),
  })
  .cascades({ delete: ["runs"] })
  .indexes([
    {
      on: ["next_run_at"],
      where: "deleted_at IS NULL AND next_run_at IS NOT NULL",
    },
    {
      on: ["trigger_type", "trigger_event"],
      where: "deleted_at IS NULL AND is_active = true",
    },
  ])

export default Automation
