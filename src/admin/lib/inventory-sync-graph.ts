import type { AutomationGraph } from "../../types"
import { addNode, updateNode } from "./graph-edit"

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

/** Materialize existing literal settings in a draft. Historic graphs keep their original shape. */
export function liftInventorySyncAttachments(graph: AutomationGraph): AutomationGraph {
  let draft = graph
  for (const root of graph.nodes.filter(({ type }) => type === "inventory_sync")) {
    const { source, mapping, validation, credential, ...settings } = root.parameters ?? {}
    if (!record(source) || !record(mapping) || (validation !== undefined && !record(validation))) continue
    const { operation, ...sourceSettings } = source
    if (operation !== "csv" && operation !== "erp") continue
    if (draft.attachments?.some(({ target }) => target === root.id)) continue

    const attach = (port: string, type: string, label: string, parameters: Record<string, unknown>) => {
      const added = addNode(draft, { type, label })
      draft = updateNode(added.graph, added.node.id, { parameters })
      draft.attachments = [...draft.attachments ?? [], { source: added.node.id, target: root.id, port }]
    }
    attach("source", operation === "csv" ? "inventory_csv_source" : "inventory_erp_source",
      operation === "csv" ? "CSV Source" : "ERP JSON Source",
      operation === "erp" && credential !== undefined ? { ...sourceSettings, credential } : sourceSettings)
    attach("mapping", "inventory_warehouse_mapping", "Warehouse Mapping", mapping)
    if (validation?.max_stocked_quantity !== undefined) {
      attach("validators", "inventory_quantity_limit", "Stock Quantity Limit", { maximum: validation.max_stocked_quantity })
    }
    if (validation?.allow_create !== undefined) settings.allow_create = validation.allow_create
    draft = updateNode(draft, root.id, { parameters: settings })
  }
  return draft
}
