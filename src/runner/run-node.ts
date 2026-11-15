import { EvaluationLimits, ExpressionContext, evaluateExpression, isExpression, resolveParameters, safeFunction } from "../expression"
import type { NodeDefinition } from "../nodes/registry"
import { AutomationTrigger } from "../types"

const MAX_LOGGED_VALUE_LENGTH = 50_000

/** Keeps the run log bounded: oversized values are replaced by a marker. */
/** True when a failure of this node should not fail the run. */
export const continuesOnError = (node: { type: string; on_error?: string }) =>
  (node.on_error === "continue" || node.on_error === "branch") && node.type !== "trigger"

/** What a node that carries on after a failure hands to the next one, and the output it leaves by. */
export function errorContinuation(node: { name: string; on_error?: string }, message: string): { output: unknown; branch: string } {
  return { output: { error: { message, node: node.name } }, branch: node.on_error === "branch" ? "error" : "main" }
}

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
  /** The fields of the credentials the node's settings name, for `$credentials.Name.field`. */
  credentials?: Record<string, Record<string, string>>
}): ExpressionContext {
  const { trigger, automation, runId, now, input, outputsByName, credentials } = args

  return {
    $json: input,
    $trigger: trigger,
    $loop: trigger.loop ?? null,
    $workflow: { id: automation.id, name: automation.name },
    $execution: { id: runId },
    $vars: automation.variables ?? {},
    $credentials: credentials ?? {},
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

/** Resolves a node's expressions, except those of parameters the node asked to evaluate itself. */
export function resolveNodeParameters(
  definition: Pick<NodeDefinition, "deferred">,
  parameters: Record<string, unknown>,
  context: ExpressionContext,
  limits?: Partial<EvaluationLimits>
): Record<string, unknown> {
  const deferred = new Set(definition.deferred ?? [])
  if (!deferred.size) return resolveParameters(parameters, context, limits)
  const keep = Object.entries(parameters).filter(([key]) => deferred.has(key))
  const rest = Object.entries(parameters).filter(([key]) => !deferred.has(key))
  return { ...resolveParameters(Object.fromEntries(rest), context, limits), ...Object.fromEntries(keep) }
}

/** The `evaluate` a node is given: evaluates an expression in the node's own context, plus the extra variables. */
export function makeEvaluate(context: ExpressionContext, limits?: Partial<EvaluationLimits>) {
  return (expression: unknown, scope?: Record<string, unknown>): unknown =>
    isExpression(expression) ? evaluateExpression(expression, scope ? { ...context, ...scope } : context, limits) : expression
}
