import { createProductsWorkflow, createProductVariantsWorkflow, updateProductOptionValuesOnProductStep, updateProductsWorkflow, updateProductVariantsWorkflow } from "@medusajs/medusa/core-flows"
import { planProductImport, type ProductChange, type ProductImportPlan, type ProductImportSnapshot } from "../product-import/plan"
import { createSyncWorkflow, type SyncResult } from "../sync"

export type ProductImportResult = SyncResult<ProductChange>

type Write = ProductImportPlan["write"]

/**
 * Product fields and variants change through separate workflows on purpose: updating a product with a
 * `variants` list replaces its variants, so one the feed does not mention would be deleted.
 */
export const productImportWorkflow = createSyncWorkflow<ProductImportSnapshot, ProductChange, Write>({
  name: "product-import",
  lockKey: "automations:product-import",
  plan: planProductImport,
  staleMessage: "The feed or the catalog changed after preview. Run a fresh preview before applying.",
  writes: [
    {
      name: "has-product-creates",
      applies: (write) => write.create.length > 0,
      run: (write) => {
        createProductsWorkflow.runAsStep({ input: { products: write.create } })
      },
    },
    {
      name: "has-product-updates",
      applies: (write) => write.update.length > 0,
      run: (write) => {
        updateProductsWorkflow.runAsStep({ input: { products: write.update } })
      },
    },
    {
      // A variant cannot use an option value its product lacks, so values are added first. The core step
      // creates the value only if the option has none by that name and links it to this product alone.
      name: "has-option-value-adds",
      applies: (write) => write.add_option_values.length > 0,
      run: (write) => {
        updateProductOptionValuesOnProductStep(write.add_option_values)
      },
    },
    {
      name: "has-variant-creates",
      applies: (write) => write.create_variants.length > 0,
      run: (write) => {
        createProductVariantsWorkflow.runAsStep({ input: { product_variants: write.create_variants } })
      },
    },
    {
      name: "has-variant-updates",
      applies: (write) => write.update_variants.length > 0,
      run: (write) => {
        updateProductVariantsWorkflow.runAsStep({ input: { product_variants: write.update_variants } })
      },
    },
  ],
})
