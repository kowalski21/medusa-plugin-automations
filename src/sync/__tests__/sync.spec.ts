import { INVENTORY_SYNC_WORKFLOW_ID } from "../../types"
import { applySync, isPreviewToken, syncHash, syncWorkflowId } from "../index"

const containerWith = (run: (workflowId: string, options: any) => unknown) =>
  ({ resolve: () => ({ engine: true, run: async (id: string, options: any) => run(id, options) }) }) as any

const base = { workflowId: "automation-test", automationId: "auto_1", importId: "snap-1", snapshot: { rows: [1] }, label: "test_sync" }

describe("sync helpers", () => {
  it("keeps the inventory workflow id stable, because retained imports are keyed by it", () => {
    expect(syncWorkflowId("inventory-sync")).toBe(INVENTORY_SYNC_WORKFLOW_ID)
  })
  it("hashes deterministically and recognises preview tokens", () => {
    expect(syncHash({ a: 1 })).toBe(syncHash({ a: 1 }))
    expect(isPreviewToken(syncHash([]))).toBe(true)
    expect(isPreviewToken("abc")).toBe(false)
    expect(isPreviewToken(undefined)).toBe(false)
  })
})

describe("applySync", () => {
  const finished = { hasFinished: () => true }
  it("derives the transaction from the automation and import, and reports changes", async () => {
    let seen: any
    const outcome = await applySync({
      ...base,
      container: containerWith((id, options) => {
        seen = { id, options }
        return {
          transaction: finished,
          result: { fingerprint: options.input.fingerprint, lock_owner: options.input.lock_owner,
            issues: [], changes: [{ action: "update" }, { action: "unchanged" }] },
        }
      }),
    })
    expect(seen.id).toBe("automation-test")
    expect(seen.options.transactionId).toBe(syncHash(["auto_1", "snap-1"]))
    expect(outcome).toEqual({ changes: [{ action: "update" }, { action: "unchanged" }], changed: 1, replayed: false })
  })
  it("marks a replay when another run owns the stored result", async () => {
    const outcome = await applySync({
      ...base,
      container: containerWith((_id, options) => ({
        transaction: finished,
        result: { fingerprint: options.input.fingerprint, lock_owner: "someone-else", issues: [], changes: [] },
      })),
    })
    expect(outcome).toMatchObject({ replayed: true, changed: 0 })
  })
  it("rejects an import ID that belongs to a different snapshot", async () => {
    const outcome = await applySync({
      ...base,
      container: containerWith(() => ({ transaction: finished, result: { fingerprint: "other", lock_owner: "x", issues: [], changes: [] } })),
    })
    expect(outcome).toEqual({ issues: [expect.stringContaining("different snapshot")] })
  })
  it("passes workflow issues through and reports an unfinished import as a conflict", async () => {
    const issues = await applySync({
      ...base,
      container: containerWith((_id, options) => ({
        transaction: finished,
        result: { fingerprint: options.input.fingerprint, lock_owner: "x", issues: ["bad row"], changes: [] },
      })),
    })
    expect(issues).toEqual({ issues: ["bad row"] })
    await expect(applySync({ ...base, container: containerWith(() => ({ transaction: { hasFinished: () => false } })) }))
      .rejects.toThrow("test_sync: this import is still running")
  })
})
