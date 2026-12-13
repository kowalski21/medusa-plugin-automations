import {
  DistributedTransaction,
  TransactionOrchestrator,
  WorkflowManager,
  type TransactionCheckpoint,
} from "@medusajs/framework/orchestration"
import { guardedWorkflow } from "../../durable/workflow-claim"
import { getWorkflowDetail } from "../../discovery/catalog"
import { validateAgainstSchema } from "../../discovery/validate-input"
import { authorizeWorkflow, workflowPreset } from "../../discovery/workflow-presets"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import {
  INVENTORY_SYNC_WORKFLOW_ID,
  PRICE_SYNC_WORKFLOW_ID,
  PRODUCT_IMPORT_WORKFLOW_ID,
  RUN_AUTOMATION_WORKFLOW_ID,
} from "../../types"
import type { NodeDefinition, NodeExecuteArgs, NodeResult } from "../registry"

type RunWorkflowParameters = {
  workflow_id?: string
  input?: unknown
  require_approval?: boolean
  idempotency_key?: string
  each?: boolean
  output_fields?: Record<string, string>
}

type NestedCompensation = { transaction: unknown; transaction_id: string }

export function assertRunnable(workflowId: unknown): asserts workflowId is string {
  if (!workflowId || typeof workflowId !== "string") {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "run_workflow: workflow_id is required")
  }
  if (workflowId === INVENTORY_SYNC_WORKFLOW_ID) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "run_workflow: use the Inventory Sync node for inventory imports",
    )
  }
  if (workflowId === PRICE_SYNC_WORKFLOW_ID) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "run_workflow: use the Price Sync node for price imports",
    )
  }
  if (workflowId === PRODUCT_IMPORT_WORKFLOW_ID) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "run_workflow: use the Product Import node for product imports",
    )
  }
  if (workflowId === RUN_AUTOMATION_WORKFLOW_ID) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "run_workflow: an automation cannot run the automation runner",
    )
  }
}

type RunContext = {
  owner?: string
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
  { container, durable, owner }: RunContext,
): Promise<NodeResult> {
  assertRunnable(workflowId)
  authorizeWorkflow(workflowId, owner, durable?.approved)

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
      logs: [`Nested transaction ${transactionId}. Rollback depends on workflow step handlers.`],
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

  return { output: result ?? null, logs: ["No nested compensation available"] }
}

/** Undoes a workflow that `runWorkflowById` started, using its own compensation. */
export async function undoWorkflow(
  workflowId: string | undefined,
  compensation: unknown,
  container: NodeExecuteArgs["container"],
): Promise<void> {
  const nested = compensation as NestedCompensation | undefined
  const exported = workflowId ? MedusaWorkflow.getWorkflow(workflowId) : undefined
  if (!nested) return
  if (!exported) throw new Error("Workflow unavailable for compensation")

  // Non-stored workflows have no transaction to load by ID after a worker
  // restart. Rebuild the saved step instances just as orchestration does on load.
  const saved = nested.transaction as TransactionCheckpoint & { getFlow?: unknown }
  let transaction = nested.transaction
  if (saved?.flow && !saved.getFlow) {
    const workflow = WorkflowManager.getWorkflows().get(workflowId!)
    if (
      !workflow ||
      saved.flow.modelId !== workflowId ||
      saved.flow.transactionId !== nested.transaction_id
    ) {
      throw new Error("Workflow compensation checkpoint mismatch")
    }
    const [steps] = TransactionOrchestrator.buildSteps(saved.flow.definition, saved.flow.steps)
    transaction = new DistributedTransaction(
      { ...saved.flow, steps },
      workflow.handler(container, { transactionId: nested.transaction_id }),
      undefined,
      saved.errors,
      saved.context,
    )
  }
  await exported(container).cancel({
    transaction,
    transactionId: nested.transaction_id,
    container,
    context: { transactionId: nested.transaction_id },
  } as any)
}

