import {
  StepResponse,
  WorkflowResponse,
  createStep,
  createWorkflow,
} from "@medusajs/framework/workflows-sdk"
import AutomationModuleService from "../modules/automation/service"
import { notifyRunFailed } from "../failure-handler"
import { executeGraph } from "../runner"
import {
  AUTOMATION_MODULE,
  AutomationGraph,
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

    const run = await service.createAutomationRuns({
      automation_id: automation.id,
      status: "running",
      version: automation.version,
      trigger: input.trigger as unknown as Record<string, unknown>,
      node_runs: { items: [] },
      transaction_id: context.transactionId ?? null,
    })

    const result = await executeGraph({
      graph: automation.graph as unknown as AutomationGraph,
      trigger: input.trigger,
      automation: {
        id: automation.id,
        name: automation.name,
        variables: automation.variables,
      },
      runId: run.id,
      container,
    })

    await service.updateAutomationRuns({
      id: run.id,
      status: result.status,
      node_runs: { items: result.node_runs },
      error: result.error ?? null,
      finished_at: new Date(),
    })

    if (result.status === "failed") {
      await notifyRunFailed(container, run.id)
    }

    const output: RunAutomationOutput = {
      run_id: run.id,
      status: result.status,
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
