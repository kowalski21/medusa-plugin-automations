import { createHash } from "node:crypto"
import type { IInventoryService, IStockLocationService, MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import type { BatchInventoryItemLevelsWorkflowInput } from "@medusajs/medusa/core-flows"

export type StockRow = { sku: string; location_id: string; stocked_quantity: number }
export type InventorySyncSnapshot = {
  rows: StockRow[]
  allow_create: boolean
}

type StockChange = StockRow & {
  inventory_item_id: string
  previous_stocked_quantity: number | null
  action: "create" | "update" | "unchanged"
}

export type InventorySyncPlan = {
  changes: StockChange[]
  issues: string[]
  write: BatchInventoryItemLevelsWorkflowInput
}

export function inventorySyncHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export async function planInventorySync(
  { rows, allow_create }: InventorySyncSnapshot,
  container: MedusaContainer
): Promise<InventorySyncPlan> {
  const changes: StockChange[] = []
  const issues: string[] = []
  const create: NonNullable<BatchInventoryItemLevelsWorkflowInput["create"]> = []
  const update: NonNullable<BatchInventoryItemLevelsWorkflowInput["update"]> = []
  if (!rows.length) return { changes, issues, write: { create, update } }

  const inventory: IInventoryService = container.resolve(Modules.INVENTORY)
  const locations: IStockLocationService = container.resolve(Modules.STOCK_LOCATION)
  const skus = [...new Set(rows.map((row) => row.sku))]
  const locationIds = [...new Set(rows.map((row) => row.location_id))]
  const [items, stockLocations] = await Promise.all([
    inventory.listInventoryItems({ sku: skus }, { select: ["id", "sku"] }),
    locations.listStockLocations({ id: locationIds }, { select: ["id"] }),
  ])
  const knownLocations = new Set(stockLocations.map(({ id }) => id))
  const bySku = new Map<string, string[]>()
  for (const { id, sku } of items) {
    if (!sku) continue
    const ids = bySku.get(sku) ?? []
    ids.push(id)
    bySku.set(sku, ids)
  }

  const targets = rows.flatMap((row) => {
    const ids = bySku.get(row.sku)
    if (!knownLocations.has(row.location_id)) {
      issues.push(`SKU "${row.sku}": unknown stock location "${row.location_id}"`)
    } else if (!ids || ids.length !== 1) {
      issues.push(`SKU "${row.sku}": ${ids ? "matches multiple inventory items" : "inventory item not found"}`)
    } else {
      return [{ ...row, inventory_item_id: ids[0] }]
    }
    return []
  })
  if (issues.length) return { changes, issues, write: { create, update } }

  const itemIds = [...new Set(targets.map(({ inventory_item_id }) => inventory_item_id))]
  const levels = await inventory.listInventoryLevels(
    { inventory_item_id: itemIds, location_id: locationIds },
    { select: ["inventory_item_id", "location_id", "stocked_quantity"] }
  )
  const keyOf = (itemId: string, locationId: string) => JSON.stringify([itemId, locationId])
  const byTarget = new Map(levels.map((level) => [keyOf(level.inventory_item_id, level.location_id), level]))
  for (const { sku, ...level } of targets) {
    const existing = byTarget.get(keyOf(level.inventory_item_id, level.location_id))
    if (!existing && !allow_create) {
      issues.push(`SKU "${sku}": inventory level is missing at "${level.location_id}"`)
      continue
    }
    const previous = existing?.stocked_quantity ?? null
    const action = !existing ? "create" : previous === level.stocked_quantity ? "unchanged" : "update"
    if (action === "create") create.push(level)
    if (action === "update") update.push(level)
    changes.push({ sku, ...level, previous_stocked_quantity: previous, action })
  }
  return { changes, issues, write: { create, update } }
}

/**
 * Current stocked quantity for each row's SKU and location, keyed by `rowKey`. Rows with an
 * unknown, ambiguous or missing item or level are left out: the root reports those itself.
 */
export const rowKey = (sku: string, locationId: string) => JSON.stringify([sku, locationId])

export async function currentStockedQuantities(rows: StockRow[], container: MedusaContainer) {
  const current = new Map<string, number>()
  if (!rows.length) return current
  const inventory: IInventoryService = container.resolve(Modules.INVENTORY)
  const items = await inventory.listInventoryItems(
    { sku: [...new Set(rows.map((row) => row.sku))] },
    { select: ["id", "sku"] }
  )
  const idsBySku = new Map<string, string[]>()
  for (const { id, sku } of items) {
    if (sku) idsBySku.set(sku, [...(idsBySku.get(sku) ?? []), id])
  }
  const levels = await inventory.listInventoryLevels(
    {
      inventory_item_id: items.map(({ id }) => id),
      location_id: [...new Set(rows.map((row) => row.location_id))],
    },
    { select: ["inventory_item_id", "location_id", "stocked_quantity"] }
  )
  for (const { sku, location_id } of rows) {
    const ids = idsBySku.get(sku)
    if (ids?.length !== 1) continue
    const level = levels.find((entry) => entry.inventory_item_id === ids[0] && entry.location_id === location_id)
    if (level) current.set(rowKey(sku, location_id), level.stocked_quantity)
  }
  return current
}
