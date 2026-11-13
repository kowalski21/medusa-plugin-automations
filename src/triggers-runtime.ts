import { evaluateExpression } from "./expression"
import { buildExpressionContext } from "./runner/run-node"
import { filterExpression } from "./triggers"

/**
 * Whether an event passes an event trigger's filter. `$json` is the event
 * data and `$trigger` is `{ type: "event", name, data }`. A filter that fails
 * to evaluate does not pass, and says why.
 */
export function eventFilterVerdict(
  filter: string,
  event: { name: string; data: unknown; automationId?: string }
): { pass: boolean; error?: string } {
  try {
    const context = buildExpressionContext({
      trigger: { type: "event", name: event.name, data: event.data },
      automation: { id: event.automationId ?? "", name: "" },
      runId: "",
      now: new Date(),
      input: event.data,
      outputsByName: {},
    })
    return { pass: Boolean(evaluateExpression(filterExpression(filter), context)) }
  } catch (error) {
    return { pass: false, error: (error as Error)?.message ?? String(error) }
  }
}
