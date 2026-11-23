import { batchPriceListPricesWorkflow, createPriceListsWorkflow, updatePriceSetsStep } from "@medusajs/medusa/core-flows"
import { planPriceSync, type PriceChange, type PriceSyncPlan, type PriceSyncSnapshot } from "../price-sync/plan"
import { createSyncWorkflow, type SyncResult } from "../sync"

export type PriceSyncResult = SyncResult<PriceChange>

export const priceSyncWorkflow = createSyncWorkflow<PriceSyncSnapshot, PriceChange, PriceSyncPlan["write"]>({
  name: "price-sync",
  lockKey: "automations:price-sync",
  plan: planPriceSync,
  staleMessage: "The feed or current prices changed after preview. Run a fresh preview before applying.",
  writes: [
    {
      // An existing list. The step name is unchanged so imports retained before lists could be created still replay.
      name: "has-price-sync-writes",
      applies: (write) => write.id !== null && Boolean(write.create.length || write.update.length),
      run: (write) => {
        batchPriceListPricesWorkflow.runAsStep({ input: { data: write as any } })
      },
    },
    {
      name: "has-price-list-create",
      applies: (write) => write.create_list !== null,
      run: (write) => {
        createPriceListsWorkflow.runAsStep({ input: { price_lists_data: [write.create_list as any] } })
      },
    },
    {
      // Base prices. updatePriceSetsStep keeps what its list names and deletes the rest, so the plan names them all.
      name: "has-base-price-writes",
      applies: (write) => Boolean(write.base_price_sets?.length),
      run: (write) => {
        updatePriceSetsStep({ price_sets: write.base_price_sets } as any)
      },
    },
  ],
})
