import AutomationModuleService from "./modules/automation/service"
import { WebhookResponse } from "./nodes/builtin/respond-to-webhook"

export const RESPOND_NODE_TYPE = "respond_to_webhook"
export const WEBHOOK_RESPONSE_WAIT_MS = 30_000

type RunLike = { id: string; status: string; error?: string | null; node_runs?: any }

/** What the first successful Respond to webhook node of a run decided, if any. */
export function responseOfRun(run: RunLike): WebhookResponse | null {
  const items: any[] = Array.isArray(run.node_runs) ? run.node_runs : run.node_runs?.items ?? []
  const hit = items.find((n) => n?.node_type === RESPOND_NODE_TYPE && n.status === "success" && n.output && typeof n.output === "object")
  return hit ? (hit.output as WebhookResponse) : null
}

export type WebhookReply = { status: number; headers: Record<string, string>; body: unknown }

/**
 * The answer for a webhook that waits for a Respond to webhook node: its answer when the run
 * has one, an error when the run failed first, and otherwise (a durable run that is still
 * going after `waitMs`) 202 with the run id.
 */
export async function replyForRun(
  service: AutomationModuleService,
  runId: string,
  opts: { waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<WebhookReply> {
  const waitMs = opts.waitMs ?? WEBHOOK_RESPONSE_WAIT_MS
  const pollMs = opts.pollMs ?? 300
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)))
  const deadline = Date.now() + waitMs

  for (;;) {
    const run = (await service.retrieveAutomationRun(runId)) as unknown as RunLike
    const answer = responseOfRun(run)
    if (answer) return answer
    if (run.status === "failed") {
      return { status: 500, headers: {}, body: { run_id: run.id, status: "failed", error: run.error ?? "The automation failed" } }
    }
    if (run.status === "canceled") {
      return { status: 409, headers: {}, body: { run_id: run.id, status: "canceled" } }
    }
    if (run.status === "success") {
      return { status: 200, headers: {}, body: { run_id: run.id, status: "success" } }
    }
    if (Date.now() >= deadline) {
      return { status: 202, headers: {}, body: { run_id: run.id, status: run.status } }
    }
    await sleep(pollMs)
  }
}
