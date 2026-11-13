import { WorkflowManager } from "@medusajs/framework/orchestration"
import { DURABLE_WORKFLOW_PREFIX, RUN_AUTOMATION_WORKFLOW_ID } from "../types"

export type RuntimeWorkflow = {
  id: string
  /** Steps in the order the workflow declares them. */
  steps: { name: string; compensable: boolean }[]
  required_modules: string[]
}

type FlowNode = { action?: string; next?: FlowNode | FlowNode[] }

function collectSteps(
  node: FlowNode | FlowNode[] | undefined,
  into: string[]
) {
  if (!node) {
    return
  }
  if (Array.isArray(node)) {
    node.forEach((child) => collectSteps(child, into))
    return
  }
  if (node.action && node.action !== "_root" && !into.includes(node.action)) {
    into.push(node.action)
  }
  collectSteps(node.next, into)
}

/**
 * Workflows registered in this process. The registry has the id, the steps
 * and which of them can be undone, but not the input and output types:
 * those only exist in TypeScript (see `extract.ts`).
 */
export function listRuntimeWorkflows(): RuntimeWorkflow[] {
  const workflows: Map<string, any> = WorkflowManager.getWorkflows()
  const result: RuntimeWorkflow[] = []

  for (const [id, definition] of workflows) {
    // the plugin's own workflows are not something to call from a node
    if (id === RUN_AUTOMATION_WORKFLOW_ID || id.startsWith(DURABLE_WORKFLOW_PREFIX)) {
      continue
    }
    // Medusa wraps every scheduled job in a workflow named `job-<name>`
    if (id.startsWith("job-")) {
      continue
    }

    const names: string[] = []
    collectSteps(definition.flow_, names)

    result.push({
      id,
      steps: names.map((name) => ({
        name,
        compensable: Boolean(definition.handlers_?.get(name)?.compensate),
      })),
      required_modules: [...(definition.requiredModules ?? [])],
    })
  }

  return result.sort((a, b) => a.id.localeCompare(b.id))
}
