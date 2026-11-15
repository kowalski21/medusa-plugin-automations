import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { MAX_AUTOMATION_DEPTH } from "./nodes/builtin/run-automation"
import AutomationModuleService from "./modules/automation/service"
import { AUTOMATION_MODULE, AutomationTrigger, NodeRun } from "./types"

/**
 * Starts the failure handler of an automation after one of its runs failed.
 * The handler is another automation, started with `{ automation, run,
 * failed_node }` as its trigger data. It never throws: a handler that cannot be
 * started is logged and the failed run stays as it is.
 */
export async function notifyRunFailed(container: MedusaContainer, runId: string): Promise<void> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
    const run = await service.retrieveAutomationRun(runId)
    if (run.status !== "failed" || run.loop_id) return

    const automation = await service.retrieveAutomation(run.automation_id).catch(() => null)
    const handlerId = automation?.error_automation_id
    if (!automation || !handlerId) return

    // a handler that fails must not start itself, or a chain that leads back here, forever
    const parent = (run.trigger as AutomationTrigger | null)?.parent
    const chain = [...(parent?.chain ?? []), automation.id]
    if (chain.includes(handlerId) || chain.length >= MAX_AUTOMATION_DEPTH) {
      logger.warn(
        `Automation ${automation.id} failed (run ${run.id}); its failure handler ${handlerId} was not started because it is already in this chain or the chain is too long`
      )
      return
    }

    const items = ((run.node_runs as { items?: NodeRun[] } | null)?.items ?? []) as NodeRun[]
    const failedNode = items.find((item) => item.status === "failed")

    const trigger: AutomationTrigger = {
      type: "automation",
      name: "failure",
      data: {
        automation: { id: automation.id, name: automation.name },
        run: {
          id: run.id,
          error: run.error ?? null,
          version: run.version ?? null,
          trigger: run.trigger,
          started_at: run.created_at,
          finished_at: run.finished_at ?? null,
        },
        failed_node: failedNode
          ? { id: failedNode.node_id, name: failedNode.node_name, type: failedNode.node_type, error: failedNode.error ?? null }
          : null,
      },
      parent: { automation_id: automation.id, run_id: run.id, chain },
    }

    // loaded here because the durable runner itself loads this module
    const { startAutomationRun } = require("./durable") as typeof import("./durable")
    // not awaited: a slow handler must not hold up the run that failed
    void startAutomationRun({ container, automationId: handlerId, trigger }).catch((error: Error) =>
      logger.error(`Automation ${automation.id}: its failure handler could not be started: ${error.message}`)
    )
  } catch (error) {
    logger.error(`Automation failure handler for run ${runId}: ${(error as Error).message}`)
  }
}