async function undoBatch(
  id: string | undefined,
  entries: unknown[],
  container: NodeExecuteArgs["container"],
) {
  const failures: unknown[] = []
  for (const entry of [...entries].reverse()) {
    try {
      await undoWorkflow(id, entry, container)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length)
    throw new AggregateError(failures, `Failed to cancel ${failures.length} workflow transaction(s)`)
}

/** Runs any workflow registered in the Medusa application, by id. */
export const runWorkflowNode: NodeDefinition<RunWorkflowParameters> = {
  type: "run_workflow",
  label: "Run workflow",
  description:
    "Runs a Medusa workflow by id and outputs its result. Durable rollback depends on the registered workflow and its step handlers.",
  parameters: {
    type: "object",
    required: ["workflow_id"],
    properties: {
      workflow_id: { type: "string", description: "The id of a registered workflow." },
      require_approval: { type: "boolean" },
      idempotency_key: { type: "string" },
      each: { type: "boolean" },
      output_fields: { type: "object", additionalProperties: { type: "string" } },
      input: { description: "The workflow's input." },
    },
  },
  check: (p) => {
    if (typeof p.workflow_id !== "string" || p.workflow_id.startsWith("=")) return []
    try {
      inspectWorkflow(p, false)
    } catch (error) {
      return [(error as Error).message]
    }
    return []
  },
  execute: executeSelectedWorkflow,
  compensate: async ({ parameters, container, compensation }) => {
    const entries = Array.isArray(compensation) ? compensation : [compensation]
    await undoBatch(parameters.workflow_id, entries, container)
  },
}

export function inspectWorkflow(p: RunWorkflowParameters, resolved: boolean) {
  assertRunnable(p.workflow_id)
  const detail = getWorkflowDetail(p.workflow_id)
  if (!detail) throw new Error(`Workflow "${p.workflow_id}" is not registered`)
  if (workflowPreset(p.workflow_id)?.disabled) throw new Error("Workflow is disabled")
  if (
    p.each &&
    !Array.isArray(p.input) &&
    (resolved || typeof p.input !== "string" || !p.input.startsWith("="))
  ) {
    throw new Error("parameters.input: expected an array of workflow inputs")
  }
  if (
    resolved &&
    p.idempotency_key !== undefined &&
    (typeof p.idempotency_key !== "string" || !p.idempotency_key.trim())
  ) {
    throw new Error("The workflow key must be a non-empty string")
  }
  if (
    resolved &&
    ((p.each !== undefined && typeof p.each !== "boolean") ||
      (p.require_approval !== undefined && typeof p.require_approval !== "boolean"))
  ) {
    throw new Error("each and require_approval must be booleans")
  }
  if (
    p.output_fields !== undefined &&
    (!p.output_fields ||
      typeof p.output_fields !== "object" ||
      Array.isArray(p.output_fields) ||
      Object.entries(p.output_fields).some(
        ([name, path]) => !name.trim() || typeof path !== "string" || !path.trim(),
      ))
  ) {
    throw new Error("Output fields must point to non-empty paths")
  }
  const values = p.each && Array.isArray(p.input) ? p.input : [p.input]
  if (detail.input) {
    const errors = values.flatMap((value, i) =>
      validateAgainstSchema(
        value === undefined ? {} : value,
        detail.input!,
        detail.definitions,
        p.each ? `parameters.input[${i}]` : "parameters.input",
        0,
        resolved,
      ),
    )
    if (errors.length) throw new Error(errors.join("\n"))
  }
  return { detail, values }
}

function project(value: unknown, fields?: Record<string, string>) {
  if (!fields || !Object.keys(fields).length) return value
  return Object.fromEntries(
    Object.entries(fields).map(([name, path]) => [
      name,
      path
        .split(".")
        .reduce<any>(
          (current, key) =>
            current != null && Object.prototype.hasOwnProperty.call(current, key) ? current[key] : null,
          value,
        ),
    ]),
  )
}

export async function executeSelectedWorkflow(
  args: NodeExecuteArgs<RunWorkflowParameters>,
): Promise<NodeResult> {
  const { parameters: p, automation, durable, container } = args
  const { detail, values } = inspectWorkflow(p, true)
  authorizeWorkflow(detail.id, automation.id, durable?.approved)
  if (p.require_approval && !durable?.approved)
    throw new Error("Connect the approved output of Human approval")
  if (p.idempotency_key && !durable) throw new Error("Custom workflow keys require durable execution")
  return guardedWorkflow(
    args,
    async () => {
      const done: NodeResult[] = []
      try {
        for (const input of values) {
          const nested =
            durable && p.each ? { ...durable, node_id: durable.node_id + ":" + done.length } : durable
          done.push(
            await runWorkflowById(detail.id, input, { owner: automation.id, container, durable: nested }),
          )
        }
      } catch (error) {
        await undoBatch(
          detail.id,
          done.map((r) => r.compensation),
          container,
        )
        throw error
      }
      const outputs = done.map((r) => project(r.output, p.output_fields))
      return {
        output: p.each ? outputs : outputs[0],
        compensation: p.each
          ? done.some((r) => r.compensation)
            ? done.map((r) => r.compensation)
            : undefined
          : done[0]?.compensation,
        logs: done.flatMap((r) => r.logs ?? []),
      }
    },
    !!detail.retry_safe,
    p.idempotency_key,
  )
}
