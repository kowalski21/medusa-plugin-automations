import { AUTOMATION_MODULE } from "../types"
import type AutomationModuleService from "../modules/automation/service"
import type { NodeExecuteArgs, NodeResult } from "../nodes/registry"
import { stateId } from "../nodes/builtin/state"
import { seal, unseal } from "./execution-data"

/** Commit the claim before dispatch. A crash between dispatch and checkpoint
 * leaves an uncertain claim that must never cause another side effect. */
export async function guardedWorkflow(
  args: Pick<NodeExecuteArgs, "container" | "durable" | "automation">,
  invoke: () => Promise<NodeResult>,
  retrySafe: boolean,
  key?: string,
): Promise<NodeResult> {
  const { container, durable, automation } = args
  if (!durable) return invoke()
  const service = container.resolve<AutomationModuleService>(AUTOMATION_MODULE)
  const token = JSON.stringify([durable.run_id, durable.node_id])
  const id = stateId(automation.id, "workflow-execution", token)
  const custom = key && stateId(automation.id, "workflow-key", JSON.stringify([durable.node_id, key]))
  const existing = await service.withAutomationLock(automation.id, async (_, context) => {
    const db = context.transactionManager
    const [previous] = await db.execute("select payload from automation_state where id = ?", [id])
    if (previous) {
      if (previous.payload === "pending")
        throw new Error("Workflow already dispatched. Check the previous transaction before retrying.")
      return unseal<NodeResult>(container, previous.payload)
    }
    if (custom) {
      const [other] = await db.execute("select payload from automation_state where id = ?", [custom])
      if (other && other.payload !== id)
        throw new Error("This workflow key was already used by a different run")
      if (!other)
        await db.execute("insert into automation_state (id, automation_id, payload) values (?, ?, ?)", [
          custom,
          automation.id,
          id,
        ])
    }
    await db.execute("insert into automation_state (id, automation_id, payload) values (?, ?, 'pending')", [
      id,
      automation.id,
    ])
  })
  if (existing) return { ...existing, logs: [...(existing.logs ?? []), "Reused the saved workflow result"] }
  let result: NodeResult
  try {
    result = await invoke()
  } catch (error) {
    if (retrySafe)
      await service.withAutomationLock(automation.id, async (_, context) => {
        await context.transactionManager.execute(
          "delete from automation_state where id = ? and payload = 'pending'",
          [id],
        )
      })
    throw error
  }
  const payload = seal(container, result)
  await service.withAutomationLock(automation.id, async (_, context) => {
    await context.transactionManager.execute(
      "update automation_state set payload = ?, updated_at = now() where id = ?",
      [payload, id],
    )
  })
  return result
}
