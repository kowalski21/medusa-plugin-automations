import { ExpressionError } from "./errors"
import { GLOBALS } from "./globals"
import { copyEntries, findMethod } from "./methods"
import { Node } from "./parser"
import {
  DEFAULT_LIMITS,
  EvaluationLimits,
  assertKeyAllowed,
  checkSize,
  isPlainObject,
  isPrimitive,
  isSafeFunction,
  readProperty,
  safeFunction,
  stringify,
  toPropertyKey,
} from "./safety"

export type ExpressionContext = Record<string, unknown>

type Scope = {
  variables: Map<string, unknown>
  parent?: Scope
}

/**
 * Evaluates a parsed expression by walking its syntax tree. Expression text
 * is never turned into JavaScript code: every operation an expression can
 * perform is one of the cases below.
 */
export class Interpreter {
  private steps = 0
  private callDepth = 0
  private readonly limits: EvaluationLimits

  constructor(
    private readonly context: ExpressionContext,
    limits: Partial<EvaluationLimits> = {}
  ) {
    this.limits = { ...DEFAULT_LIMITS, ...limits }
  }

  run(node: Node): unknown {
    try {
      return this.evaluate(node, undefined)
    } catch (error) {
      if (error instanceof ExpressionError) {
        throw error
      }
      if (error instanceof RangeError) {
        throw new ExpressionError("Expression is too deeply nested or too large")
      }
      throw new ExpressionError((error as Error)?.message ?? "Evaluation failed")
    }
  }

  private evaluate(node: Node, scope: Scope | undefined): unknown {
    if (++this.steps > this.limits.maxSteps) {
      throw new ExpressionError(
        `Expression exceeded the limit of ${this.limits.maxSteps} steps`
      )
    }

    switch (node.type) {
      case "Literal":
        return node.value

      case "Identifier":
        return this.lookup(node.name, scope, node.pos)

      case "Template": {
        let result = node.quasis[0]
        for (let index = 0; index < node.expressions.length; index++) {
          result += stringify(this.evaluate(node.expressions[index], scope))
          result += node.quasis[index + 1]
          checkSize(result, this.limits)
        }
        return result
      }

      case "Member": {
        const target = this.evaluate(node.object, scope)
        if (target === null || target === undefined) {
          if (node.optional) {
            return undefined
          }
          throw new ExpressionError(
            `Cannot read ${this.describeProperty(node, scope)} of ${target}`,
            node.pos
          )
        }
        return readProperty(target, this.propertyKey(node, scope))
      }

      case "Call":
        return checkSize(this.call(node, scope), this.limits)

      case "Unary": {
        const value = this.evaluate(node.argument, scope)
        switch (node.operator) {
          case "!":
            return !value
          case "typeof":
            return typeof value
          case "-":
            return -this.toNumber(value)
          default:
            return this.toNumber(value)
        }
      }

      case "Binary":
        return this.binary(node, scope)

      case "Conditional":
        return this.evaluate(node.test, scope)
          ? this.evaluate(node.consequent, scope)
          : this.evaluate(node.alternate, scope)

      case "Array":
        return checkSize(this.evaluateList(node.elements, scope), this.limits)

      case "Object": {
        const entries: [string, unknown][] = []
        for (const property of node.properties) {
          if (property.kind === "spread") {
            const source = this.evaluate(property.argument, scope)
            if (source === null || source === undefined) {
              continue
            }
            if (!isPlainObject(source)) {
              throw new ExpressionError("Only objects can be spread into an object")
            }
            entries.push(...Object.entries(source))
          } else {
            const key = toPropertyKey(this.evaluate(property.key, scope))
            entries.push([key, this.evaluate(property.value, scope)])
          }
        }
        return copyEntries(entries)
      }

      case "Arrow": {
        const { params, body } = node
        return safeFunction((...args: unknown[]) => {
          if (++this.callDepth > this.limits.maxCallDepth) {
            throw new ExpressionError("Too many nested function calls")
          }
          const variables = new Map<string, unknown>()
          params.forEach((param, index) => variables.set(param, args[index]))
          try {
            return this.evaluate(body, { variables, parent: scope })
          } finally {
            this.callDepth--
          }
        })
      }

      case "Spread":
        throw new ExpressionError("Unexpected spread")
    }
  }

  private lookup(name: string, scope: Scope | undefined, pos: number): unknown {
    for (let current = scope; current; current = current.parent) {
      if (current.variables.has(name)) {
        return current.variables.get(name)
      }
    }
    assertKeyAllowed(name)
    if (Object.hasOwn(this.context, name)) {
      return this.context[name]
    }
    if (Object.hasOwn(GLOBALS, name)) {
      return GLOBALS[name]
    }
    throw new ExpressionError(`"${name}" is not defined`, pos)
  }

