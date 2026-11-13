import { ExpressionError } from "./errors"
import { ExpressionContext, Interpreter } from "./interpreter"
import { Node, parseEmbeddedExpression } from "./parser"
import { EvaluationLimits, isPlainObject, stringify } from "./safety"

type Chunk = { type: "text"; text: string } | { type: "code"; node: Node }

const CACHE_SIZE = 1_000
const templateCache = new Map<string, Chunk[]>()

/** A parameter value is an expression when it is a string starting with `=`. */
export function isExpression(value: unknown): value is string {
  return typeof value === "string" && value.charAt(0) === "="
}

function parseTemplate(template: string): Chunk[] {
  const cached = templateCache.get(template)
  if (cached) {
    return cached
  }

  const chunks: Chunk[] = []
  let index = 0

  while (index < template.length) {
    const open = template.indexOf("{{", index)
    if (open === -1) {
      chunks.push({ type: "text", text: template.slice(index) })
      break
    }
    if (open > index) {
      chunks.push({ type: "text", text: template.slice(index, open) })
    }
    // The expression parser decides where the expression ends, so `}}`
    // inside strings or nested object literals does not close it early.
    const { node, end } = parseEmbeddedExpression(template, open + 2)
    chunks.push({ type: "code", node })
    index = end
  }

  if (templateCache.size >= CACHE_SIZE) {
    templateCache.delete(templateCache.keys().next().value as string)
  }
  templateCache.set(template, chunks)
  return chunks
}

/** The syntax error of an expression parameter, or null when it parses. */
export function checkExpression(expression: string): string | null {
  if (!isExpression(expression)) {
    return null
  }
  try {
    parseTemplate(expression.slice(1))
    return null
  } catch (error) {
    return (error as Error).message
  }
}

/**
 * Evaluates an expression parameter such as `=Hello {{ $json.name }}`.
 *
 * A template that is exactly one `{{ }}` block returns the block's value
 * with its type intact (object, array, number). Anything else is rendered
 * to a string; `null` and `undefined` render as empty text.
 */
export function evaluateExpression(
  expression: string,
  context: ExpressionContext,
  limits?: Partial<EvaluationLimits>
): unknown {
  if (!isExpression(expression)) {
    return expression
  }

  const chunks = parseTemplate(expression.slice(1))
  const interpreter = new Interpreter(context, limits)

  if (chunks.length === 1 && chunks[0].type === "code") {
    const value = interpreter.run(chunks[0].node)
    if (typeof value === "function") {
      throw new ExpressionError("An expression cannot return a function")
    }
    return value
  }

  let result = ""
  for (const chunk of chunks) {
    result +=
      chunk.type === "text" ? chunk.text : stringify(interpreter.run(chunk.node))
  }
  return result
}

/**
 * Resolves every expression inside a node's parameters, walking nested
 * objects and arrays. Values that are not expressions are returned as-is.
 */
export function resolveParameters<T>(
  parameters: T,
  context: ExpressionContext,
  limits?: Partial<EvaluationLimits>
): T {
  const resolve = (value: unknown): unknown => {
    if (isExpression(value)) {
      return evaluateExpression(value, context, limits)
    }
    if (Array.isArray(value)) {
      return value.map(resolve)
    }
    if (isPlainObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, resolve(item)])
      )
    }
    return value
  }

  return resolve(parameters) as T
}
