import { JsonSchema } from "./schema"

export type WorkflowOverride = {
  workflow_id: string
  label: string | null
  description: string | null
  category: string | null
  hidden: boolean
  input: JsonSchema | null
  output: JsonSchema | null
  definitions: Record<string, JsonSchema> | null
}

type OverrideService = {
  listAutomationWorkflowOverrides(filter: object, config?: object): Promise<any[]>
}

const overrides = new Map<string, WorkflowOverride>()
let timer: NodeJS.Timeout | undefined

const REFRESH_MS = 30_000

const toOverride = (row: any): WorkflowOverride => ({
  workflow_id: row.workflow_id,
  label: row.label ?? null,
  description: row.description ?? null,
  category: row.category ?? null,
  hidden: Boolean(row.hidden),
  input: row.input ?? null,
  output: row.output ?? null,
  definitions: row.definitions ?? null,
})

export const getOverride = (workflowId: string) => overrides.get(workflowId)

/** Applies a change made in this process right away. */
export const setOverride = (row: any) => {
  const override = toOverride(row)
  overrides.set(override.workflow_id, override)
}
export const removeOverride = (workflowId: string) => overrides.delete(workflowId)
export const clearOverrides = () => overrides.clear()

export async function refreshOverrides(service: OverrideService) {
  const rows = await service.listAutomationWorkflowOverrides({}, { take: null })
  overrides.clear()
  for (const row of rows) {
    setOverride(row)
  }
}

/**
 * Loads the overrides and keeps them current. Validation is synchronous and
 * runs in every process, so each one holds a copy: a change made in another
 * process is seen within 30 seconds.
 */
export async function startOverrideRefresh(
  service: OverrideService,
  logger?: { warn(message: string): void }
) {
  const refresh = () =>
    refreshOverrides(service).catch((error) =>
      // the table does not exist yet while migrations are being run
      logger?.warn(`Workflow overrides were not loaded: ${(error as Error).message}`)
    )
  await refresh()
  timer = setInterval(refresh, REFRESH_MS)
  timer.unref()
}

export function stopOverrideRefresh() {
  if (timer) {
    clearInterval(timer)
    timer = undefined
  }
}
