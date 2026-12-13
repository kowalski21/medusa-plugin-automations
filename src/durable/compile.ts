import { setTimeout as delay } from "node:timers/promises"
import { checkValue } from "../automation-contract"
import { stateId } from "../nodes/builtin/state"
import { attachmentRunner } from "../runner/attachments"
import {
  StepResponse,
  WorkflowData,
  WorkflowResponse,
  createStep,
  createWorkflow,
  transform,
} from "@medusajs/framework/workflows-sdk"
import { MedusaWorkflow } from "@medusajs/framework/workflows-sdk"
import { WorkflowManager } from "@medusajs/framework/orchestration"
import { loopScopes } from "../runner/loop-scopes"
import { nudgeLoop, parkLoop } from "./loops"
import { seal, unseal } from "./execution-data"
import { CredentialSession } from "../credentials"
import { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { notifyRunFailed } from "../failure-handler"
import AutomationModuleService from "../modules/automation/service"
import { getNode } from "../nodes"
import { buildExpressionContext, continuesOnError, errorContinuation, forLog, makeEvaluate, resolveNodeParameters } from "../runner/run-node"
import { TRIGGER_NODE_TYPE, validateGraph } from "../runner/validate-graph"
import {
  AUTOMATION_MODULE,
  AutomationGraph,
  AutomationNode,
  AutomationTrigger,
  DURABLE_WORKFLOW_PREFIX,
  NodeRun,
} from "../types"

/** What every durable run is started with. */
export type DurableRunInput = {
  run_id: string
  automation_id: string
  version: number
  started_at: string
  trigger: AutomationTrigger
}

/** What a node step returns. `skipped` means its branch was not taken. */
export type DurableStepOutput = {
  skipped: boolean
  output?: unknown
  branch?: string
}

type StepData = {
  run: DurableRunInput
  /** Results of the node's ancestors, by node id. */
  ups: Record<string, DurableStepOutput | undefined>
}

type CompensationData = {
  run_id: string
  input: unknown
  output: unknown
  compensation?: unknown
  parameters: Record<string, any>
  trigger: AutomationTrigger
  automation: { id: string; name: string }
}

export const durableWorkflowName = (automationId: string, version: number, scopeId?: string | null) =>
  `${DURABLE_WORKFLOW_PREFIX}${automationId}-v${version}${scopeId ? `-loop-${scopeId}` : ""}`

export const durableStepName = (workflowName: string, nodeId: string) =>
  `${workflowName}--${nodeId}`

export const isDurableVersionRegistered = (name: string) =>
  Boolean(WorkflowManager.getWorkflow(name))

/** Removes a compiled version from this process. */
export function unregisterDurableVersion(name: string) {
  WorkflowManager.unregister(name)
  MedusaWorkflow.unregisterWorkflow(name)
}

/**
 * Nodes reachable from the trigger, in an order where every node comes after
 * the nodes that feed it. Nodes the trigger cannot reach never run.
 */
function orderedReachableNodes(graph: AutomationGraph): AutomationNode[] {
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]))
  const start = graph.nodes.find((node) => node.type === TRIGGER_NODE_TYPE)!

  const reachable = new Set<string>([start.id])
  const stack = [start.id]
  while (stack.length) {
    const id = stack.pop()!
    for (const connection of graph.connections) {
      if (connection.source === id && !reachable.has(connection.target)) {
        reachable.add(connection.target)
        stack.push(connection.target)
      }
    }
  }

  const pending = new Map<string, number>()
  for (const id of reachable) {
    pending.set(
      id,
      graph.connections.filter(
        (c) => c.target === id && reachable.has(c.source)
      ).length
    )
  }

  const ordered: AutomationNode[] = []
  const ready = graph.nodes.filter((node) => pending.get(node.id) === 0)
  while (ready.length) {
    const node = ready.shift()!
    ordered.push(node)
    for (const connection of graph.connections) {
      if (connection.source === node.id && reachable.has(connection.target)) {
        const remaining = pending.get(connection.target)! - 1
        pending.set(connection.target, remaining)
        if (remaining === 0) {
          ready.push(nodesById.get(connection.target)!)
        }
      }
    }
  }

  return ordered
}

