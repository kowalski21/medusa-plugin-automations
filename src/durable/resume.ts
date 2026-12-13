import { randomUUID } from "node:crypto"
import { ContainerRegistrationKeys, Modules, TransactionStepStatus } from "@medusajs/framework/utils"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "../modules/automation/service"
import { getNode } from "../nodes"
import { AUTOMATION_MODULE, NodeRun } from "../types"
import { forLog } from "../runner/run-node"
import { ensureVersionCompiled } from "./registry"
import { seal, unseal } from "./execution-data"

type WaitingRun = { id: string; wait_step_id?: string | null }
export type ResumeResult = { output?: unknown; branch?: string; error?: string; displayOutput?: unknown }
type ResumeCommand = { token: string; stepId: string; output?: unknown; branch: string; skipped?: boolean; error?: string }
export type WaitCheckpoint = { stepId: string; input: unknown; match?: { field?: string; expected?: unknown } }

/** Old waits without a checkpoint can only continue if their log was lossless. */
export function checkpointInput(container: MedusaContainer, run: any, waiting: NodeRun): unknown {
  if (run.wait_checkpoint) {
    const checkpoint = unseal<WaitCheckpoint>(container, run.wait_checkpoint)
    if (checkpoint.stepId !== run.wait_step_id) throw new Error("The wait checkpoint does not match the waiting step")
    return checkpoint.input
  }
  const value = waiting.input
  const text = JSON.stringify(value)
  if (text?.includes("[credential]") || text?.includes("[truncated:") || text?.includes("[not serialisable]")) {
    throw new Error("This older wait has no complete checkpoint. Cancel it and run the automation again")
  }
  return value
}

/** Accept exactly one decision for the expected wait and durably queue its delivery. */
export async function resumeWaitingRun(
  container: MedusaContainer,
  run: WaitingRun,
  result: ResumeResult | ((input: unknown) => ResumeResult) = {}
): Promise<boolean> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const accepted = await service.mutateRun(run.id, (current) => {
    if (current.status !== "waiting" || !run.wait_step_id || current.wait_step_id !== run.wait_step_id || current.resume_command || current.version === null) {
      return { value: false }
    }
    const items: NodeRun[] = current.node_runs?.items ?? []
    const waiting = items.find((item) => item.status === "waiting")
    if (!waiting) return { value: false }
    const input = checkpointInput(container, current, waiting)
    const resolved = waiting.node_type === "debounce"
      ? { branch: current.wait_key ? "latest" : "superseded" } as ResumeResult
      : typeof result === "function" ? result(input) : result
    const display = typeof result === "function" ? result(waiting.input) : result
    const output = "output" in resolved ? resolved.output : input
    const command: ResumeCommand = { token: randomUUID(), stepId: current.wait_step_id, output, branch: resolved.branch ?? "main", ...(resolved.error ? { error: resolved.error } : {}) }
    return {
      value: true,
      patch: {
        status: "running", waiting_until: null, wait_key: null, reminder_at: null,
        ...(resolved.error ? { error: resolved.error } : items.some(item=>item.node_type==="return_data" && item.status==="success") ? {} : { result_data: seal(container, { output }) }),
        resume_command: seal(container, command), resume_retry_at: new Date(),
        node_runs: { items: items.map((item) => {
          if (item !== waiting) return item
          const { pending, ...rest } = item
          return { ...rest, status: resolved.error ? "failed" : "success", ...(resolved.error ? { error: resolved.error } : {}), output: forLog("displayOutput" in display ? display.displayOutput : "output" in display ? display.output : waiting.input), branch: command.branch, finished_at: new Date().toISOString() }
        }) },
      },
    }
  })
  if (accepted) await deliverResumeCommand(container, run.id)
  // Accepted means persisted, including when the engine is temporarily unavailable.
  return accepted
}

