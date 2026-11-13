import { validateAgainstSchema } from "../validate-input"

const definitions = {
  Customer: {
    type: "object",
    properties: {
      email: { anyOf: [{ type: "null" }, { type: "string" }] },
      first_name: { type: "string" },
      tier: { enum: ["gold", "silver"] },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["email"],
  },
}

const schema = {
  type: "object",
  properties: {
    customersData: { type: "array", items: { $ref: "#/definitions/Customer" } },
    additional_data: { type: "object" },
    dry_run: { type: "boolean" },
  },
  required: ["customersData"],
}

const check = (value: unknown) => validateAgainstSchema(value, schema, definitions, "parameters")

describe("validateAgainstSchema", () => {
  it("accepts a valid value", () => {
    expect(check({ customersData: [{ email: "a@b.co", first_name: "Ada", tags: ["x"] }] })).toEqual([])
    expect(check({ customersData: [{ email: null }], dry_run: false })).toEqual([])
  })

  it("reports missing required fields with their path", () => {
    expect(check({})).toEqual(["parameters.customersData: is required"])
    expect(check({ customersData: [{ first_name: "Ada" }] })).toEqual([
      "parameters.customersData[0].email: is required",
    ])
  })

  it("reports wrong types", () => {
    expect(check({ customersData: "nope" })).toEqual(["parameters.customersData: expected array"])
    expect(check({ customersData: [{ email: "a@b.co", first_name: 5 }] })).toEqual([
      "parameters.customersData[0].first_name: expected string",
    ])
    expect(check({ customersData: [{ email: 7 }] })).toEqual([
      "parameters.customersData[0].email: expected null or string",
    ])
  })

  it("reports fields that do not exist, which catches typos", () => {
    expect(check({ customersData: [], dryrun: true })).toEqual([
      "parameters.dryrun: is not a known field",
    ])
  })

  it("checks enums and array items", () => {
    expect(check({ customersData: [{ email: "a@b.co", tier: "bronze" }] })).toEqual([
      'parameters.customersData[0].tier: must be one of "gold", "silver"',
    ])
    expect(check({ customersData: [{ email: "a@b.co", tags: ["a", 2] }] })).toEqual([
      "parameters.customersData[0].tags[1]: expected string",
    ])
  })

  it("accepts an expression anywhere, since its value is only known at run time", () => {
    expect(check({ customersData: "={{ $json.customers }}" })).toEqual([])
    expect(check({ customersData: [{ email: "={{ $json.email }}", first_name: "={{ 1 + 1 }}" }] })).toEqual([])
  })

  it("allows any content for untyped objects", () => {
    expect(check({ customersData: [], additional_data: { anything: [1, 2] } })).toEqual([])
  })

  it("stops on self-referencing types", () => {
    const tree = { Node: { type: "object", properties: { child: { $ref: "#/definitions/Node" } } } }
    let value: any = {}
    for (let i = 0; i < 40; i++) value = { child: value }
    expect(validateAgainstSchema(value, { $ref: "#/definitions/Node" }, tree)).toEqual([])
  })
})
