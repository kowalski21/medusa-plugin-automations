import { validateAgainstSchema } from "../../discovery/validate-input"
import { childGraph } from "../../runner/child-automation"
import { checkValue } from "../../automation-contract"
import { unseal } from "../../durable/execution-data"
import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../modules/automation/service"
import { AUTOMATION_MODULE, AutomationTrigger, NodeRun } from "../../types"
import type { NodeDefinition } from "../registry"
import { listFrom } from "./list-helpers"

type RunAutomationParameters = {
  automation_id?: string
  version?: number
  input?: unknown
  wait?: boolean
  timeout_seconds?: number
  for_each?: boolean
  items?: unknown
  concurrency?: number
}

/** How many items one for-each node may go through. */
const MAX_FOR_EACH = 1000

/** How many automations deep a chain may go before it is stopped. */
export const MAX_AUTOMATION_DEPTH = 5
const DEFAULT_TIMEOUT_SECONDS = 300
const POLL_MS = 500

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Legacy log fallback when no encrypted result checkpoint exists. */
export function resultOf(nodeRuns: NodeRun[] | undefined): unknown {
  const done = (nodeRuns ?? []).filter((n) => n.status === "success")
  const explicit = done.find((n) => n.node_type === "return_data")
  if (explicit) return explicit.output
  return done.length ? (done[done.length - 1].output ?? null) : null
}

export function resolvedCallProblems(parameters: RunAutomationParameters) {
  return [
    ...validateAgainstSchema(parameters, runAutomationNode.parameters!, {}, "parameters", 0, true),
    ...runAutomationNode.check!(parameters),
  ]
}

