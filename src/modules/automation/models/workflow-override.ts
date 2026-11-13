import { model } from "@medusajs/framework/utils"

/**
 * What an admin changed about a discovered workflow: how it is shown, and
 * optionally a replacement for its input or output schema. Discovery stays
 * the starting point; a row here is applied on top of it.
 */
const AutomationWorkflowOverride = model
  .define("automation_workflow_override", {
    id: model.id({ prefix: "autwfo" }).primaryKey(),
    workflow_id: model.text(),
    label: model.text().nullable(),
    description: model.text().nullable(),
    category: model.text().nullable(),
    hidden: model.boolean().default(false),
    /** A JSON Schema that replaces the discovered input schema. */
    input: model.json().nullable(),
    output: model.json().nullable(),
    /** Named types the schemas above refer to, on top of the discovered ones. */
    definitions: model.json().nullable(),
  })
  .indexes([
    {
      on: ["workflow_id"],
      unique: true,
      where: "deleted_at IS NULL",
    },
  ])

export default AutomationWorkflowOverride
