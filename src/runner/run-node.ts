import { ExpressionContext, safeFunction } from "../expression"
import { AutomationTrigger } from "../types"

const MAX_LOGGED_VALUE_LENGTH = 50_000

/** Keeps the run log bounded: oversized values are replaced by a marker. */
export function forLog(value: unknown): unknown {
  let serialised: string | undefined
  try {
    serialised = JSON.stringify(value)
  } catch {
    return "[not serialisable]"
  }
  if (serialised === undefined) {
    return null
  }
  return serialised.length > MAX_LOGGED_VALUE_LENGTH
    ? `[truncated: ${serialised.length} characters]`
    : JSON.parse(serialised)
}

/**
 * The variables an expression can read. Shared by both execution modes so
 * an automation evaluates the same way in either.
 */
export function buildExpressionContext(args: {
  trigger: AutomationTrigger
  automation: { id: string; name: string; variables?: Record<string, unknown> | null }
  runId: string
  now: Date
  input: unknown
  /** Outputs of nodes that already ran, by node name. */
  outputsByName: Record<string, unknown>
}): ExpressionContext {
  const { trigger, automation, runId, now, input, outputsByName } = args

  return {
    $json: input,
    $trigger: trigger,
    $workflow: { id: automation.id, name: automation.name },
    $execution: { id: runId },
    $vars: automation.variables ?? {},
    $now: now.toISOString(),
    $today: now.toISOString().slice(0, 10),
    // `$('Node name').json` reads the latest output of an earlier node
    $: safeFunction((name: unknown) => {
      if (typeof name !== "string" || !(name in outputsByName)) {
        throw new Error(`Node "${String(name)}" has not run yet`)
      }
      return { json: outputsByName[name] }
    }),
  }
}
