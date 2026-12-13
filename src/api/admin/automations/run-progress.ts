import type { MedusaContainer } from "@medusajs/framework/types"
import { getNode } from "../../../nodes/registry"

type ShownRun = { id: string; automation_id: string; status: string; node_runs?: any }

/**
 * Adds `progress` to the waiting nodes of waiting runs, from their node type's `progress`,
 * so the canvas can show live status such as approval votes. Never fails the request.
 */
export async function withProgress<T extends ShownRun>(runs: T[], container: MedusaContainer): Promise<T[]> {
  await Promise.all(runs.filter((run) => run.status === "waiting").flatMap((run) =>
    ((run.node_runs?.items ?? []) as any[])
      .filter((item) => item.status === "waiting" && item.pending)
      .map(async (item) => {
        const progress = getNode(item.node_type)?.progress
        if (!progress) return
        try {
          const lines = await progress({ pending: item.pending, run_id: run.id, automation_id: run.automation_id, container })
          if (Array.isArray(lines) && lines.length) item.progress = lines.map(String).slice(0, 3)
        } catch {
          // the status is a nicety; the run still shows without it
        }
      })
  ))
  return runs
}
