import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import type { ProposedAction } from "./ai-agent"
import { isObject } from "./list-helpers"
import { runWorkflowById, undoWorkflow } from "./run-workflow"

type ApplyParameters = { allowed_workflows?: string[] }
type Done = { id: string; workflow_id: string; compensation: unknown }

const refuse = (message: string, type: string = MedusaError.Types.INVALID_DATA): never => {
  throw new MedusaError(type, `agent_apply_actions: ${message}`)
}

const listOf = (value: unknown) => (Array.isArray(value) ? value.map((entry) => String(entry).trim()).filter(Boolean) : [])

/**
 * Runs what an AI Agent proposed, once a person has approved it. It takes the output of a Human approval node's
 * `approved` output, and refuses anything else. It runs only the workflows listed here, whatever the agent proposed,
 * so a proposal cannot reach a workflow its author did not mean to allow.
 */
export const agentApplyActions: NodeDefinition<ApplyParameters> = {
  type: "agent_apply_actions",
  label: "Apply Agent Actions",
  description: "Runs the actions an AI Agent proposed, after a person approved them. Connect it to the approved output of a Human approval node that follows the agent. Durable mode only.",
  durableOnly: true,
  outputs: ["applied", "failed"],
  parameters: {
    type: "object",
    required: ["allowed_workflows"],
    properties: {
      allowed_workflows: { type: "array", items: { type: "string" }, title: "Workflows it may run", description: "The ids of the workflows this node will run. An action for any other workflow is refused and nothing runs." },
    },
  },
  check: ({ allowed_workflows }) => (Array.isArray(allowed_workflows) && !listOf(allowed_workflows).length ? ["parameters.allowed_workflows: list at least one workflow"] : []),
  execute: async ({ parameters, input, container, durable, automation }) => {
    const allowed = listOf(parameters.allowed_workflows)
    if (!allowed.length) return refuse("list the workflows this node may run")
    if (!isObject(input) || !isObject(input.approval) || input.approval.approved !== true) {
      return refuse("nothing was approved. Connect this node to the approved output of a Human approval node", MedusaError.Types.NOT_ALLOWED)
    }
    const actions = Array.isArray(input.proposed_actions) ? input.proposed_actions as ProposedAction[] : []
    for (const action of actions) {
      if (!isObject(action) || typeof action.id !== "string" || typeof action.workflow_id !== "string") return refuse("the proposed actions are malformed")
      // Everything is checked before the first action runs, so a refusal never leaves half of them done.
      if (!allowed.includes(action.workflow_id)) return refuse(`the agent proposed the workflow "${action.workflow_id}", which this node may not run`, MedusaError.Types.NOT_ALLOWED)
    }

    const done: Done[] = []
    const applied: { id: string; workflow_id: string; result: unknown }[] = []
    let failure: { id: string; workflow_id: string; error: string } | undefined
    for (const action of actions) {
      try {
        // Each action has its own transaction, so a replay of this node does not collide with, or repeat, another.
        const result = await runWorkflowById(action.workflow_id, action.input, { owner: automation.id, container, durable: durable && { ...durable, node_id: `${durable.node_id}:${action.id}` } })
        applied.push({ id: action.id, workflow_id: action.workflow_id, result: result.output })
        done.push({ id: action.id, workflow_id: action.workflow_id, compensation: result.compensation })
      } catch (error) {
        failure = { id: action.id, workflow_id: action.workflow_id, error: (error as Error)?.message ?? String(error) }
        break
      }
    }
    // A failure ends the node without an error: an error would be retried, and the actions already done would run twice.
    const skipped = failure ? actions.slice(applied.length + 1).map((action) => action.id) : []
    return {
      branch: failure ? "failed" : "applied",
      output: { status: failure ? "failed" : "applied", count: applied.length, applied, ...(failure ? { failed: failure, skipped } : {}), approval: input.approval },
      logs: [failure ? `Applied ${applied.length} of ${actions.length} action(s); ${failure.id} failed: ${failure.error}` : `Applied ${applied.length} action(s)`],
      compensation: done,
    }
  },
  compensate: async ({ container, compensation }) => {
    for (const entry of [...((compensation as Done[] | undefined) ?? [])].reverse()) await undoWorkflow(entry.workflow_id, entry.compensation, container)
  },
}
