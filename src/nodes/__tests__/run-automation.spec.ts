import { resultOf } from "../builtin/run-automation"

const run = (id: string, status: "success" | "failed", output?: unknown) => ({
  node_id: id,
  node_name: id,
  node_type: "set",
  status,
  input: {},
  output,
  started_at: "",
  finished_at: "",
})

describe("resultOf", () => {
  it("is the output of the last node that succeeded", () => {
    expect(resultOf([run("a", "success", { x: 1 }), run("b", "success", { x: 2 })])).toEqual({ x: 2 })
  })
  it("skips nodes that failed", () => {
    expect(resultOf([run("a", "success", 1), run("b", "failed")])).toBe(1)
  })
  it("is null when nothing ran", () => {
    expect(resultOf([])).toBeNull()
    expect(resultOf(undefined)).toBeNull()
  })
})