function ancestorsOf(graph: AutomationGraph, nodeId: string): Set<string> {
  const found = new Set<string>()
  const stack = [nodeId]
  while (stack.length) {
    const id = stack.pop()!
    for (const connection of graph.connections) {
      if (connection.target === id && !found.has(connection.source)) {
        found.add(connection.source)
        stack.push(connection.source)
      }
    }
  }
  return found
}

/** Adds or replaces a node's entry in the run log. Nodes run one at a time. */
async function recordNodeRun(
  service: AutomationModuleService,
  runId: string,
  entry: NodeRun,
  patch: Record<string, unknown> = {}
) {
  return service.mutateRun(runId, async (run, context) => {
    if (["canceled", "failed", "success"].includes(run.status)) return { value: false }
    if (entry.node_type === "debounce" && patch.wait_key) {
      const db = context.transactionManager
      await db.execute("select pg_advisory_xact_lock(hashtextextended(?, 0))", [patch.wait_key])
      await db.execute(`update automation_run set wait_key = null where wait_key = ?
        and status = 'waiting' and waiting_until > clock_timestamp() and id <> ?`, [patch.wait_key, runId])
    }
    const items = [...((run.node_runs as { items?: NodeRun[] })?.items ?? [])]
    const prior = items.find(item=>item.node_type==="return_data" && item.status==="success")
    if(prior && patch.result_data){
      if(entry.node_type==="return_data" && prior.node_id!==entry.node_id)throw new Error("Multiple Return Data nodes ran. Use mutually exclusive branches.")
      if(entry.node_type!=="return_data")delete patch.result_data
    }
    const index = items.findIndex((item) => item.node_id === entry.node_id)
    if (index === -1) items.push(entry)
    else items[index] = entry
    return { value: true, patch: { node_runs: { items }, ...patch } }
  })
}

async function failRun(
  service: AutomationModuleService,
  runId: string,
  message: string | null,
  container: MedusaContainer
) {
  let loopId: string | null = null
  const changed = await service.mutateRun(runId, async (run, context) => {
    if (["success", "failed", "canceled"].includes(run.status)) return { value: false }
    if (run.loop_id) await service.updateAutomationLoops({ id: run.loop_id, next_check_at: new Date() }, context)
    loopId = run.loop_id ?? null
    return { value: true, patch: {
      status: "failed", error: message ?? run.error ?? "The run failed and was rolled back",
      waiting_until: null, wait_step_id: null, wait_checkpoint: null, reminder_at: null, finished_at: new Date(),
    } }
  })
  if (changed) {
    nudgeLoop(container, loopId)
    await notifyRunFailed(container, runId)
  }
}

