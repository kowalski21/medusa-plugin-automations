import { acquireLockStep, batchInventoryItemLevelsWorkflow, releaseLockStep } from "@medusajs/medusa/core-flows"
import { createStep, createWorkflow, StepResponse, transform, when, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { inventorySyncHash, planInventorySync, type InventorySyncPlan, type InventorySyncSnapshot } from "../inventory-sync/plan"
import { INVENTORY_SYNC_WORKFLOW_ID } from "../types"

const INVENTORY_SYNC_RETENTION_DAYS = 7

export type InventorySyncResult = Omit<InventorySyncPlan, "write"> & { fingerprint: string; lock_owner: string }

type InventorySyncInput = {
  snapshot: InventorySyncSnapshot
  fingerprint: string
  lock_owner: string
  preview_token?: string
}

const planStep = createStep("plan-inventory-sync", async (input: InventorySyncInput, { container }) => {
  const { changes, issues, write } = await planInventorySync(input.snapshot, container)
  if (!issues.length && input.preview_token && input.preview_token !== inventorySyncHash(changes)) {
    issues.push("The feed or stocked quantities changed after preview. Run a fresh preview before applying.")
  }
  return new StepResponse({ changes, issues, write })
})

export const inventorySyncWorkflow = createWorkflow(
  {
    name: INVENTORY_SYNC_WORKFLOW_ID,
    store: true,
    idempotent: true,
    retentionTime: INVENTORY_SYNC_RETENTION_DAYS * 24 * 60 * 60,
  },
  (input: InventorySyncInput) => {
    const lock = { key: "automations:inventory-sync", ownerId: input.lock_owner }
    acquireLockStep({ ...lock, timeout: 30, ttl: 120 })
    const plan = planStep(input)
    when("has-inventory-sync-writes", { plan }, ({ plan }) =>
      !plan.issues.length && Boolean(plan.write.create?.length || plan.write.update?.length)
    ).then(() => {
      batchInventoryItemLevelsWorkflow.runAsStep({ input: plan.write })
    })
    releaseLockStep(lock)

    return new WorkflowResponse(transform({ input, plan }, ({ input, plan }) => ({
      fingerprint: input.fingerprint,
      lock_owner: input.lock_owner,
      changes: plan.changes,
      issues: plan.issues,
    })))
  }
)