  private propertyKey(
    node: Extract<Node, { type: "Member" }>,
    scope: Scope | undefined
  ): string {
    return toPropertyKey(this.evaluate(node.property, scope))
  }

  private describeProperty(
    node: Extract<Node, { type: "Member" }>,
    scope: Scope | undefined
  ): string {
    return node.computed ? "a property" : `"${this.propertyKey(node, scope)}"`
  }

  private evaluateList(nodes: Node[], scope: Scope | undefined): unknown[] {
    const values: unknown[] = []
    for (const node of nodes) {
      if (node.type === "Spread") {
        const spread = this.evaluate(node.argument, scope)
        if (!Array.isArray(spread)) {
          throw new ExpressionError("Only arrays can be spread")
        }
        values.push(...spread)
      } else {
        values.push(this.evaluate(node, scope))
      }
      checkSize(values, this.limits)
    }
    return values
  }

  private call(
    node: Extract<Node, { type: "Call" }>,
    scope: Scope | undefined
  ): unknown {
    const { callee } = node

    if (callee.type === "Member") {
      const target = this.evaluate(callee.object, scope)
      if (target === null || target === undefined) {
        if (callee.optional) {
          return undefined
        }
        throw new ExpressionError(
          `Cannot call ${this.describeProperty(callee, scope)} of ${target}`,
          callee.pos
        )
      }

      const name = this.propertyKey(callee, scope)
      const own = readProperty(target, name)

      if (own === undefined || own === null) {
        const method = findMethod(target, name)
        if (method) {
          return method(this.evaluateList(node.args, scope), this.limits)
        }
        if (node.optional) {
          return undefined
        }
        throw new ExpressionError(`"${name}" is not a function`, callee.pos)
      }

      return this.invoke(own, name, node, scope)
    }

    const value = this.evaluate(callee, scope)
    if ((value === null || value === undefined) && node.optional) {
      return undefined
    }
    const name = callee.type === "Identifier" ? callee.name : "expression"
    return this.invoke(value, name, node, scope)
  }

  private invoke(
    value: unknown,
    name: string,
    node: Extract<Node, { type: "Call" }>,
    scope: Scope | undefined
  ): unknown {
    if (!isSafeFunction(value)) {
      throw new ExpressionError(`"${name}" is not a function`, node.pos)
    }
    return value(...this.evaluateList(node.args, scope))
  }

  private binary(
    node: Extract<Node, { type: "Binary" }>,
    scope: Scope | undefined
  ): unknown {
    const left = this.evaluate(node.left, scope)

    switch (node.operator) {
      case "&&":
        return left ? this.evaluate(node.right, scope) : left
      case "||":
        return left ? left : this.evaluate(node.right, scope)
      case "??":
        return left === null || left === undefined
          ? this.evaluate(node.right, scope)
          : left
    }

    const right = this.evaluate(node.right, scope)

    switch (node.operator) {
      case "===":
        return left === right
      case "!==":
        return left !== right
      case "==":
        return this.looseEquals(left, right)
      case "!=":
        return !this.looseEquals(left, right)
    }

    // Arithmetic and ordering work on primitives only, so no object is ever
    // implicitly converted (which would run its `toString` / `valueOf`).
    if (!isPrimitive(left) || !isPrimitive(right)) {
      throw new ExpressionError(
        `Operator "${node.operator}" cannot be used on objects or arrays`,
        node.pos
      )
    }

    const a = left as any
    const b = right as any

    switch (node.operator) {
      case "+":
        return checkSize(a + b, this.limits)
      case "-":
        return a - b
      case "*":
        return a * b
      case "/":
        return a / b
      case "%":
        return a % b
      case "<":
        return a < b
      case ">":
        return a > b
      case "<=":
        return a <= b
      case ">=":
        return a >= b
    }

    throw new ExpressionError(`Unknown operator "${node.operator}"`, node.pos)
  }

  private looseEquals(left: unknown, right: unknown): boolean {
    if (!isPrimitive(left) || !isPrimitive(right)) {
      return left === right
    }
    // eslint-disable-next-line eqeqeq
    return left == right
  }

  private toNumber(value: unknown): number {
    if (!isPrimitive(value)) {
      throw new ExpressionError("Cannot convert an object or array to a number")
    }
    return Number(value)
  }
}