function buildNodeStep(
  workflowName: string,
  graph: AutomationGraph,
  node: AutomationNode
) {
  const definition = getNode(node.type)!
  const options = node.options ?? {}
  const stepName = durableStepName(workflowName, node.id)
  const incoming = graph.connections.filter((c) => c.target === node.id)
  const namesById = new Map(graph.nodes.map((n) => [n.id, n.name]))
  const isTrigger = node.type === TRIGGER_NODE_TYPE
  const maxRetries = options.max_retries ?? 0

  return createStep(
    {
      name: stepName,
      maxRetries,
      retryInterval: options.retry_interval ?? (options.retry_backoff === "exponential" ? 1 : undefined),
      timeout: options.timeout_seconds,
      async: Boolean(definition.suspend) || node.type === "loop",
    },
    async (data: StepData, { container, attempt }) => {
      const service: AutomationModuleService =
        container.resolve(AUTOMATION_MODULE)
      const { run, ups } = data

      // Medusa schedules the base delay. Bound the extra time inside an
      // attempt and recheck cancellation before doing any work.
      if (options.retry_backoff === "exponential" && attempt > 2) {
        const extra = (options.retry_interval ?? 1) * (2 ** (attempt - 2) - 1)
        await delay(1000 * Math.min(30, extra, Math.max(0, (options.timeout_seconds ?? 31) - 1)))
      }

      // a canceled run does not start anything more
      const storedRun = await service.retrieveAutomationRun(run.run_id)
      if (storedRun.status === "canceled") {
        return new StepResponse<DurableStepOutput, CompensationData>({ skipped: true })
      }

      // A node runs when an incoming connection was followed by its source.
      let input: unknown
      let approved = false
      let active = isTrigger
      if (isTrigger) {
        input = run.trigger.data
      } else {
        const followed = incoming.find((connection) => {
          const up = ups[connection.source]
          return (
            up &&
            !up.skipped &&
            (up.branch ?? "main") === (connection.output ?? "main")
          )
        })
        if (followed) {
          approved = followed.output === "approved" && graph.nodes.some(n => n.id === followed.source && n.type === "approval")
          active = true
          input = ups[followed.source]!.output
        }
      }

      if (!active) {
        return new StepResponse<DurableStepOutput, CompensationData>({
          skipped: true,
        })
      }

      const outputsByName: Record<string, unknown> = Object.create(null)
      for (const [id, up] of Object.entries(ups)) {
        if (up && !up.skipped) {
          outputsByName[namesById.get(id)!] = up.output
        }
      }

      const automation = await service.retrieveAutomation(run.automation_id)
      // the credentials this step uses; what they hold is kept out of the run log
      const session = new CredentialSession(container)
      const startedAt = new Date().toISOString()
      const base = {
        node_id: node.id,
        node_name: node.name,
        node_type: node.type,
        input: forLog(input),
        started_at: startedAt,
      }

      try {
        if (storedRun.redaction_data) session.restoreSecrets(unseal<{ values: string[] }>(container, storedRun.redaction_data).values)
        const context = buildExpressionContext({
          trigger: run.trigger,
          automation,
          runId: run.run_id,
          now: new Date(run.started_at),
          input,
          outputsByName,
          credentials: await session.forSettings(node.parameters),
        })
        const parameters = resolveNodeParameters(definition, node.parameters ?? {}, context)
        // a joining node is given everything that was delivered to it, in the order of the connections
        const inputs = definition.joins
          ? incoming.flatMap((connection) => {
              const up = ups[connection.source]
              return up && !up.skipped && (up.branch ?? "main") === (connection.output ?? "main")
                ? [{ node_id: connection.source, node_name: namesById.get(connection.source)!, output: up.output, branch: up.branch ?? "main" }]
                : []
            }).filter((entry, i, all) => all.findIndex((e) => e.node_id === entry.node_id) === i)
          : undefined
        const args = {
          evaluate: makeEvaluate(context),
          ...(inputs ? { inputs } : {}),
          parameters,
          input,
          trigger: run.trigger,
          automation: { id: automation.id, name: automation.name },
          run_id: run.run_id,
          node_id: node.id,
          container,
          credentials: session,
          runAttachments: attachmentRunner({
            graph, parentId: node.id, automation, trigger: run.trigger, runId: run.run_id,
            now: new Date(run.started_at), outputsByName, session, container,
            log: (entry) => recordNodeRun(service, run.run_id, entry),
          }),
          durable: { run_id: run.run_id, node_id: node.id, attempt: attempt ?? 1, approved },
        }

        if (node.type === "loop") {
          const parked = await parkLoop(container, run.run_id, node, stepName, args, session.redact(base))
          if (!parked) return new StepResponse<DurableStepOutput, CompensationData>({ skipped: true })
          return
        }

        if (definition.suspend) {
          const { resume_at, pending } = await definition.suspend(args)
          const event = node.type === "wait_for_event"
          const waitKey = event ? "event:" + parameters.event
            : node.type === "debounce" ? stateId(automation.id, node.type, parameters.key as string) : null
          const parked = await recordNodeRun(
            service,
            run.run_id,
            session.redact({ ...base, status: "waiting", finished_at: startedAt, ...(pending ? { pending } : {}) }),
            { status: "waiting", waiting_until: resume_at, wait_step_id: stepName,
              wait_key: waitKey,
              wait_checkpoint: seal(container, { stepId: stepName, input, ...(event ? { match: parameters } : {}) }),
              redaction_data: seal(container, { values: session.checkpointSecrets() }),
              reminder_at: pending?.remind_at ? new Date(pending.remind_at) : null }
          )
          if (!parked) return new StepResponse<DurableStepOutput, CompensationData>({ skipped: true })
          // Returning nothing parks the step until the wait is over.
          return
        }

        const result = await definition.execute(args)
        if(node.type==="return_data")checkValue(graph,"output",result.output)
        const branch = result.branch ?? "main"

        await recordNodeRun(service, run.run_id, session.redact({
          ...base,
          status: "success",
          output: forLog(result.output),
          branch,
          ...(result.logs?.length ? { logs: result.logs } : {}),
          finished_at: new Date().toISOString(),
        }), { result_data: seal(container, { output: result.output }), redaction_data: seal(container, { values: session.checkpointSecrets() }) })

        return new StepResponse<DurableStepOutput, CompensationData>(
          { skipped: false, output: result.output, branch },
          {
            run_id: run.run_id,
            input,
            output: result.output,
            compensation: result.compensation,
            // kept only for a node that can undo itself: the engine stores this, and the settings may hold a secret
            parameters: (definition.compensate ? parameters : {}) as Record<string, any>,
            trigger: run.trigger,
            automation: { id: automation.id, name: automation.name },
          }
        )
      } catch (error) {
        const message = session.redact((error as Error)?.message ?? String(error))
        const finalAttempt = attempt > maxRetries

        if (finalAttempt && continuesOnError(node)) {
          // retries are used up: the run goes on with the error as this node's output
          const { output, branch } = errorContinuation(node, message)
          await recordNodeRun(service, run.run_id, session.redact({
            ...base, status: "failed", error: message, output: forLog(output), branch, finished_at: new Date().toISOString(),
          }), { result_data: seal(container, { output }) })
          return new StepResponse<DurableStepOutput, CompensationData>({ skipped: false, output, branch })
        }

        await recordNodeRun(
          service,
          run.run_id,
          session.redact({
            ...base,
            status: "failed",
            error: message,
            finished_at: new Date().toISOString(),
          }),
          { error: `Node "${node.name}" failed: ${message}` }
        )
        if (finalAttempt) {
          await failRun(service, run.run_id, `Node "${node.name}" failed: ${message}`, container)
        }

        // the engine keeps the error, so it must not carry a secret
        throw message === ((error as Error)?.message ?? String(error)) ? error : new Error(message)
      }
    },
    async (compensation: CompensationData | undefined, { container }) => {
      const service: AutomationModuleService =
        container.resolve(AUTOMATION_MODULE)

      // Runs for every completed node, last one first. The trigger is the
      // last of them, which makes it the place to close the run.
      if (compensation && definition.compensate) {
        let failed = false
        try {
          await definition.compensate({
            parameters: compensation.parameters,
            input: compensation.input,
            output: compensation.output,
            compensation: compensation.compensation,
            trigger: compensation.trigger,
            automation: compensation.automation,
            container,
          })
        } catch (error) {
          failed = true
          const logger = container.resolve("logger") as {
            error(message: string): void
          }
          logger.error(
            `Automation ${compensation.automation.id}: compensating "${node.name}" failed: ${
              (error as Error).message
            }`
          )
        }
        if (node.type === "run_workflow" || node.type.startsWith("workflow:")) {
          const note = failed ? "Rollback failed. Review the workflow transaction." : compensation.compensation ? "Workflow cancellation completed. Only compensable steps can be undone." : "No workflow cancellation available."
          await service.mutateRun(compensation.run_id, async run => {
            const items = (run.node_runs?.items ?? []).map((item: NodeRun) => item.node_id === node.id ? { ...item, logs: [...(item.logs ?? []), note] } : item)
            return { value: true, patch: { node_runs: { items } } }
          }).catch(() => container.resolve("logger").error("Unable to record workflow cancellation status"))
        }
      }

      if (isTrigger && compensation) {
        await failRun(service, compensation.run_id, null, container)
      }
    }
  )
}

