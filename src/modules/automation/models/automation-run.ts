import { model } from "@medusajs/framework/utils"
import AutomationLoop from "./automation-loop"
import Automation from "./automation"

const AutomationRun = model.define("automation_run", {
  id: model.id({ prefix: "autorun" }).primaryKey(),
  status: model.enum(["running", "waiting", "success", "failed", "canceled"]).default("running"),
  /** `AutomationTrigger`: what started the run. */
  trigger: model.json(),
  /** `{ items: NodeRun[] }`: one entry per executed node, in order. */
  node_runs: model.json(),
  /** Private encrypted execution data, separate from the redacted display log. */
  wait_key: model.text().nullable(),
  wait_checkpoint: model.text().nullable(),
  resume_command: model.text().nullable(),
  resume_retry_at: model.dateTime().nullable(),
  reminder_at: model.dateTime().nullable(),
  /** Stable identity for a child start across parent step retries. */
  start_key: model.text().nullable(),
  start_pending: model.boolean().default(false),
  start_retry_at: model.dateTime().nullable(),
  resume_from_run_id: model.text().nullable(),
  /** Internal child workflow scope and complete encrypted execution result. */
  scope_id: model.text().nullable(),
  loop_id: model.text().nullable(),
  iteration: model.number().nullable(),
  result_data: model.text().nullable(),
  input_data: model.text().nullable(),
  redaction_data: model.text().nullable(),
  error: model.text().nullable(),
  execution_mode: model.enum(["simple", "durable"]).default("simple"),
  /** Graph version the run started on. Empty for simple runs made before versions were recorded. */
  version: model.number().nullable(),
  /** When a waiting durable run should be resumed. */
  waiting_until: model.dateTime().nullable(),
  /** Workflow step to complete when the wait ends. */
  wait_step_id: model.text().nullable(),
  /** Transaction id of the `run-automation` workflow execution. */
  transaction_id: model.text().nullable(),
  finished_at: model.dateTime().nullable(),
  loop_controllers: model.hasMany(() => AutomationLoop, { mappedBy: "parent_run" }),
  automation: model.belongsTo(() => Automation, { mappedBy: "runs" }),
}).cascades({ delete: ["loop_controllers"] }).indexes([
  { name: "automation_run_event", on: ["wait_key"], where: "wait_key IS NOT NULL AND status = 'waiting'" },
  { name: "automation_run_loop_iteration", on: ["loop_id", "iteration"], unique: true, where: "loop_id IS NOT NULL" },
  { name: "automation_run_start_key_unique", on: ["start_key"], unique: true, where: "start_key IS NOT NULL" },
  { name: "automation_run_resume_retry", on: ["resume_retry_at"], where: "resume_retry_at IS NOT NULL AND deleted_at IS NULL" },
  { name: "automation_run_reminder", on: ["reminder_at"], where: "reminder_at IS NOT NULL AND deleted_at IS NULL" },
  { name: "automation_run_start_retry", on: ["start_retry_at"], where: "start_pending = true AND deleted_at IS NULL" },
])

export default AutomationRun
