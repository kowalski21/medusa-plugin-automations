import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { channelsOf, type ProviderRecord } from "../../../notification-channels"

/**
 * The channels the notification module can send on, each with the providers set up for it, so a node can offer them as a choice.
 * The notification module does not list its providers through its service, so they are read from its table, which it fills with the
 * providers it loaded. Empty when the application has no notification module.
 */
export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  let providers: ProviderRecord[] = []
  try {
    const pg: any = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION)
    const result = await pg.raw("select id, handle, name, is_enabled, channels from notification_provider where deleted_at is null order by id")
    providers = result?.rows ?? []
  } catch {
    // no notification module, or no table: nothing to offer
  }
  res.json({ channels: channelsOf(providers) })
}
