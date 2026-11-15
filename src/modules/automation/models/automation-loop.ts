import { model } from "@medusajs/framework/utils"
import AutomationRun from "./automation-run"

/** One persisted sequential controller; iteration runs hold individual results. */
export default model.define("automation_loop", {
  id: model.id({ prefix: "autoloop" }).primaryKey(),
  parent_run: model.belongsTo(() => AutomationRun, { mappedBy: "loop_controllers" }),
  node_id: model.text(),
  step_id: model.text(),
  items: model.text(),
  batch_size: model.number(),
  total: model.number(),
  cursor: model.number().default(0),
  active_child_id: model.text().nullable(),
  status: model.enum(["active", "success", "failed", "canceled"]).default("active"),
  next_check_at: model.dateTime().nullable(),
}).indexes([
  { name: "automation_loop_parent_node", on: ["parent_run_id", "node_id"], unique: true },
  { name: "automation_loop_due", on: ["next_check_at"], where: "status = 'active' AND deleted_at IS NULL" },
])
