import { MedusaError } from "@medusajs/framework/utils"
import AutomationModuleService from "../../modules/automation/service"
import { AUTOMATION_MODULE, AutomationTrigger, NodeRun } from "../../types"
import type { NodeDefinition } from "../registry"

type RunAutomationParameters = {
  automation_id?: string
  input?: unknown
  wait?: boolean
  timeout_seconds?: number
}

/** How many automations deep a chain may go before it is stopped. */
export const MAX_AUTOMATION_DEPTH = 5
const DEFAULT_TIMEOUT_SECONDS = 300
const POLL_MS = 500

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** What a finished automation hands back: the output of the last node that ran. */
export function resultOf(nodeRuns: NodeRun[] | undefined): unknown {
  const done = (nodeRuns ?? []).filter((n) => n.status === "success")
  return done.length ? done[done.length - 1].output ?? null : null
}

export const runAutomationNode: NodeDefinition<RunAutomationParameters> = {
  type: "run_automation",
  label: "Run automation",
  description:
    "Starts another automation with this node's input as its trigger data. By default it waits for the other automation to finish and outputs the last node's result.",
  parameters: {
    type: "object",
    required: ["automation_id"],
    properties: {
      automation_id: { type: "string", description: "The automation to run." },
      input: { description: "Becomes the trigger data of the other automation. Defaults to the data this node received." },
      wait: { type: "boolean", description: "Wait for it to finish (default). Off: start it and carry on." },
      timeout_seconds: { type: "number", description: "How long to wait for it, 1 to 3600 (default 300)." },
    },
  },
  check: ({ timeout_seconds }) =>
    typeof timeout_seconds === "number" && (timeout_seconds < 1 || timeout_seconds > 3600)
      ? ["parameters.timeout_seconds: use a value from 1 to 3600"]
      : [],
  execute: async ({ parameters, input, trigger, automation, run_id, container }) => {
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
          : "run_automation: this would start an automation that is already running in this chain"
      )
    }
    if (chain.length >= MAX_AUTOMATION_DEPTH) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `run_automation: automations may run each other ${MAX_AUTOMATION_DEPTH} deep at most`
      )
    }

    const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
    const child = await service.retrieveAutomation(childId).catch(() => null)
    if (!child) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, `run_automation: automation ${childId} does not exist`)
    }

    const childTrigger: AutomationTrigger = {
      type: "automation",
      data: parameters.input === undefined ? input : parameters.input,
      parent: { automation_id: automation.id, run_id, chain },
    }
    // loaded here because the durable runner itself loads the node registry
    const { startAutomationRun } = require("../../durable") as typeof import("../../durable")
    const start = () => startAutomationRun({ container, automationId: childId, trigger: childTrigger })

    if (parameters.wait === false) {
      // errors of the other run are on that run; this node only starts it
      void start().catch(() => undefined)
      return { output: { started: true, automation_id: childId }, logs: [`started "${child.name}" without waiting`] }
    }

    const started = await start()
    const seconds = Number(parameters.timeout_seconds) || DEFAULT_TIMEOUT_SECONDS
    const deadline = Date.now() + seconds * 1000

    let run = await service.retrieveAutomationRun(started.run_id)
    // a durable automation may still be running, retrying or waiting after it was started
    while (run.status === "running" || run.status === "waiting") {
      if (Date.now() > deadline) {
        throw new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          `run_automation: "${child.name}" (run ${run.id}) was still ${run.status} after ${seconds} s`
        )
      }
      await sleep(POLL_MS)
      run = await service.retrieveAutomationRun(started.run_id)
    }

    if (run.status !== "success") {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `run_automation: "${child.name}" failed (run ${run.id}): ${run.error ?? "no error recorded"}`
      )
    }

    return {
      output: resultOf((run.node_runs as { items?: NodeRun[] } | null)?.items),
      logs: [`ran "${child.name}" (run ${run.id}) → success`],
    }
  },
}
