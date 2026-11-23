import {
  StepResponse,
  WorkflowResponse,
  createStep,
  createWorkflow,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { seal } from "../durable/execution-data"
import AutomationModuleService from "../modules/automation/service"
import { notifyRunFailed } from "../failure-handler"
import { executeGraph } from "../runner"
import {
  AUTOMATION_MODULE,
  AutomationGraph,
  AutomationTrigger,
  NodeRun,
  RUN_AUTOMATION_WORKFLOW_ID,
  RunAutomationInput,
  RunAutomationOutput,
} from "../types"

/**
 * Executes a stored automation graph and records the run.
 *
 * A failing node does not fail this step: the failure is stored on the
 * `automation_run` record and returned, so the workflow engine neither
 * retries nor compensates a half-finished automation.
 */
export const runAutomationStep = createStep(
  "run-automation-step",
  async (input: RunAutomationInput, { container, context }) => {
    const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)

    const automation = await service.retrieveAutomation(input.automation_id)

    // A retry runs the graph the failed run used, so its recorded results still fit
    let graph = automation.graph as unknown as AutomationGraph
    const reserved = input.run_id ? await service.retrieveAutomationRun(input.run_id) : undefined
    if (reserved && (reserved.automation_id !== automation.id || reserved.execution_mode !== "simple")) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "The reserved run does not match this automation")
    }
    let version: number | null = reserved?.version ?? automation.version
    if (reserved?.version != null) {
      const [snapshot] = await service.listAutomationVersions({ automation_id: automation.id, version: reserved.version })
      if (!snapshot) {
        // Retrying cannot bring a graph back. A run reserved on the current version of an automation that never stored one
        // is healed where the run is reserved; here the graph is gone for good, so the run ends instead of being retried forever.
        const error = `The graph this run was reserved against (version ${reserved.version}) is no longer stored`
        if (reserved.status === "running") await service.updateAutomationRuns({ id: reserved.id, status: "failed", error, start_pending: false, start_retry_at: null, finished_at: new Date() } as any)
        return new StepResponse({ run_id: reserved.id, status: "failed" as RunAutomationOutput["status"], error })
      }
      graph = snapshot.graph as unknown as AutomationGraph
    }
    let trigger = input.trigger
    let resume: NodeRun[] | undefined
    if (input.resume_from_run_id) {
      const failed = await service.retrieveAutomationRun(input.resume_from_run_id)
      if (failed.automation_id !== automation.id || failed.status !== "failed" || failed.execution_mode !== "simple") {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Only a failed run of this automation, run in simple mode, can be retried from its failed node"
        )
      }
      resume = ((failed.node_runs as { items?: NodeRun[] } | null)?.items ?? []) as NodeRun[]
      trigger = { ...(failed.trigger as unknown as AutomationTrigger), retry_of: failed.id }
      version = failed.version
      if (failed.version !== null) {
        const [saved] = await service.listAutomationVersions({
          automation_id: automation.id,
          version: failed.version,
        })
        if (saved) graph = saved.graph as unknown as AutomationGraph
      }
    }

    const run = reserved ?? await service.prepareRun(automation.id, trigger, undefined, input.resume_from_run_id)
    if (["canceled", "failed", "success"].includes(run.status)) {
      return new StepResponse({ run_id: run.id, status: run.status as RunAutomationOutput["status"], error: run.error ?? undefined })
    }
    await service.updateAutomationRuns({ id: run.id, version, trigger: trigger as any, transaction_id: context.transactionId ?? run.id,
      ...(!reserved ? { start_pending: false, start_retry_at: null } : {}) })

    const result = await executeGraph({
      graph,
      trigger,
      resume,
      automation: {
        id: automation.id,
        name: automation.name,
        variables: automation.variables,
      },
      runId: run.id,
      container,
      // a stop request marks the run canceled; the executor notices within a second
      isCanceled: async () => (await service.retrieveAutomationRun(run.id)).status === "canceled",
    })

    // Serialize finalization against cancellation.
    const status = await service.mutateRun(run.id, (current) => {
      const status = current.status === "canceled" ? "canceled" : result.status
      return { value: status as RunAutomationOutput["status"], patch: {
        status, node_runs: { items: result.node_runs },
        ...(status === "success" ? { result_data: seal(container, { output: result.output }) } : {}),
        error: status === "canceled" ? "Canceled" : result.error ?? null, finished_at: new Date(),
      } }
    })

    if (status === "failed") {
      await notifyRunFailed(container, run.id)
    }

    const output: RunAutomationOutput = {
      run_id: run.id,
      status,
      error: result.error,
    }

    return new StepResponse(output)
  }
)

/**
 * The single workflow behind every automation. Automations are data, so
 * instead of registering one workflow per automation, this one interprets
 * whichever graph it is asked to run.
 */
export const runAutomationWorkflow = createWorkflow(
  {
    name: RUN_AUTOMATION_WORKFLOW_ID,
    // Persist executions in the workflow engine so they show up in its
    // execution history, and let it clean them up after a week.
    store: true,
    retentionTime: 60 * 60 * 24 * 7,
  },
  (input: RunAutomationInput) => {
    return new WorkflowResponse(runAutomationStep(input))
  }
)
