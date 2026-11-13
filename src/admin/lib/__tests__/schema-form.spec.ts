import { describe as suite, expect, it } from "@jest/globals"
import { describe, emptyValue, fromExpression, looseType, parseLoose, resolve, showLoose, toExpression } from "../schema-form"

const defs = {
  Address: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  Loop: { $ref: "#/definitions/Address" },
}

suite("schema-form", () => {
  it("follows references and keeps the description", () => {
    expect(resolve({ $ref: "#/definitions/Loop", description: "Where" }, defs)).toMatchObject({
      type: "object",
      description: "Where",
    })
    expect(resolve({ $ref: "#/definitions/Missing" }, defs)).toEqual({})
  })

  it("picks a control for each kind of schema", () => {
    const kind = (schema: any) => describe(schema, defs).kind
    expect(kind({ type: "string" })).toBe("string")
    expect(kind({ type: "integer" })).toBe("number")
    expect(kind({ type: "boolean" })).toBe("boolean")
    expect(kind({ enum: ["a", "b"] })).toBe("enum")
    expect(kind({ const: "x" })).toBe("enum")
    expect(kind({ type: "array", items: { type: "string" } })).toBe("array")
    expect(kind({ type: "array", items: [{ type: "string" }] })).toBe("json")
    expect(kind({ $ref: "#/definitions/Address" })).toBe("object")
    expect(kind({ type: "object", additionalProperties: { type: "string" } })).toBe("map")
    expect(kind({ type: "object" })).toBe("map")
    expect(kind({})).toBe("any")
    expect(kind({ type: ["number", "string"] })).toBe("any")
    expect(kind({ anyOf: [{ type: "string" }, { type: "boolean" }] })).toBe("any")
    expect(kind({ anyOf: [{ type: "string" }, { type: "object" }] })).toBe("json")
  })

  it("shows a nullable field as the field itself", () => {
    const d = describe({ anyOf: [{ type: "null" }, { type: "string" }] }, defs)
    expect(d).toMatchObject({ kind: "string", nullable: true })
  })

  it("reads loosely typed text as JSON where it can", () => {
    expect(parseLoose("12")).toBe(12)
    expect(parseLoose("true")).toBe(true)
    expect(parseLoose("null")).toBeNull()
    expect(parseLoose('{"a":1}')).toEqual({ a: 1 })
    expect(parseLoose("hello")).toBe("hello")
    // quotes force text
    expect(parseLoose('"12"')).toBe("12")
    expect(parseLoose('"true"')).toBe("true")
    expect(parseLoose("={{ $json.a }}")).toBe("={{ $json.a }}")
    expect(showLoose(12)).toBe("12")
    expect(showLoose("x")).toBe("x")
    // text that would read back as a number is shown in quotes, so editing it keeps it text
    expect(showLoose("12")).toBe('"12"')
    expect(showLoose("true")).toBe('"true"')
    expect(parseLoose(showLoose("12"))).toBe("12")
    expect(parseLoose(showLoose(12))).toBe(12)
    expect(parseLoose(showLoose('say "hi"'))).toBe('say "hi"')
    expect(showLoose("={{ $json.a }}")).toBe("={{ $json.a }}")
    expect(looseType(12)).toBe("number")
    expect(looseType("12")).toBe("text")
    expect(looseType(false)).toBe("true/false")
    expect(looseType(undefined)).toBeNull()
    expect(showLoose(undefined)).toBe("")
  })

  it("converts a field to an expression and back", () => {
    expect(toExpression("a@b.c")).toBe("=a@b.c")
    expect(toExpression(5)).toBe("=5")
    expect(toExpression(undefined)).toBe("=")
    expect(fromExpression("=a@b.c", "string")).toBe("a@b.c")
    expect(fromExpression("=5", "number")).toBe(5)
    expect(fromExpression("=", "number")).toBeUndefined()
  })

  it("makes an empty value for a new field", () => {
    expect(emptyValue({ type: "object", properties: { a: { type: "string" } } }, defs)).toEqual({})
    expect(emptyValue({ type: "array", items: {} }, defs)).toEqual([])
    expect(emptyValue({ enum: ["x", "y"] }, defs)).toBe("x")
    expect(emptyValue({ type: "string" }, defs)).toBe("")
  })
})
