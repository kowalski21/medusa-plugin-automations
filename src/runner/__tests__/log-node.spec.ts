import "../../nodes"
import { AutomationGraph } from "../../types"
import { executeGraph, validateGraph } from ".."

const graph = (log: Record<string, unknown>): AutomationGraph => ({
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "l", name: "Log it", type: "log", parameters: log },
    { id: "s", name: "After", type: "set", parameters: { values: { seen: "={{ $json.id }}" } } },
  ],
  connections: [{ source: "t", target: "l" }, { source: "l", target: "s" }],
})

const run = (g: AutomationGraph, lines: string[], container: any = { resolve: () => ({ info: (m: string) => lines.push(m) }) }) =>
  executeGraph({
    graph: g,
    trigger: { type: "manual", data: { id: "order_1", total: 5 } },
    automation: { id: "a", name: "Orders" },
    runId: "r",
    container,
  })

describe("log node", () => {
  it("logs the incoming object and passes it on unchanged", async () => {
    const lines: string[] = []
    const result = await run(graph({}), lines)
    expect(result.status).toBe("success")
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('[automation "Orders"]')
    expect(JSON.parse(lines[0].slice(lines[0].indexOf("{")))).toEqual({ id: "order_1", total: 5 })
    expect(result.node_runs[1].output).toEqual({ id: "order_1", total: 5 })
    // the same text is on the run, for the run log
    expect(result.node_runs[1].logs).toHaveLength(1)
    expect(JSON.parse(result.node_runs[1].logs![0])).toEqual({ id: "order_1", total: 5 })
    expect(result.node_runs[0].logs).toBeUndefined()
    expect(result.node_runs[2].logs).toBeUndefined()
    expect(result.node_runs[2].output).toEqual({ seen: "order_1" })
  })

  it("prints a label and the data you choose", async () => {
    const lines: string[] = []
    await run(graph({ label: "total", data: "={{ $json.total }}" }), lines)
    expect(lines[0]).toBe('[automation "Orders"] total: 5')
    const again = await run(graph({ label: "total", data: "={{ $json.total }}" }), [])
    expect(again.node_runs[1].logs).toEqual(["total: 5"])
  })

  it("falls back to the console without a logger", async () => {
    const spy = jest.spyOn(console, "log").mockImplementation(() => undefined)
    const result = await run(graph({ label: "x" }), [], { resolve: () => { throw new Error("none") } })
    expect(result.status).toBe("success")
    expect(spy).toHaveBeenCalledWith(expect.stringContaining("x: {"))
    spy.mockRestore()
  })

  it("cuts very long output", async () => {
    const lines: string[] = []
    await run(graph({ data: "x".repeat(20_000) }), lines)
    expect(lines[0].length).toBeLessThan(10_200)
    expect(lines[0]).toContain("more characters")
  })

  it("rejects settings it does not know when saving", () => {
    expect(validateGraph(graph({ lable: "typo" }))[0]).toContain("parameters.lable: is not a known field")
  })
})