/** A short lease prevents concurrent deliveries; a crashed worker's lease expires. */
export async function deliverResumeCommand(container: MedusaContainer, runId: string): Promise<boolean> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const claimed = await service.mutateRun(runId, (run) => {
    if (!run.resume_command || (run.resume_retry_at && new Date(run.resume_retry_at).getTime() > Date.now())) return { value: null }
    return { value: run, patch: { resume_retry_at: new Date(Date.now() + 60_000) } }
  })
  if (!claimed) return false
  const encoded = claimed.resume_command
  try {
    const command = unseal<ResumeCommand>(container, encoded)
    const workflowId = await ensureVersionCompiled(service, claimed.automation_id, claimed.version, claimed.scope_id)
    const engine = container.resolve(Modules.WORKFLOW_ENGINE)
    // Medusa rejects a second setStepSuccess call. Inspect persisted engine state
    // to acknowledge a decision whose first delivery succeeded before a crash.
    let flow: any
    if (engine.getRunningTransaction) {
      try {
        const transaction: any = await engine.getRunningTransaction(workflowId, runId)
        flow = transaction?.getFlow()
      } catch (error) {
        // Finished transactions leave Redis; the persisted execution is the
        // authoritative acknowledgement after the live transaction is removed.
        if (!engine.listWorkflowExecutions) throw error
        const [execution] = await engine.listWorkflowExecutions(
          { workflow_id: workflowId, transaction_id: runId },
          { take: 1, order: { created_at: "DESC" } }
        )
        if (!execution) throw error
        flow = execution.execution
      }
    }
    const step = Object.values(flow?.steps ?? {}).find((entry: any) => entry.definition?.action === command.stepId) as any
    const alreadyAccepted = command.error
      ? step?.invoke.status === TransactionStepStatus.PERMANENT_FAILURE
      : step?.invoke.status === TransactionStepStatus.OK
    if (!alreadyAccepted && command.error) await engine.setStepFailure({
      idempotencyKey: { action: "invoke", transactionId: runId, stepId: command.stepId, workflowId },
      stepResponse: new Error(command.error),
      options: { throwOnError: false, forcePermanentFailure: true },
    })
    if (!alreadyAccepted && !command.error) await engine.setStepSuccess({
      idempotencyKey: { action: "invoke", transactionId: runId, stepId: command.stepId, workflowId },
      stepResponse: new StepResponse({ skipped: command.skipped ?? false, output: command.output, branch: command.branch }),
      options: { throwOnError: false },
    })
    await service.mutateRun(runId, (run) => ({
      value: true,
      ...(run.resume_command === encoded ? { patch: {
        resume_command: null, resume_retry_at: null,
        ...(run.wait_step_id === command.stepId ? { wait_step_id: null, wait_checkpoint: null } : {}),
      } } : {}),
    }))
    return true
  } catch (error) {
    container.resolve(ContainerRegistrationKeys.LOGGER).error(`Automation run ${runId} resume delivery will be retried: ${(error as Error).message}`)
    // Keep the command and its decision. Never restore an old waiting state.
    return false
  }
}

export async function deliverPendingResumes(container: MedusaContainer): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const runs = await service.listAutomationRuns({ resume_retry_at: { $lte: new Date() } }, { take: 100, order: { resume_retry_at: "ASC" } })
  let delivered = 0
  for (const run of runs) if (await deliverResumeCommand(container, run.id)) delivered++
  return delivered
}

export function timeoutResultFor(waiting: NodeRun, input: unknown = waiting.input): ResumeResult {
  const definition = getNode(waiting.node_type)
  if (definition?.timeoutResult) return definition.timeoutResult(input)
  return {}
}

/** Only consider waits already parked at receipt. Resuming can itself create more waits. */
export async function resumeEventWaits(container: MedusaContainer, name: string, data: unknown) {
  const service = container.resolve<AutomationModuleService>(AUTOMATION_MODULE)
  const received = new Date()
  let cursor: string | undefined
  while (true) {
    const runs = await service.listAutomationRuns({
      status: "waiting", wait_key: "event:" + name, waiting_until: { $gt: received },
      updated_at: { $lte: received }, ...(cursor ? { id: { $gt: cursor } } : {}),
    }, { take: 100, order: { id: "ASC" } })
    for (const run of runs) {
      try {
        if (!run.wait_checkpoint) continue
        const { match } = unseal<WaitCheckpoint>(container, run.wait_checkpoint)
        if (!match) continue
        if (match.field && (!data || typeof data !== "object" || !Object.hasOwn(data, match.field) ||
          (data as Record<string, unknown>)[match.field] !== match.expected)) continue
        await resumeWaitingRun(container, run, input => ({
          output: { input, event: { name, data } }, branch: "matched", displayOutput: { input, event: { name } },
        }))
      } catch (error) {
        container.resolve(ContainerRegistrationKeys.LOGGER).error(`Event resume for ${run.id} failed: ${(error as Error).message}`)
      }
    }
    if (runs.length < 100) break
    cursor = runs[runs.length - 1].id
  }
}
