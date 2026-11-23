import { createProductsWorkflow } from "@medusajs/medusa/core-flows"
import { planProductImport, type ProductChange, type ProductImportPlan, type ProductImportSnapshot } from "../product-import/plan"
import { createSyncWorkflow, type SyncResult } from "../sync"

export type ProductImportResult = SyncResult<ProductChange>

export const productImportWorkflow = createSyncWorkflow<ProductImportSnapshot, ProductChange, ProductImportPlan["write"]>({
  name: "product-import",
  lockKey: "automations:product-import",
  plan: planProductImport,
  staleMessage: "The feed or the catalog changed after preview. Run a fresh preview before applying.",
  hasWrites: (write) => write.products.length > 0,
  write: (write) => {
    createProductsWorkflow.runAsStep({ input: write })
  },
})