/**
 * Compiles one version of an automation's graph into a workflow with one
 * step per node, and registers it in this process. Compiling the same
 * version again is a no-op, so the call is safe to repeat.
 */
export function compileDurableWorkflow(
  automationId: string,
  version: number,
  graph: AutomationGraph,
  scopeId?: string
): string {
  const name = durableWorkflowName(automationId, version, scopeId)

  if (isDurableVersionRegistered(name)) {
    return name
  }

  const problems = validateGraph(graph, { mode: "durable", checkFanIn: false })
  if (problems.length) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Automation ${automationId} v${version} cannot run durably: ${problems.join("; ")}`
    )
  }

  const scopes = loopScopes(graph)
  if (scopeId) {
    const body = scopes.bodies.get(scopeId)
    if (!body) throw new Error(`Loop body ${scopeId} does not exist in version ${version}`)
    graph = body
  } else {
    for (const id of scopes.bodies.keys()) compileDurableWorkflow(automationId, version, graph, id)
    graph = scopes.parent
  }

  const order = orderedReachableNodes(graph)
  const reachableIds = new Set(order.map((node) => node.id))
  const steps = new Map(
    order.map((node) => [node.id, buildNodeStep(name, graph, node)])
  )

  const finalize = createStep(
    { name: durableStepName(name, "finalize") },
    async (data: { run: DurableRunInput }, { container }) => {
      const service: AutomationModuleService =
        container.resolve(AUTOMATION_MODULE)
      let loopId: string | null = null
      await service.mutateRun(data.run.run_id, async (run, context) => {
        if (["failed", "canceled"].includes(run.status)) return { value: undefined }
        if(graph.nodes.some(n=>n.type==="return_data") && !run.node_runs?.items?.some((item:NodeRun)=>item.node_type==="return_data"&&item.status==="success"))throw new Error("No Return Data branch was reached")
        if (run.loop_id) await service.updateAutomationLoops({ id: run.loop_id, next_check_at: new Date() }, context)
        loopId = run.loop_id ?? null
        return { value: undefined, patch: {
          status: "success", error: null, waiting_until: null, reminder_at: null,
          wait_step_id: null, wait_checkpoint: null, finished_at: new Date(),
        } }
      })
      nudgeLoop(container, loopId)
      return new StepResponse({ run_id: data.run.run_id })
    }
  )

  createWorkflow(
    { name, store: true, retentionTime: 60 * 60 * 24 * 7 },
    (input: DurableRunInput) => {
      const results = new Map<string, WorkflowData<any>>()
      let last: WorkflowData<any> | undefined

      for (const node of order) {
        const ancestors = [...ancestorsOf(graph, node.id)].filter((id) =>
          reachableIds.has(id)
        )
        const values: Record<string, unknown> = { input }
        for (const id of ancestors) {
          values[`up_${id}`] = results.get(id)
        }

        const data = transform(values, (resolved: any) => ({
          run: resolved.input,
          ups: Object.fromEntries(
            ancestors.map((id) => [id, resolved[`up_${id}`]])
          ),
        }))

        last = steps.get(node.id)!(data as any)
        results.set(node.id, last)
      }

      const finalInput = transform({ input, last }, (d: any) => ({
        run: d.input,
      }))

      return new WorkflowResponse(finalize(finalInput as any))
    }
  )

  return name
}
