import { MedusaError } from "@medusajs/framework/utils"
import type Service from "../modules/automation/service"
import type { AutomationGraph } from "../types"
import { assertCaller, checkValue } from "../automation-contract"

export async function childGraph(service: Service, id: string, version?: number, owner?: string) {
  const child = await service.retrieveAutomation(id).catch(() => null)
  if (!child) throw new Error(`Automation ${id} does not exist`)
  assertCaller(child.graph as AutomationGraph, owner)
  let graph = child.graph as AutomationGraph
  if (version !== undefined && version !== child.version) {
    if (!Number.isInteger(version) || version < 1 || version > child.version)
      throw new Error("Invalid child version")
    const [saved] = await service.listAutomationVersions({ automation_id: id, version }, { take: 1 })
    if (!saved) throw new Error(`Version ${version} of ${child.name} is unavailable`)
    graph = saved.graph as AutomationGraph
    // The graph validator initializes the node registry, which imports this module.
    const { validateGraph } = require("./validate-graph") as typeof import("./validate-graph")
    const issues = validateGraph(graph, {
      mode: child.execution_mode as "simple" | "durable",
      checkParameters: false,
    })
    if (issues.length)
      throw new Error(
        "The pinned version is incompatible with the current execution mode. " + issues.join(", "),
      )
  }
  return { child, graph }
}

export async function checkDependencies(service: Service, graph: AutomationGraph, owner?: string) {
  const checked = new Set<string>()
  async function visit(g: AutomationGraph, path: string[]) {
    for (const n of g.nodes) {
      if (n.type !== "run_automation") continue
      const p = n.parameters ?? {}
      const id = p.automation_id
      if (typeof id !== "string" || id.startsWith("=")) continue
      if (path.includes(id)) throw new Error("Circular automation call: " + [...path, id].join(" → "))
      if (path.length >= 5) throw new Error("Automation calls may nest at most five deep")
      const version = p.version as number | undefined
      const { graph: target } = await childGraph(service, id, version, path.at(-1))
      if (!p.for_each && p.input !== undefined) checkValue(target, "input", p.input, false)
      if (p.for_each && Array.isArray(p.items))
        for (const item of p.items) checkValue(target, "input", item, false)
      const key = JSON.stringify([...path, id, version])
      if (!checked.has(key)) {
        checked.add(key)
        await visit(target, [...path, id])
      }
    }
  }
  try {
    await visit(graph, [owner ?? "new automation"])
  } catch (error) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, (error as Error).message)
  }
}
