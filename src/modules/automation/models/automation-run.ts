import { model } from "@medusajs/framework/utils"
import Automation from "./automation"

const AutomationRun = model.define("automation_run", {
  id: model.id({ prefix: "autorun" }).primaryKey(),
  status: model.enum(["running", "waiting", "success", "failed", "canceled"]).default("running"),
  /** `AutomationTrigger`: what started the run. */
  trigger: model.json(),
  /** `{ items: NodeRun[] }`: one entry per executed node, in order. */
  node_runs: model.json(),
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
  automation: model.belongsTo(() => Automation, { mappedBy: "runs" }),
})

export default AutomationRun
