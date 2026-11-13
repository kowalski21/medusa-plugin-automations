import { MedusaContainer } from "@medusajs/framework/types"
import { fireDueCrons } from "../scheduling"

/** Starts the automations whose cron schedule is due. Schedules are read to the minute. */
export default async function automationCron(container: MedusaContainer) {
  await fireDueCrons(container)
}

export const config = {
  name: "automation-cron",
  schedule: "* * * * *",
}
