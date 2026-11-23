import { batchPriceListPricesWorkflow } from "@medusajs/medusa/core-flows"
import { planPriceSync, type PriceChange, type PriceSyncPlan, type PriceSyncSnapshot } from "../price-sync/plan"
import { createSyncWorkflow, type SyncResult } from "../sync"

export type PriceSyncResult = SyncResult<PriceChange>

export const priceSyncWorkflow = createSyncWorkflow<PriceSyncSnapshot, PriceChange, PriceSyncPlan["write"]>({
  name: "price-sync",
  lockKey: "automations:price-sync",
  plan: planPriceSync,
  staleMessage: "The feed or current prices changed after preview. Run a fresh preview before applying.",
  writes: [{
    name: "has-price-sync-writes",
    applies: (write) => Boolean(write.create.length || write.update.length),
    run: (write) => {
      batchPriceListPricesWorkflow.runAsStep({ input: { data: write } })
    },
  }],
})
