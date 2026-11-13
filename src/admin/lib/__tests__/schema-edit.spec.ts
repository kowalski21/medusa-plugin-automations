import {
  addProperty,
  inlineRoot,
  removeProperty,
  sameSchema,
  setDescription,
  setRequired,
  summarize,
} from "../schema-edit"

const defs = {
  Customer: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
  Input: {
    type: "object",
    properties: { customers: { type: "array", items: { $ref: "#/definitions/Customer" } }, note: { type: "string" } },
    required: ["customers"],
  },
}

describe("schema-edit", () => {
  it("inlines a root that is a reference, without touching the definition", () => {
    const root = inlineRoot({ $ref: "#/definitions/Input" }, defs)!
    expect(root.type).toBe("object")
    root.properties.note.description = "x"
    expect((defs.Input.properties.note as any).description).toBeUndefined()
    expect(inlineRoot(null, defs)).toBeNull()
  })

  it("adds, requires, describes and removes fields", () => {
    let s = inlineRoot({ $ref: "#/definitions/Input" }, defs)!
    s = addProperty(s, "priority", "number")
    expect(s.properties.priority).toEqual({ type: "number" })
    expect(addProperty(s, "priority", "string")).toBe(s)
    s = setRequired(s, "priority", true)
    expect(s.required).toEqual(["customers", "priority"])
    s = setRequired(s, "customers", false)
    expect(s.required).toEqual(["priority"])
    s = setDescription(s, "priority", "Higher runs first")
    expect(s.properties.priority.description).toBe("Higher runs first")
    s = setDescription(s, "priority", " ")
    expect(s.properties.priority.description).toBeUndefined()
    s = removeProperty(s, "priority")
    expect(s.properties.priority).toBeUndefined()
    expect(s.required).toBeUndefined()
  })

  it("starts from an empty object", () => {
    expect(addProperty({ type: "object" }, "a", "boolean")).toEqual({ type: "object", properties: { a: { type: "boolean" } } })
    expect(addProperty({ type: "object" }, "l", "array").properties.l).toEqual({ type: "array", items: {} })
  })

  it("describes a field in a few words", () => {
    expect(summarize({ type: "string" }, defs)).toBe("string")
    expect(summarize({ type: "array", items: { $ref: "#/definitions/Customer" } }, defs)).toBe("list of Customer")
    expect(summarize({ $ref: "#/definitions/Customer" }, defs)).toBe("Customer")
    expect(summarize({ enum: ["a", "b"] }, defs)).toBe("one of a, b")
    expect(summarize({ anyOf: [{ type: "null" }, { type: "string" }] }, defs)).toBe("string or null")
    expect(summarize({ type: "object", additionalProperties: {} }, defs)).toBe("key/value map")
    expect(summarize({}, defs)).toBe("any")
    expect(summarize({ type: ["number", "string"] }, defs)).toBe("number or string")
  })

  it("compares schemas by meaning", () => {
    expect(sameSchema({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true)
    expect(sameSchema({ a: 1 }, { a: 2 })).toBe(false)
  })
})
