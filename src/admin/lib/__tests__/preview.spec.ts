import { previewExpression } from "../preview"
import type { Scope } from "../expression-scope"

const scope = (source: "run" | "schema"): Scope => ({
  json: { value: { total: 3900, name: "Ada" }, source },
  trigger: { value: { type: "manual", data: {} }, source: "run" },
  vars: { threshold: 2000 },
  nodes: new Map([["Make", { value: { label: "x" }, source: "run" as const }]]),
})

describe("previewExpression", () => {
  it("evaluates against real run data", () => {
    expect(previewExpression("={{ $json.total > $vars.threshold }}", scope("run"))).toEqual({ kind: "value", text: "true" })
    expect(previewExpression("=Hi {{ $json.name.toUpperCase() }}", scope("run"))).toEqual({ kind: "value", text: "Hi ADA" })
    expect(previewExpression("={{ $('Make').json.label }}", scope("run"))).toEqual({ kind: "value", text: "x" })
  })

  it("reports syntax errors always, and run-time errors with real data", () => {
    expect(previewExpression("={{ $json. }}", scope("schema"))).toMatchObject({ kind: "error" })
    expect(previewExpression("={{ $json.name.nope() }}", scope("run"))).toMatchObject({ kind: "error" })
    expect(previewExpression("={{ $('Nope').json }}", scope("run"))).toMatchObject({ kind: "error" })
  })

  it("shows no value for guessed data, and nothing for plain text", () => {
    expect(previewExpression("={{ $json.total }}", scope("schema"))).toBeNull()
    expect(previewExpression("plain", scope("run"))).toBeNull()
    expect(previewExpression("=", scope("run"))).toBeNull()
  })
})
