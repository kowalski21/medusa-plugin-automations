import type { MedusaContainer } from "@medusajs/framework/types"
import type { NodeExecuteArgs } from "../nodes/registry"
import { listFrom } from "../nodes/builtin/list-helpers"
import type AutomationModuleService from "../modules/automation/service"
import { AUTOMATION_MODULE, AutomationNode, NodeRun } from "../types"
import { forLog } from "../runner/run-node"
import { seal, unseal } from "./execution-data"
import { resumeWaitingRun } from "./resume"
import { dispatchPreparedRun } from "./dispatch"

export const MAX_LOOP_ITEMS = 1000
const CHECK_MS = 10_000
const MAX_LOOP_BYTES = 10 * 1024 * 1024

type FrozenItems = { items: unknown[]; display: unknown[]; secrets?: string[] }
type Action = { kind: "start"; childId: string } | { kind: "cancel"; childId: string }
  | { kind: "finish"; parentId: string; stepId: string; loopId: string; error?: string }
  | { kind: "fail"; parentId: string; stepId: string; loopId: string; error: string }
type Transition = { patch?: Record<string, any>; value: Action | null }

/** Persist the list and waiting step together; replaying the handler cannot reset its cursor. */
export async function parkLoop(
  container: MedusaContainer, runId: string, node: AutomationNode, stepId: string,
  args: NodeExecuteArgs, base: Omit<NodeRun, "status" | "finished_at">
): Promise<boolean> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const items = listFrom("loop", args.evaluate ? args.evaluate(args.parameters.items) : args.parameters.items, args.input)
  const size = Number(args.parameters.batch_size ?? 1)
  if (items.length > MAX_LOOP_ITEMS) throw new Error(`loop: at most ${MAX_LOOP_ITEMS} items are allowed`)
  if (!Number.isInteger(size) || size < 1 || size > MAX_LOOP_ITEMS) throw new Error("loop: batch_size must be a whole number from 1 to 1000")
  if (Buffer.byteLength(JSON.stringify(items), "utf8") > MAX_LOOP_BYTES) throw new Error("loop: item data exceeds the 10 MB limit")
  const secrets = args.credentials?.checkpointSecrets() ?? []
  const frozen = seal(container, { items, secrets, display: items.map((item) => forLog(args.credentials?.redact(item) ?? item)) })
  return service.mutateRun(runId, async (run, context) => {
    if (["failed", "success", "canceled"].includes(run.status)) return { value: false }
    let [loop] = await service.listAutomationLoops({ parent_run_id: runId, node_id: node.id }, { take: 1 }, context)
    if (!loop) loop = await service.createAutomationLoops({
      parent_run_id: runId, node_id: node.id, step_id: stepId, items: frozen,
      batch_size: size, total: Math.ceil(items.length / size), next_check_at: new Date(),
    }, context)
    const entry: NodeRun = {
      ...base, status: "waiting", finished_at: new Date().toISOString(),
      loop: { id: loop.id, total: loop.total, completed: loop.cursor, active_child_id: loop.active_child_id },
    }
    const logs: NodeRun[] = run.node_runs?.items ?? []
    return { value: true, patch: {
      status: "waiting", waiting_until: null, reminder_at: null, wait_step_id: stepId,
      wait_checkpoint: seal(container, { stepId, input: args.input }),
      redaction_data: seal(container, { values: secrets }),
      node_runs: { items: [...logs.filter((item) => item.node_id !== node.id), entry] },
    } }
  })
}

