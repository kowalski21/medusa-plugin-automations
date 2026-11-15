import { checkExpression, evaluateExpression, isExpression } from "../../expression"
import { safeFunction } from "../../expression/safety"
import type { Scope } from "./expression-scope"

export type Preview =
  | { kind: "error"; message: string }
  | { kind: "value"; text: string }
  | null

/**
 * What an expression gives, worked out in the editor with the same
 * interpreter the server uses. Syntax errors are always reported; a value is
 * only shown when it was computed from a real run, because values guessed
 * from a schema would be misleading.
 */
export function previewExpression(expression: string, scope: Scope): Preview {
  if (!isExpression(expression) || expression.length < 2) {
    return null
  }
  const syntax = checkExpression(expression)
  if (syntax) {
    return { kind: "error", message: syntax }
  }
  if (scope.json.source !== "run") {
    return null
  }

  const now = new Date()
  const nodes = scope.nodes
  try {
    const value = evaluateExpression(expression, {
      $json: scope.json.value,
      $trigger: scope.trigger.value,
      $loop: scope.loop?.value ?? null,
      $workflow: { id: "", name: "" },
      $execution: { id: "" },
      $vars: scope.vars,
      $now: now.toISOString(),
      $today: now.toISOString().slice(0, 10),
      $: safeFunction((name: unknown) => {
        const node = typeof name === "string" ? nodes.get(name) : undefined
        if (!node || node.source !== "run") {
          throw new Error(`Node "${String(name)}" has no data from this run`)
        }
        return { json: node.value }
      }),
    })
    const text = typeof value === "string" ? value : JSON.stringify(value) ?? "undefined"
    return { kind: "value", text: text.length > 200 ? `${text.slice(0, 200)}…` : text }
  } catch (error) {
    return { kind: "error", message: (error as Error).message }
  }
}
