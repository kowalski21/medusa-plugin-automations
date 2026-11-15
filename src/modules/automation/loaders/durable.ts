import { LoaderOptions } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ensureVersionCompiled, compileActiveVersions } from "../../../durable/registry"
import { startSync } from "../../../durable/sync"
import { loadCatalog, startOverrideRefresh } from "../../../discovery"
import AutomationModuleService from "../service"

/**
 * Sets up durable automation synchronization and defers boot compilation
 * until onApplicationStart. Medusa registers app workflows after module
 * loaders run, so compiling in this loader can reject valid workflow nodes.
 */
export default async function durableLoader({
  container,
  options,
}: LoaderOptions<{ redis_url?: string; discover_workflows?: boolean; workflow_packages?: string[] } | undefined>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as any
  const service: AutomationModuleService = container.resolve(
    "automationModuleService"
  )

  AutomationModuleService.startRuntime = async (service) => {

    const redisUrl = options?.redis_url ?? process.env.REDIS_URL
    if (redisUrl) {
      await startSync({
        redisUrl,
        logger,
        compile: async (automationId, version) => {
          await ensureVersionCompiled(service, automationId, version)
        },
      })
    }
    // Subscribe before the boot scan, so an activation concurrent with startup
    // is either in that scan or explicitly compiled through the subscription.
    try {
      await compileActiveVersions(service, logger)
    } catch (error) {
      logger.warn(
        `Durable automations were not compiled: ${(error as Error).message}`
      )
    }

  }

  await startOverrideRefresh(service, logger)

  // Find workflows and their types in the background; the server does not wait
  const discover = options?.discover_workflows ?? process.env.NODE_ENV !== "test"
  if (discover) {
    void loadCatalog({ packages: options?.workflow_packages }, logger)
  }
}
