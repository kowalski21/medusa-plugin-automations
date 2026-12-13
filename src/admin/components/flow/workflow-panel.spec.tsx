import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
;(globalThis as any).React = React
jest.mock("../../lib/sdk", () => ({ sdk: {} }))
const { WorkflowPanel } = require("./workflow-panel") as typeof import("./workflow-panel")

const render = (tab: "Inputs" | "Settings" | "Output") => {
  const workflow = {
    id: "wf",
    label: "Create shipment",
    source: "test",
    steps: [{ name: "Create", compensable: true }],
    definitions: {},
    input: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] },
    output: { type: "object", properties: { id: { type: "string" } } },
    require_approval: true,
  }
  const client = new QueryClient()
  client.setQueryData(["automation-workflows"], { workflows: [workflow] })
  client.setQueryData(["automation-workflow", "wf"], { workflow })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <WorkflowPanel
        node={{ id: "n", type: "run_workflow", name: "Ship", parameters: { workflow_id: "wf" } }}
        durable
        tab={tab}
        setTab={() => {}}
        change={() => {}}
      />
    </QueryClientProvider>,
  )
}

it("shows resource mapping and missing required fields", () => {
  expect(render("Inputs")).toContain("Select record or map field")
  expect(render("Inputs")).toContain("input.order_id: is required")
})
it("explains compensation and enforced approvals", () => {
  expect(render("Settings")).toContain("1 of 1 steps")
  expect(render("Settings")).toContain("Human approval")
})
it("offers downstream field expressions", () => {
  expect(render("Output")).toContain(".json.id")
})
