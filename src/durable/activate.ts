import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../modules/automation/service"
import { announceVersion } from "./sync"
import { ensureVersionCompiled } from "./registry"

/**
 * Compiles a saved version here and on every other live process. New runs
 * must not switch to the version until this returns: a process that lacks
 * it would fail the version's jobs for good.
 */
export async function activateDurableVersion(
  service: AutomationModuleService,
  automationId: string,
  version: number
): Promise<void> {
  await ensureVersionCompiled(service, automationId, version)

  const { missing } = await announceVersion(automationId, version)
  if (missing.length) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `Version ${version} was not activated: ${missing.length} server or worker process(es) did not confirm compiling it. The automation keeps its previous version; try again`
    )
  }
}
