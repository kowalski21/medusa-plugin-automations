import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { cronProblem, upcomingCronRuns } from "../../../../scheduling/cron"

/** GET ?cron=...&timezone=... : whether the schedule is valid and its next five times. */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const cron = typeof req.query.cron === "string" ? req.query.cron : ""
  const timezone = typeof req.query.timezone === "string" && req.query.timezone ? req.query.timezone : null
  const error = cronProblem(cron, timezone)

  res.json({
    valid: !error,
    error,
    next: error ? [] : upcomingCronRuns(cron, timezone, 5).map((d) => d.toISOString()),
  })
}
