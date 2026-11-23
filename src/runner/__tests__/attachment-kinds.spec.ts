import "../../nodes/index"
import { registerNode, type NodeDefinition } from "../../nodes/registry"
import { validateAttachments } from "../attachments"

const reusable: NodeDefinition = {
  type: "test_reusable_validator",
  label: "Reusable validator",
  attachmentKind: ["inventory-validator", "other-validator"],
  parameters: { type: "object", properties: {} },
  execute: () => ({ output: { issues: [] } }),
}
registerNode(reusable)

const graph = (child: string, port: string) => ({
  nodes: [
    { id: "trigger", name: "Trigger", type: "trigger" },
    { id: "sync", name: "Sync", type: "inventory_sync" },
    { id: "source", name: "Source", type: "inventory_csv_source" },
    { id: "mapping", name: "Mapping", type: "inventory_warehouse_mapping" },
    { id: "child", name: "Child", type: child },
  ],
  connections: [{ source: "trigger", target: "sync" }],
  attachments: [
    { source: "source", target: "sync", port: "source" },
    { source: "mapping", target: "sync", port: "mapping" },
    { source: "child", target: "sync", port: port },
  ],
})

describe("attachment kinds", () => {
  it("lets a sub-node listing several kinds plug into any matching port", () => {
    expect(validateAttachments(graph("test_reusable_validator", "validators") as any)).toEqual([])
  })
  it("still rejects a port that matches none of its kinds", () => {
    expect(validateAttachments(graph("test_reusable_validator", "mapping") as any)
      .some((issue) => issue.includes("incompatible with port"))).toBe(true)
  })
  it("keeps single-kind sub-nodes strict", () => {
    expect(validateAttachments(graph("inventory_quantity_limit", "source") as any)
      .some((issue) => issue.includes("incompatible with port"))).toBe(true)
  })
})