export const runAutomationNode: NodeDefinition<RunAutomationParameters> = {
  type: "run_automation",
  label: "Run automation",
  description:
    "Starts another automation with this node's input as its trigger data. By default it waits for the other automation to finish and outputs Return Data or the last successful result.",
  parameters: {
    type: "object",
    required: ["automation_id"],
    properties: {
      version: { type: "integer", minimum: 1, description: "Saved graph version. Leave empty for latest." },
      automation_id: { type: "string", description: "The automation to run." },
      input: {
        description:
          "Becomes the trigger data of the other automation. Defaults to the data this node received.",
      },
      wait: { type: "boolean", description: "Wait for it to finish (default). Off: start it and carry on." },
      timeout_seconds: { type: "number", description: "How long to wait for it, 1 to 3600 (default 300)." },
      for_each: {
        type: "boolean",
        description:
          "Run the other automation once for each item of a list, with the item as its trigger data. It outputs the list of results. This is the way to loop in a durable automation.",
      },
      items: {
        description:
          "For each: the list, such as ={{ $json.orders }}. Empty uses the list that reached this node.",
      },
      concurrency: {
        type: "number",
        description: "For each: how many run at the same time, 1 to 5 (default 1: one after the other).",
      },
    },
  },
  check: ({ timeout_seconds, concurrency, for_each, wait, version }) => {
    const problems: string[] = []
    if (version !== undefined && (!Number.isInteger(version) || version < 1))
      problems.push("Select a saved child version")
    if (typeof timeout_seconds === "number" && (timeout_seconds < 1 || timeout_seconds > 3600))
      problems.push("parameters.timeout_seconds: use a value from 1 to 3600")
    if (
      typeof concurrency === "number" &&
      (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5)
    )
      problems.push("parameters.concurrency: use a whole number from 1 to 5")
    if (for_each === true && wait === false)
      problems.push("parameters.wait: for each needs to wait for the results")
    return problems
  },
  execute: async ({
    parameters,
    input,
    trigger,
    automation,
    run_id,
    node_id,
    container,
    signal,
    durable,
  }) => {
    const childId = parameters.automation_id
    if (!childId || typeof childId !== "string") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "run_automation: automation_id is required")
    }

    // automations that led here, so a loop or a runaway chain is stopped
    const chain: string[] = [...(trigger.parent?.chain ?? []), automation.id]
    if (chain.includes(childId)) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        childId === automation.id
          ? "run_automation: an automation cannot run itself"
          : "run_automation: this would start an automation that is already running in this chain",
      )
    }
    if (chain.length >= MAX_AUTOMATION_DEPTH) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `run_automation: automations may run each other ${MAX_AUTOMATION_DEPTH} deep at most`,
      )
    }

    const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
    const { child, graph } = await childGraph(service, childId, parameters.version, automation.id)
    const version = parameters.version ?? child.version
    const problems = resolvedCallProblems(parameters)
    if (problems.length) throw new Error(problems.join(", "))

    const baseTrigger: AutomationTrigger = {
      type: "automation",
      data: parameters.input === undefined ? input : parameters.input,
      parent: { automation_id: automation.id, run_id, node_id, chain },
    }
    // loaded here because the durable runner itself loads the node registry
    const { startAutomationRun, cancelRun } = require("../../durable") as typeof import("../../durable")
    const start = (data: unknown, index = 0) =>
      startAutomationRun({
        container,
        automationId: childId,
        version,
        trigger: { ...baseTrigger, data },
        startOnly: true,
        startKey: durable ? `${durable.run_id}:${durable.node_id}:${index}` : undefined,
      })

    if (!parameters.for_each) checkValue(graph, "input", baseTrigger.data)
    if (parameters.wait === false && !parameters.for_each) {
      // errors of the other run are on that run; this node only starts it
      const started = await start(baseTrigger.data)
      return {
        output: { started: true, automation_id: childId, run_id: started.run_id },
        logs: [`started "${child.name}" without waiting`],
      }
    }

    const seconds = Number(parameters.timeout_seconds) || DEFAULT_TIMEOUT_SECONDS

    /** Starts one run and waits for it; returns its result or throws why it did not succeed. */
    const runAndWait = async (data: unknown, index = 0) => {
      if (signal?.aborted)
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "run_automation: canceled")
      const deadline = Date.now() + seconds * 1000
      const started = await start(data, index)

      let run = await service.retrieveAutomationRun(started.run_id)
      // a durable automation may still be running, retrying or waiting after it was started
      while (run.status === "running" || run.status === "waiting") {
        if (Date.now() > deadline) {
          await cancelRun(container, started.run_id)
          throw new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            `run_automation: "${child.name}" (run ${run.id}) was still ${run.status} after ${seconds} s`,
          )
        }
        await sleep(POLL_MS)
        // stopping this run stops the one it waits for
        if (
          signal?.aborted ||
          (run_id &&
            !run_id.startsWith("single_") &&
            (await service.retrieveAutomationRun(run_id)).status === "canceled")
        ) {
          await cancelRun(container, started.run_id).catch(() => undefined)
          throw new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            `run_automation: canceled while "${child.name}" (run ${started.run_id}) was running`,
          )
        }
        run = await service.retrieveAutomationRun(started.run_id)
      }

      if (run.status === "canceled") {
        throw new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          `run_automation: "${child.name}" (run ${run.id}) was canceled`,
        )
      }
      if (run.status !== "success") {
        throw new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          `run_automation: "${child.name}" failed (run ${run.id}): ${run.error ?? "no error recorded"}`,
        )
      }
      return {
        run,
        result: run.result_data
          ? unseal<{ output: unknown }>(container, run.result_data).output
          : resultOf((run.node_runs as { items?: NodeRun[] } | null)?.items),
      }
    }

    if (parameters.for_each) {
      const items = listFrom("run_automation", parameters.items, input)
      if (items.length > MAX_FOR_EACH) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `run_automation: for each is limited to ${MAX_FOR_EACH} items`,
        )
      }
      for (const item of items) checkValue(graph, "input", item)
      const width = Math.min(5, Math.max(1, Number(parameters.concurrency) || 1))
      const results: unknown[] = new Array(items.length)
      let next = 0
      let failure: unknown
      // a few at a time; the first failure stops starting new ones
      await Promise.all(
        Array.from({ length: Math.min(width, items.length) }, async () => {
          while (next < items.length && failure === undefined) {
            const index = next++
            try {
              results[index] = (await runAndWait(items[index], index)).result
            } catch (error) {
              failure ??= error
            }
          }
        }),
      )
      if (failure !== undefined) throw failure
      return {
        output: results,
        logs: [`ran "${child.name}" for ${items.length} item${items.length === 1 ? "" : "s"}`],
      }
    }

    const { run, result } = await runAndWait(baseTrigger.data)
    return { output: result, logs: [`ran "${child.name}" (run ${run.id}) → success`] }
  },
}
