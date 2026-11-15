import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../modules/automation/service"
import { AutomationGraph } from "../types"
import {
  compileDurableWorkflow,
  durableWorkflowName,
  isDurableVersionRegistered,
} from "./compile"

/**
 * Makes sure this process has the given version compiled and registered.
 * The workflow engine hands retries and resumed steps to whichever worker
 * is free, and a worker without the workflow fails the job for good, so
 * every process must hold every version that can still have work.
 */
export async function ensureVersionCompiled(
  service: AutomationModuleService,
  automationId: string,
  version: number,
  scopeId?: string | null
): Promise<string> {
  const name = durableWorkflowName(automationId, version, scopeId)

  if (isDurableVersionRegistered(name)) {
    return name
  }

  const [row] = await service.listAutomationVersions(
    { automation_id: automationId, version },
    { take: 1 }
  )

  if (!row) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Automation ${automationId} has no version ${version}`
    )
  }

  return compileDurableWorkflow(
    automationId,
    version,
    row.graph as unknown as AutomationGraph,
    scopeId ?? undefined
  )
}

/**
 * Compiles every version that can still receive work: the active version of
 * each durable automation, and the version of every run still in flight.
 * Runs once at boot, before the workflow workers start consuming jobs.
 */
export async function compileActiveVersions(
  service: AutomationModuleService,
  logger: { info(message: string): void; warn(message: string): void }
): Promise<number> {
  const wanted = new Map<string, { automationId: string; version: number }>()
  const want = (automationId: string, version: number) =>
    wanted.set(`${automationId}:${version}`, { automationId, version })

  const automations = await service.listAutomations(
    { execution_mode: "durable" },
    { select: ["id", "version"], take: null }
  )
  for (const automation of automations) {
    want(automation.id, automation.version)
  }

  const inFlight = await service.listAutomationRuns(
    { execution_mode: "durable", status: ["running", "waiting"] },
    { select: ["id", "version", "automation_id"], take: null }
  )
  for (const run of inFlight) {
    if (run.version !== null && run.version !== undefined) {
      want(run.automation_id, run.version)
    }
  }

  let compiled = 0
  for (const { automationId, version } of wanted.values()) {
    try {
      await ensureVersionCompiled(service, automationId, version)
      compiled++
    } catch (error) {
      logger.warn(
        `Could not compile automation ${automationId} v${version}: ${
          (error as Error).message
        }`
      )
    }
  }

  logger.info(`Compiled ${compiled} durable automation version(s)`)
  return compiled
}