/** Each transaction schedules at most one child. Engine calls happen after the commit. */
export async function advanceLoop(container: MedusaContainer, id: string): Promise<void> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const action = await service.mutateLoop<Action | null>(id, async (loop, context) => {
    if (loop.status !== "active" || (loop.next_check_at && new Date(loop.next_check_at).getTime() > Date.now())) return { value: null }
    return service.mutateRun<Transition>(loop.parent_run_id, async (parent, context) => {
      const next = { next_check_at: new Date(Date.now() + CHECK_MS) }
      if (["failed", "canceled"].includes(parent.status)) return { value: {
        patch: { status: parent.status === "canceled" ? "canceled" : "failed", next_check_at: null },
        value: loop.active_child_id ? { kind: "cancel", childId: loop.active_child_id } as Action : null,
      } }
      if (parent.status !== "waiting" || parent.wait_step_id !== loop.step_id || parent.resume_command) {
        return { value: { patch: loop.cursor >= loop.total ? { status: "success", next_check_at: null } : next, value: null } }
      }
      let cursor = loop.cursor
      if (loop.active_child_id) {
        const child = await service.retrieveAutomationRun(loop.active_child_id, {}, context)
        if (child.status === "running" || child.status === "waiting") return { value: { patch: next, value: null } }
        if (child.status !== "success") return { value: { patch: next, value: {
          kind: "fail", parentId: parent.id, stepId: loop.step_id, loopId: id,
          error: `Loop iteration ${cursor + 1} failed (run ${child.id}): ${child.error ?? child.status}`,
        } as Action } }
        if (!child.result_data) throw new Error(`Loop iteration ${child.id} has no complete result`)
        cursor++
      }
      if (cursor >= loop.total) return {
        patch: { node_runs: { items: (parent.node_runs?.items ?? []).map((item: NodeRun) => item.node_id === loop.node_id ? { ...item, loop: { id, total: loop.total, completed: cursor, active_child_id: null } } : item) } },
        value: { patch: { ...next, cursor, active_child_id: null }, value: {
        kind: "finish", parentId: parent.id, stepId: loop.step_id, loopId: id,
      } as Action } }
      const snapshot = await service.retrieveAutomationLoop(id, { select: ["id", "items"] }, context)
      const frozen = unseal<FrozenItems>(container, snapshot.items)
      const offset = cursor * loop.batch_size
      const input = loop.batch_size === 1 ? frozen.items[offset] : frozen.items.slice(offset, offset + loop.batch_size)
      const display = loop.batch_size === 1 ? frozen.display[offset] : frozen.display.slice(offset, offset + loop.batch_size)
      const trigger = {
        type: "automation" as const, data: input,
        parent: { automation_id: parent.automation_id, run_id: parent.id, node_id: loop.node_id, chain: parent.trigger.parent?.chain ?? [] },
        loop: { parent_run_id: parent.id, node_id: loop.node_id, index: cursor, total: loop.total },
      }
      const child = await service.createAutomationRuns({
        automation_id: parent.automation_id, execution_mode: "durable", version: parent.version,
        scope_id: loop.node_id, loop_id: id, iteration: cursor, start_key: `${parent.id}:${loop.node_id}:${cursor}`,
        status: "running", node_runs: { items: [] }, trigger: { ...trigger, data: display },
        input_data: seal(container, trigger), redaction_data: seal(container, { values: frozen.secrets ?? [] }), start_pending: true, start_retry_at: new Date(),
      }, context)
      const logs: NodeRun[] = parent.node_runs?.items ?? []
      return {
        patch: { node_runs: { items: logs.map((item) => item.node_id === loop.node_id ? {
          ...item, loop: { id, total: loop.total, completed: cursor, active_child_id: child.id },
        } : item) } },
        value: { patch: { ...next, cursor, active_child_id: child.id }, value: { kind: "start", childId: child.id } as Action },
      }
    }, context)
  })
  if (!action) return
  if (action.kind === "start") {
    // The run's start command is persisted, so interruption here is recoverable.
    void dispatchPreparedRun(container, action.childId).catch((error) => container.resolve("logger").error(`Loop child dispatch: ${error.message}`))
    return
  }
  if (action.kind === "cancel") {
    const { cancelRun } = require("./cancel") as typeof import("./cancel")
    await cancelRun(container, action.childId)
    return
  }
  const outputs: unknown[] = []
  const display: unknown[] = []
  let resultError = action.error
  if (action.kind === "finish") {
    const controller = await service.retrieveAutomationLoop(id, { select: ["id", "total"] })
    let bytes = 2
    // Read bounded pages and stop as soon as the collection budget is exceeded.
    for (let skip = 0; !resultError && skip < controller.total; skip += 25) {
      const children = await service.listAutomationRuns({ loop_id: id }, {
        select: ["id", "iteration", "status", "result_data", "node_runs"], take: 25, skip, order: { iteration: "ASC" },
      })
      if (!children.length) break
      for (const child of children) {
        if (child.status !== "success" || !child.result_data) { resultError = `Iteration ${child.iteration! + 1} has no complete result`; break }
        const output = unseal<{ output: unknown }>(container, child.result_data).output
        bytes += Buffer.byteLength(JSON.stringify(output ?? null), "utf8") + 1
        if (bytes > MAX_LOOP_BYTES) { resultError = "Loop results exceed the 10 MB limit"; break }
        outputs.push(output)
        display.push(((child.node_runs as { items?: NodeRun[] })?.items ?? []).at(-1)?.output)
      }
    }
    if (!resultError && outputs.length !== controller.total) resultError = "The loop is missing an iteration result"
  }
  const accepted = await resumeWaitingRun(container, { id: action.parentId, wait_step_id: action.stepId }, {
    output: resultError ? undefined : outputs, displayOutput: display, branch: "done", ...(resultError ? { error: resultError } : {}),
  })
  if (accepted) await service.mutateLoop(id, (loop) => ({
    value: undefined,
    ...(loop.status === "active" ? { patch: { status: resultError ? "failed" : "success", next_check_at: null } } : {}),
  }))
}

export async function advanceDueLoops(container: MedusaContainer): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const due = await service.listAutomationLoops({ status: "active", next_check_at: { $lte: new Date() } }, { select: ["id"], take: 100, order: { next_check_at: "ASC" } })
  for (const loop of due) {
    try { await advanceLoop(container, loop.id) }
    catch (error) { container.resolve("logger").error(`Loop ${loop.id} could not advance: ${(error as Error).message}`) }
  }
  return due.length
}

/** Advance a controller right after its child ends instead of waiting for the next job tick. The job stays the recovery path. */
export function nudgeLoop(container: MedusaContainer, loopId: string | null | undefined): void {
  if (!loopId) return
  void advanceLoop(container, loopId).catch((error) =>
    container.resolve("logger").error(`Loop ${loopId} could not advance: ${(error as Error).message}`)
  )
}
