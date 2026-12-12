import { model } from "@medusajs/framework/utils"

export default model.define("automation_state", {
  id: model.text().primaryKey(),
  automation_id: model.text(),
  payload: model.text(),
  expires_at: model.dateTime().nullable(),
}).indexes([
  { name: "automation_state_owner", on: ["automation_id"] },
  { name: "automation_state_expiry", on: ["expires_at"] },
])
