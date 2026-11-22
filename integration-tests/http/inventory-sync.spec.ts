import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { IInventoryService, IStockLocationService } from "@medusajs/framework/types"
import { liftInventorySyncAttachments } from "../../src/admin/lib/inventory-sync-graph"
import type { AutomationGraph } from "../../src/types"
import { Modules } from "@medusajs/framework/utils"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    it.each(["simple", "durable"])(
      "previews, validates, applies and replays Inventory Sync in %s mode",
      async (execution_mode) => {
        const container = getContainer()
        await createAdminUser(container)
        const inventory: IInventoryService = container.resolve(Modules.INVENTORY)
        const locations: IStockLocationService = container.resolve(Modules.STOCK_LOCATION)
        const item = await inventory.createInventoryItems({ sku: "SYNC-1" })
        const warehouse = await locations.createStockLocations({ name: "North" })
        const secondary = await locations.createStockLocations({ name: "South" })
        await inventory.createInventoryLevels({
          inventory_item_id: item.id,
          location_id: warehouse.id,
          stocked_quantity: 3,
        })
        const inventoryAt = async (id: string) => {
          const [level] = await inventory.listInventoryLevels({ inventory_item_id: item.id, location_id: id })
          return level?.stocked_quantity
        }

        let feed: unknown = { items: [{ sku: "SYNC-1", warehouse: "north", quantity: 8 }] }
        const server = createServer((_request, response) => {
          response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(feed))
        })
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))

        try {
          const { port } = server.address() as AddressInfo
          const graph = {
            nodes: [
              { id: "trigger", name: "Trigger", type: "trigger" },
              {
                id: "sync",
                name: "Inventory Sync",
                type: "inventory_sync",
                parameters: {
                  operation: "={{ $json.operation }}",
                  import_id: "={{ $json.import_id }}",
                  preview_token: "={{ $json.preview_token }}",
                  source: "={{ $json.source }}",
                  mapping: { warehouses: { north: warehouse.id, south: secondary.id } },
                  validation: { allow_create: true, max_stocked_quantity: 50 },
                },
              },
            ],
            connections: [{ source: "trigger", target: "sync" }],
          }
          const { data } = await api.post("/admin/automations", { name: "Warehouse sync", execution_mode, graph }, adminHeaders)
          const csv = { operation: "csv", text: "sku,warehouse,quantity\nSYNC-1,north,8" }
          const erp = { operation: "erp", url: `http://127.0.0.1:${port}/stocks`, rows_path: "items" }
          const run = async (data: Record<string, unknown>, status = "success") => {
            const response = await api.post(`/admin/automations/${automationId}/run`, { data }, adminHeaders)
            let run = response.data.run
            const deadline = Date.now() + 20_000
            while (run.status === "running" && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 100))
              run = (await api.get(`/admin/automations/${automationId}/runs/${run.id}`, adminHeaders)).data.run
            }
            expect(run.status).toBe(status)
            if (status === "success") expect(run.error).toBeNull()
            return run.node_runs.items.find((node: { node_id: string }) => node.node_id === "sync")
          }
          const automationId = data.automation.id
          const preview = await run({ operation: "preview", source: csv })
          expect(preview.branch).toBe("preview")
          expect(preview.output.changes).toEqual([{
            sku: "SYNC-1", inventory_item_id: item.id, location_id: warehouse.id,
            previous_stocked_quantity: 3, stocked_quantity: 8, action: "update",
          }])
          expect(await inventoryAt(warehouse.id)).toBe(3)
          expect((await run({ operation: "preview", source: erp })).output).toEqual(preview.output)

          const duplicate = await run({
            operation: "apply", import_id: "duplicate",
            source: { ...csv, text: csv.text + "\nSYNC-1,north,9" },
          })
          expect(duplicate.branch).toBe("rejected")
          expect(duplicate.output.issues[0]).toContain("duplicate")
          expect(await inventoryAt(warehouse.id)).toBe(3)

          const malformed = await run({
            operation: "apply", import_id: "malformed",
            source: { ...csv, text: "sku,warehouse,quantity\nSYNC-1,north,1,000" },
          }, "failed")
          expect(malformed.error).toContain("does not match the header column count")
          expect(await inventoryAt(warehouse.id)).toBe(3)

          const stale = await run({ operation: "apply", source: erp, import_id: "stale", preview_token: "0".repeat(64) })
          expect(stale.branch).toBe("rejected")
          expect(await inventoryAt(warehouse.id)).toBe(3)

          const apply = { operation: "apply", source: erp, import_id: "snapshot-1", preview_token: preview.output.preview_token }
          expect(await run(apply)).toMatchObject({ branch: "applied", output: { replayed: false } })
          expect(await inventoryAt(warehouse.id)).toBe(8)

          await inventory.updateInventoryLevels({ inventory_item_id: item.id, location_id: warehouse.id, stocked_quantity: 12 })
          expect(await run(apply)).toMatchObject({ branch: "applied", output: { replayed: true } })
          expect(await inventoryAt(warehouse.id)).toBe(12)

          feed = { items: [{ sku: "SYNC-1", warehouse: "south", quantity: 2 }] }
          expect((await run(apply)).branch).toBe("rejected")
          expect(await inventoryAt(secondary.id)).toBeUndefined()
          expect((await run({ operation: "apply", source: erp, import_id: "snapshot-2" })).branch).toBe("applied")
          expect(await inventoryAt(secondary.id)).toBe(2)
        } finally {
          await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
        }
      }
    )

    it.each(["simple", "durable"])(
      "runs real attachments and can swap CSV for ERP in %s mode",
      async (execution_mode) => {
        const container = getContainer()
        await createAdminUser(container)
        const inventory: IInventoryService = container.resolve(Modules.INVENTORY)
        const locations: IStockLocationService = container.resolve(Modules.STOCK_LOCATION)
        const [first, second] = await inventory.createInventoryItems([{ sku: "ATTACHED-A" }, { sku: "ATTACHED-B" }])
        const location = await locations.createStockLocations({ name: "Attachment tests" })
        await inventory.createInventoryLevels([first, second].map(({ id }) => ({
          inventory_item_id: id, location_id: location.id, stocked_quantity: 5,
        })))
        const levels = async () => (await inventory.listInventoryLevels({
          inventory_item_id: [first.id, second.id], location_id: location.id,
        })).map(({ stocked_quantity }) => stocked_quantity).sort((a, b) => a - b)

        const oldGraph: AutomationGraph = {
          nodes: [
            { id: "trigger", name: "Trigger", type: "trigger" },
            { id: "sync", name: "Inventory Sync", type: "inventory_sync", parameters: {
              operation: "={{ $json.operation ?? 'preview' }}", import_id: "={{ $json.import_id }}",
              source: { operation: "csv", text: "={{ $json.csv }}" },
              mapping: { stock_location_id: location.id },
              validation: { max_stocked_quantity: 100 },
            } },
          ],
          connections: [{ source: "trigger", target: "sync" }],
        }
        const graph = liftInventorySyncAttachments(oldGraph)
        expect(oldGraph.attachments).toBeUndefined()
        const source = graph.attachments!.find(({ port }) => port === "source")!
        const invalidGraph = { ...graph, attachments: graph.attachments!.map((wire) =>
          wire.source === source.source ? { ...wire, port: "mapping" } : wire) }
        const invalid = await api.post("/admin/automations", { name: "Invalid cluster", execution_mode, graph: invalidGraph }, {
          ...adminHeaders, validateStatus: (status) => status === 400,
        })
        expect(invalid.data.message).toContain("incompatible with port")

        // Multiple validators attach to the same port. The strict one rejects the second CSV row.
        graph.nodes.push({ id: "other_limit", name: "Other limit", type: "inventory_quantity_limit", parameters: { maximum: 200 } })
        graph.attachments!.push({ source: "other_limit", target: "sync", port: "validators" })
        const created = await api.post("/admin/automations", { name: "Attached stock sync", execution_mode, graph }, adminHeaders)
        const id = created.data.automation.id
        const run = async (data: Record<string, unknown>) => {
          let { data: { run } } = await api.post(`/admin/automations/${id}/run`, { data }, adminHeaders)
          const deadline = Date.now() + 20_000
          while (run.status === "running" && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 100))
            run = (await api.get(`/admin/automations/${id}/runs/${run.id}`, adminHeaders)).data.run
          }
          expect(run.status).toBe("success")
          return run.node_runs.items as { node_id: string; node_name: string; branch: string; parent_node_id?: string; output: any }[]
        }
        const rejected = await run({ operation: "apply", import_id: "rejected", csv: "sku,quantity\nATTACHED-A,8\nATTACHED-B,101" })
        expect(rejected.find(({ node_name }) => node_name === "Stock Quantity Limit")).toMatchObject({
          parent_node_id: "sync", branch: "rejected", output: { issues: [expect.stringContaining('Row 2 (SKU "ATTACHED-B")')] },
        })
        expect(rejected.find(({ node_id }) => node_id === "other_limit")?.branch).toBe("passed")
        expect(rejected.find(({ node_id }) => node_id === "sync")?.branch).toBe("rejected")
        expect(await levels()).toEqual([5, 5])

        const server = createServer((_req, response) => {
          response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify([
            { sku: "ATTACHED-A", quantity: 8 }, { sku: "ATTACHED-B", quantity: 9 },
          ]))
        })
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
        try {
          const { port } = server.address() as AddressInfo
          const next = {
            ...graph,
            nodes: graph.nodes.map((node) => node.id === source.source ? {
              ...node, type: "inventory_erp_source", name: "ERP JSON Source",
              parameters: { url: `http://127.0.0.1:${port}/stocks` },
            } : node),
          }
          await api.post(`/admin/automations/${id}`, { graph: next }, adminHeaders)
          const applied = await run({ operation: "apply", import_id: "erp" })
          expect(applied.find(({ node_name }) => node_name === "ERP JSON Source")).toMatchObject({ parent_node_id: "sync", branch: "main" })
          expect(applied.find(({ node_id }) => node_id === "sync")?.branch).toBe("applied")
          expect(await levels()).toEqual([8, 9])
        } finally {
          await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
        }
      }
    )
  },
})
