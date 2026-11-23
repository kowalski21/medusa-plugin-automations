import { createHash, randomUUID } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { acquireLockStep, releaseLockStep } from "@medusajs/medusa/core-flows"
import { createStep, createWorkflow, StepResponse, transform, when, WorkflowResponse } from "@medusajs/framework/workflows-sdk"

/**
 * Machinery shared by the sync cluster roots (Inventory Sync, and later Price Sync):
 * a preview/apply workflow that takes a lock, plans the change, writes it, and keeps the
 * outcome for seven days so replaying an import ID returns the original result.
 */

const SYNC_RETENTION_DAYS = 7

/** What a mapping sub-node hands to the validator sub-nodes: the mapped rows and their feed row numbers. */
export type SyncBatch<Row = unknown> = {
  rows: Row[]
  row_numbers: number[]
  /** Settings of the root that a validator may need, such as the price list being synced. */
  context?: Record<string, unknown>
}

/** Port kinds of Price Sync. Reusable sources and validators list these beside their inventory kinds. */
export const PRICE_SOURCE_KIND = "price-source"
export const PRICE_MAPPING_KIND = "price-mapping"
export const PRICE_VALIDATOR_KIND = "price-validator"

/** Port kinds of Product Import. */
export const PRODUCT_SOURCE_KIND = "product-source"
export const PRODUCT_MAPPING_KIND = "product-mapping"
export const PRODUCT_VALIDATOR_KIND = "product-validator"

export type SyncPlan<Change, Write> = { changes: Change[]; issues: string[]; write: Write }

export type SyncResult<Change> = {
  changes: Change[]
  issues: string[]
  fingerprint: string
  lock_owner: string
}

type SyncWorkflowInput<Snapshot> = {
  snapshot: Snapshot
  fingerprint: string
  lock_owner: string
  preview_token?: string
}

export const syncHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

/** A preview token is the hash of a preview's changes. */
export const isPreviewToken = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f\d]{64}$/.test(value)

/** The registered workflow id for a sync named, for example, `inventory-sync`. */
export const syncWorkflowId = (name: string) => `automation-${name}`

type SyncWorkflowConfig<Snapshot, Change, Write> = {
  /** Names the workflow (`automation-<name>`) and its steps. */
  name: string
  /** Applies of this sync take this lock one at a time. */
  lockKey: string
  /** Works out what would change, and why a snapshot cannot be applied, without writing. */
  plan(snapshot: Snapshot, container: MedusaContainer): Promise<SyncPlan<Change, Write>>
  /** Issue raised when an apply carries a preview token that no longer matches the plan. */
  staleMessage: string
  /**
   * The writes to run, in order. Each runs as a step of the workflow only when `applies` says the plan
   * has something for it, for example `someWorkflow.runAsStep({ input: write })`. A `when` cannot be nested
   * inside another (the inner one overwrites the outer's state), so a sync that writes through several
   * workflows lists them here and each gets its own top-level `when`.
   */
  writes: { name: string; applies(write: Write): boolean; run(write: Write): void }[]
}

export function createSyncWorkflow<Snapshot, Change, Write>(config: SyncWorkflowConfig<Snapshot, Change, Write>) {
  const planStep = createStep(`plan-${config.name}`, async (input: SyncWorkflowInput<Snapshot>, { container }) => {
    const { changes, issues, write } = await config.plan(input.snapshot, container)
    if (!issues.length && input.preview_token && input.preview_token !== syncHash(changes)) {
      issues.push(config.staleMessage)
    }
    return new StepResponse({ changes, issues, write })
  })

  return createWorkflow(
    {
      name: syncWorkflowId(config.name),
      store: true,
      idempotent: true,
      retentionTime: SYNC_RETENTION_DAYS * 24 * 60 * 60,
    },
    (input: SyncWorkflowInput<Snapshot>) => {
      const lock = { key: config.lockKey, ownerId: input.lock_owner }
      acquireLockStep({ ...lock, timeout: 30, ttl: 120 })
      const plan = planStep(input)
      for (const step of config.writes) {
        when(step.name, { plan }, ({ plan }) => !plan.issues.length && step.applies(plan.write as Write)).then(() => {
          step.run(plan.write as Write)
        })
      }
      releaseLockStep(lock)

      return new WorkflowResponse(transform({ input, plan }, ({ input, plan }) => ({
        fingerprint: input.fingerprint,
        lock_owner: input.lock_owner,
        changes: plan.changes,
        issues: plan.issues,
      })))
    }
  )
}

type ApplyArgs<Snapshot> = {
  container: MedusaContainer
  workflowId: string
  automationId: string
  importId: string
  snapshot: Snapshot
  previewToken?: string
  /** Prefix of the error raised while an import is still running, such as `inventory_sync`. */
  label: string
}

export type ApplyOutcome<Change> =
  | { issues: string[] }
  | { changes: Change[]; changed: number; replayed: boolean }

/**
 * Runs a sync workflow for an import. The transaction ID comes from the automation and import ID,
 * so the same import replays the original outcome instead of writing again. An ID that already
 * belongs to a different snapshot or preview token is rejected.
 */
export async function applySync<Snapshot, Change extends { action: string }>(
  { container, workflowId, automationId, importId, snapshot, previewToken, label }: ApplyArgs<Snapshot>
): Promise<ApplyOutcome<Change>> {
  const fingerprint = syncHash({ snapshot, preview_token: previewToken })
  const lockOwner = randomUUID()
  const engine = container.resolve(Modules.WORKFLOW_ENGINE)
  const { result, transaction }: { result?: SyncResult<Change>; transaction: { hasFinished(): boolean } } = await engine.run(
    workflowId,
    {
      transactionId: syncHash([automationId, importId]),
      input: { snapshot, fingerprint, preview_token: previewToken, lock_owner: lockOwner },
      throwOnError: true,
    }
  )
  if (!transaction.hasFinished() || !result) {
    throw new MedusaError(MedusaError.Types.CONFLICT, `${label}: this import is still running`)
  }
  if (result.fingerprint !== fingerprint) return { issues: ["This import ID already belongs to a different snapshot or preview token."] }
  if (result.issues.length) return { issues: result.issues }
  return {
    changes: result.changes,
    changed: result.changes.filter(({ action }) => action !== "unchanged").length,
    replayed: result.lock_owner !== lockOwner,
  }
}
