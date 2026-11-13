import { LoaderOptions } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ensureVersionCompiled, compileActiveVersions } from "../../../durable/registry"
import { startSync } from "../../../durable/sync"
import { loadCatalog, startOverrideRefresh } from "../../../discovery"
import AutomationModuleService from "../service"

/**
 * Runs when the module loads, before the workflow engine's workers start
 * taking jobs. Compiling here means a job for a durable automation that is
 * waiting in Redis when this process boots always finds its workflow.
 */
export default async function durableLoader({
  container,
  options,
}: LoaderOptions<{ redis_url?: string; discover_workflows?: boolean; workflow_packages?: string[] } | undefined>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as any
  const service: AutomationModuleService = container.resolve(
    "automationModuleService"
  )

  try {
    await compileActiveVersions(service, logger)
  } catch (error) {
    // The tables do not exist yet while migrations are being run.
    logger.warn(
      `Durable automations were not compiled: ${(error as Error).message}`
    )
  }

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

  await startOverrideRefresh(service, logger)

  // Find workflows and their types in the background; the server does not wait
  const discover = options?.discover_workflows ?? process.env.NODE_ENV !== "test"
  if (discover) {
    void loadCatalog({ packages: options?.workflow_packages }, logger)
  }
}
