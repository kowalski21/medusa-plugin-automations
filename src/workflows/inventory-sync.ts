import { batchInventoryItemLevelsWorkflow } from "@medusajs/medusa/core-flows"
import type { BatchInventoryItemLevelsWorkflowInput } from "@medusajs/medusa/core-flows"
import { planInventorySync, type InventorySyncPlan, type InventorySyncSnapshot, type StockChange } from "../inventory-sync/plan"
import { createSyncWorkflow, type SyncResult } from "../sync"

export type InventorySyncResult = SyncResult<StockChange>

export const inventorySyncWorkflow = createSyncWorkflow<InventorySyncSnapshot, StockChange, InventorySyncPlan["write"]>({
  name: "inventory-sync",
  lockKey: "automations:inventory-sync",
  plan: planInventorySync,
  staleMessage: "The feed or stocked quantities changed after preview. Run a fresh preview before applying.",
  writes: [{
    name: "has-inventory-sync-writes",
    applies: (write: BatchInventoryItemLevelsWorkflowInput) => Boolean(write.create?.length || write.update?.length),
    run: (write) => {
      batchInventoryItemLevelsWorkflow.runAsStep({ input: write })
    },
  }],
})
