import { MedusaError, Modules } from "@medusajs/framework/utils"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import { INVENTORY_SYNC_WORKFLOW_ID, PRICE_SYNC_WORKFLOW_ID, PRODUCT_IMPORT_WORKFLOW_ID, RUN_AUTOMATION_WORKFLOW_ID } from "../../types"
import type { NodeDefinition, NodeExecuteArgs, NodeResult } from "../registry"

type RunWorkflowParameters = {
  workflow_id?: string
  input?: unknown
}

type NestedCompensation = { transaction: unknown; transaction_id: string }

export function assertRunnable(workflowId: unknown): asserts workflowId is string {
  if (!workflowId || typeof workflowId !== "string") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "run_workflow: workflow_id is required"
    )
  }
  if (workflowId === INVENTORY_SYNC_WORKFLOW_ID) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "run_workflow: use the Inventory Sync node for inventory imports")
  }
  if (workflowId === PRICE_SYNC_WORKFLOW_ID) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "run_workflow: use the Price Sync node for price imports")
  }
  if (workflowId === PRODUCT_IMPORT_WORKFLOW_ID) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "run_workflow: use the Product Import node for product imports")
  }
  if (workflowId === RUN_AUTOMATION_WORKFLOW_ID) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "run_workflow: an automation cannot run the automation runner"
    )
  }
}

type RunContext = {
  container: NodeExecuteArgs["container"]
  durable?: NodeExecuteArgs["durable"]
}

/**
 * Runs a registered workflow and returns its result.
 *
 * In durable mode the workflow runs the way Medusa runs a workflow nested in
 * another one: if a later node fails for good, the workflow's own
 * compensation (the undo of each of its steps) runs automatically.
 */
export async function runWorkflowById(
  workflowId: unknown,
  input: unknown,
  { container, durable }: RunContext
): Promise<NodeResult> {
  assertRunnable(workflowId)

  const exported = durable ? MedusaWorkflow.getWorkflow(workflowId) : undefined

  if (exported) {
    // One transaction id per attempt: a failed attempt has already undone
    // itself, and a transaction id cannot be reused.
    const transactionId = `${durable!.run_id}:${durable!.node_id}:${durable!.attempt}`
    const { result, transaction } = await exported(container).run({
      input: input as any,
      context: { transactionId },
    })

    return {
      output: result ?? null,
      compensation: {
        transaction: transaction ?? null,
        transaction_id: transactionId,
      } satisfies NestedCompensation,
    }
  }

  const workflowEngine = container.resolve(Modules.WORKFLOW_ENGINE)
  const { result } = await workflowEngine.run(workflowId, {
    input: input as any,
    throwOnError: true,
  })

  return { output: result ?? null }
}

/** Undoes a workflow that `runWorkflowById` started, using its own compensation. */
export async function undoWorkflow(
  workflowId: string | undefined,
  compensation: unknown,
  container: NodeExecuteArgs["container"]
): Promise<void> {
  const nested = compensation as NestedCompensation | undefined
  const exported = workflowId ? MedusaWorkflow.getWorkflow(workflowId) : undefined
  if (!nested || !exported) {
    return
  }

  await exported(container).cancel({
    transaction: nested.transaction as any,
    transactionId: nested.transaction_id,
    container,
    context: { transactionId: nested.transaction_id },
  } as any)
}

/** Runs any workflow registered in the Medusa application, by id. */
export const runWorkflowNode: NodeDefinition<RunWorkflowParameters> = {
  type: "run_workflow",
  label: "Run workflow",
  description:
    "Runs a Medusa workflow by id and outputs its result. In durable mode the workflow is undone if a later node fails.",
  parameters: {
    type: "object",
    required: ["workflow_id"],
    properties: {
      workflow_id: { type: "string", description: "The id of a registered workflow." },
      input: { description: "The workflow's input." },
    },
  },
  execute: ({ parameters, container, durable }) =>
    runWorkflowById(parameters.workflow_id, parameters.input, { container, durable }),
  compensate: ({ parameters, container, compensation }) =>
    undoWorkflow(parameters.workflow_id, compensation, container),
}
