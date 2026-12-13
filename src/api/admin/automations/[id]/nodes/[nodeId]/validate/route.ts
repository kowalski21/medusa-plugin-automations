import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { AdminRunNodeType } from "../../../../validators"
import { POST as run } from "../run/route"

// A dedicated path keeps previews safe even with an older server that
// would silently drop an unknown validation flag from the execution body.
export const POST = (req: AuthenticatedMedusaRequest<AdminRunNodeType>, res: MedusaResponse) => {
  req.validatedBody = { ...req.validatedBody, validate_only: true }
  return run(req, res)
}
