import type * as TS from "typescript"

export type JsonSchema = Record<string, unknown>

type TSModule = typeof TS

/** Types that are unions or classes in TypeScript but plain values in JSON. */
const KNOWN_TYPES: Record<string, JsonSchema> = {
  BigNumberInput: { type: ["number", "string"] },
  BigNumberValue: { type: ["number", "string"] },
  BigNumber: { type: ["number", "string"] },
  Date: { type: "string", format: "date-time" },
}

const ANONYMOUS_NAMES = new Set(["__type", "__object", "__function", "Object"])

/**
 * Turns TypeScript types into JSON Schema. Named object types go to
 * `definitions` and are referenced with `$ref`, which keeps big DTOs small
 * and makes recursive types finish.
 */
export class SchemaBuilder {
  readonly definitions: Record<string, JsonSchema> = {}
  private readonly keys = new Map<TS.Type, string>()

  constructor(
    private readonly ts: TSModule,
    private readonly checker: TS.TypeChecker,
    private readonly maxDepth = 7
  ) {}

  /** The schema of a type, or `undefined` for things JSON cannot carry. */
  build(type: TS.Type, depth = 0): JsonSchema | undefined {
    const { ts, checker } = this
    const flags = type.flags

    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
      return {}
    }
    if (flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never)) {
      return undefined
    }
    if (flags & ts.TypeFlags.Null) {
      return { type: "null" }
    }
    if (flags & ts.TypeFlags.StringLiteral) {
      return { const: (type as TS.StringLiteralType).value }
    }
    if (flags & ts.TypeFlags.NumberLiteral) {
      return { const: (type as TS.NumberLiteralType).value }
    }
    if (flags & ts.TypeFlags.BooleanLiteral) {
      return { const: checker.typeToString(type) === "true" }
    }
    if (flags & (ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral)) {
      return { type: "string" }
    }
    if (flags & (ts.TypeFlags.Number | ts.TypeFlags.BigInt)) {
      return { type: "number" }
    }
    if (flags & ts.TypeFlags.Boolean) {
      return { type: "boolean" }
    }

    const known = this.knownSchema(type)
    if (known) {
      return known
    }

    if (flags & ts.TypeFlags.Union) {
      return this.union(type as TS.UnionType, depth)
    }
    if (flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) {
      return this.object(type, depth)
    }

    return {}
  }

  private knownSchema(type: TS.Type): JsonSchema | undefined {
    const name = type.aliasSymbol?.name ?? type.symbol?.name
    return name ? KNOWN_TYPES[name] : undefined
  }

  private union(type: TS.UnionType, depth: number): JsonSchema | undefined {
    const members = type.types.filter(
      (member) =>
        !(
          member.flags &
          (this.ts.TypeFlags.Undefined | this.ts.TypeFlags.Void)
        )
    )

    const literals = members.filter((m) =>
      m.flags & (this.ts.TypeFlags.StringLiteral | this.ts.TypeFlags.NumberLiteral)
    )
    const booleans = members.filter((m) => m.flags & this.ts.TypeFlags.BooleanLiteral)
    const rest = members.filter(
      (m) => !literals.includes(m) && !booleans.includes(m)
    )

    const options: JsonSchema[] = []
    if (literals.length) {
      options.push({
        enum: literals.map((m) => (m as TS.LiteralType).value),
      })
    }
    if (booleans.length === 2) {
      options.push({ type: "boolean" })
    } else {
      for (const m of booleans) {
        options.push(this.build(m, depth)!)
      }
    }
    for (const member of rest) {
      const schema = this.build(member, depth)
      if (schema) {
        options.push(schema)
      }
    }

    const unique = [
      ...new Map(options.map((o) => [JSON.stringify(o), o])).values(),
    ]
    if (unique.length === 0) {
      return undefined
    }
    return unique.length === 1 ? unique[0] : { anyOf: unique }
  }

  private object(type: TS.Type, depth: number): JsonSchema | undefined {
    const { ts, checker } = this

    if (type.getCallSignatures().length > 0) {
      return undefined
    }
    if (checker.isArrayType(type)) {
      const [element] = checker.getTypeArguments(type as TS.TypeReference)
      const items = element ? this.build(element, depth + 1) : {}
      return { type: "array", items: items ?? {} }
    }
    if (checker.isTupleType(type)) {
      const items = checker
        .getTypeArguments(type as TS.TypeReference)
        .map((item) => this.build(item, depth + 1) ?? {})
      return { type: "array", items, minItems: items.length }
    }

    const properties = checker.getPropertiesOfType(type)
    const indexInfos = checker.getIndexInfosOfType(type)

    if (properties.length === 0) {
      const stringIndex = indexInfos.find(
        (info) => info.keyType.flags & ts.TypeFlags.String
      )
      if (stringIndex) {
        const value = this.build(stringIndex.type, depth + 1)
        return {
          type: "object",
          ...(value && Object.keys(value).length
            ? { additionalProperties: value }
            : {}),
        }
      }
      return { type: "object" }
    }

    const named = this.nameFor(type)
    if (named && this.definitions[named]) {
      return { $ref: `#/definitions/${named}` }
    }
    if (depth > this.maxDepth) {
      return { type: "object", "x-truncated": true }
    }
    if (named) {
      // reserve the name first so a type that contains itself finishes
      this.definitions[named] = {}
    }

    const required: string[] = []
    const shape: Record<string, JsonSchema> = {}

    for (const property of properties) {
      const declaration =
        property.valueDeclaration ?? property.declarations?.[0]
      const propertyType =
        (checker as any).getTypeOfSymbol?.(property) ??
        (declaration
          ? checker.getTypeOfSymbolAtLocation(property, declaration)
          : undefined)
      if (!propertyType) {
        continue
      }
      const schema = this.build(propertyType, depth + 1)
      if (!schema) {
        continue
      }

      const description = this.ts
        .displayPartsToString(property.getDocumentationComment(checker))
        .trim()
      shape[property.name] = description ? { ...schema, description } : schema

      const optional =
        property.flags & ts.SymbolFlags.Optional ||
        (propertyType.flags & ts.TypeFlags.Union &&
          (propertyType as TS.UnionType).types.some(
            (t) => t.flags & ts.TypeFlags.Undefined
          ))
      if (!optional) {
        required.push(property.name)
      }
    }

    const schema: JsonSchema = {
      type: "object",
      properties: shape,
      ...(required.length ? { required } : {}),
    }

    if (named) {
      this.definitions[named] = schema
      return { $ref: `#/definitions/${named}` }
    }
    return schema
  }

  /** A stable definition name for named object types, else undefined. */
  private nameFor(type: TS.Type): string | undefined {
    const existing = this.keys.get(type)
    if (existing) {
      return existing
    }

    const symbol = type.aliasSymbol ?? type.symbol
    if (!symbol || ANONYMOUS_NAMES.has(symbol.name)) {
      return undefined
    }
    // Compiler-made wrappers (Partial<X>, Omit<X, ...>) read better inline
    if (symbol.flags & this.ts.SymbolFlags.TypeLiteral) {
      return undefined
    }

    // Generic instantiations (BaseFilterable<X>) get their own name, which
    // is what stops recursive filter types from expanding at every level
    const label = type.aliasTypeArguments?.length
      ? this.checker.typeToString(type, undefined, this.ts.TypeFormatFlags.NoTruncation)
      : symbol.name
    const base = label.replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 100)
    let name = base
    for (let n = 2; this.nameTaken(name, type); n++) {
      name = `${base}~${n}`
    }
    this.keys.set(type, name)
    return name
  }

  private nameTaken(name: string, type: TS.Type): boolean {
    for (const [other, key] of this.keys) {
      if (key === name && other !== type) {
        return true
      }
    }
    return false
  }
}
