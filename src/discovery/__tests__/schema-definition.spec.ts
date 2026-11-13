import { checkSchemaDefinition } from "../schema-definition"

const defs = { Address: { type: "object" } }
const check = (schema: unknown) => checkSchemaDefinition(schema, defs)

describe("checkSchemaDefinition", () => {
  it("accepts schemas made of the supported keywords", () => {
    expect(
      check({
        type: "object",
        title: "Customer",
        properties: {
          email: { type: "string", format: "email", description: "Where to write" },
          tier: { enum: ["gold", "silver"], default: "silver" },
          address: { $ref: "#/definitions/Address" },
          tags: { type: "array", items: { type: "string" } },
          note: { anyOf: [{ type: "null" }, { type: "string" }] },
          "x-ui": { type: "string", "x-widget": "textarea" },
        },
        required: ["email"],
      })
    ).toEqual([])
  })

  it("rejects unknown keywords, which are usually typos", () => {
    expect(check({ type: "object", propertes: {} })).toEqual(['schema: unknown keyword "propertes"'])
  })

  it("rejects a type that is not a JSON type", () => {
    expect(check({ type: "str" })).toEqual(['schema.type: "str" is not a JSON type'])
  })

  it("rejects a $ref to a type that does not exist", () => {
    expect(check({ properties: { a: { $ref: "#/definitions/Nope" } } })).toEqual([
      'schema.properties.a.$ref: "#/definitions/Nope" does not exist in definitions',
    ])
  })

  it("rejects required fields that are not properties", () => {
    expect(check({ properties: { a: { type: "string" } }, required: ["a", "b"] })).toEqual([
      'schema.required: "b" is not in properties',
    ])
  })

  it("reports the path of a nested problem", () => {
    expect(check({ properties: { list: { type: "array", items: { type: "nope" } } } })).toEqual([
      'schema.properties.list.items.type: "nope" is not a JSON type',
    ])
  })

  it("limits size and depth", () => {
    let deep: any = { type: "string" }
    for (let i = 0; i < 40; i++) deep = { properties: { a: deep } }
    expect(check(deep).some((m) => m.includes("deeper than"))).toBe(true)
    expect(check({ description: "x".repeat(300_000) })[0]).toContain("larger than")
  })
})
