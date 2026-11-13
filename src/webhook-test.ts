import { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"

/** How long the test URL listens for a call. */
export const LISTEN_SECONDS = 120
/** How long a captured payload is kept for the editor to pick up. */
const KEEP_SECONDS = 15 * 60

export type CapturedCall = {
  body: unknown
  query: Record<string, unknown>
  received_at: string
}

export type WebhookTestState = {
  listening: boolean
  expires_at: string
  captured?: CapturedCall
}

const keyFor = (automationId: string) => `automations:webhook-test:${automationId}`
const cacheOf = (container: MedusaContainer) => container.resolve(Modules.CACHE) as any

/**
 * Listening for a test call is kept in the cache module, so with a shared
 * cache (Redis) the call can reach a different server than the editor does.
 */
export async function startListening(container: MedusaContainer, automationId: string): Promise<WebhookTestState> {
  const state: WebhookTestState = {
    listening: true,
    expires_at: new Date(Date.now() + LISTEN_SECONDS * 1000).toISOString(),
  }
  await cacheOf(container).set(keyFor(automationId), state, LISTEN_SECONDS)
  return state
}

/** The state, or null when nothing is listening and nothing was captured. */
export async function readState(container: MedusaContainer, automationId: string): Promise<WebhookTestState | null> {
  const state = (await cacheOf(container).get(keyFor(automationId))) as WebhookTestState | null
  if (!state) return null
  // a listener that ran out of time is reported as stopped, whatever the cache still holds
  if (state.listening && new Date(state.expires_at).getTime() <= Date.now()) return { ...state, listening: false }
  return state
}

export async function stopListening(container: MedusaContainer, automationId: string): Promise<void> {
  await cacheOf(container).invalidate(keyFor(automationId))
}

/** Stores the call when something is listening, and stops listening: one call is captured. False when nothing was listening. */
export async function captureCall(container: MedusaContainer, automationId: string, call: CapturedCall): Promise<boolean> {
  const state = await readState(container, automationId)
  if (!state?.listening) return false
  await cacheOf(container).set(keyFor(automationId), { ...state, listening: false, captured: call }, KEEP_SECONDS)
  return true
}
