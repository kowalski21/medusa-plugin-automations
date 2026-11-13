import { model } from "@medusajs/framework/utils"

/**
 * An immutable snapshot of an automation's graph. Durable runs compile and
 * execute a specific version, so editing an automation never changes a run
 * that is already in flight.
 */
const AutomationVersion = model
  .define("automation_version", {
    id: model.id({ prefix: "autover" }).primaryKey(),
    automation_id: model.text(),
    version: model.number(),
    graph: model.json(),
  })
  .indexes([
    {
      on: ["automation_id", "version"],
      unique: true,
      where: "deleted_at IS NULL",
    },
  ])

export default AutomationVersion
