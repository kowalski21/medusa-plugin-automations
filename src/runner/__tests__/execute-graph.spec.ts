import { registerNode } from "../../nodes"
import { isInternalAddress } from "../../nodes/builtin/http-request"
import { AutomationGraph } from "../../types"
import { executeGraph, validateGraph } from ".."

const container = {} as any
const automation = { id: "auto_1", name: "Test", variables: { threshold: 2000 } }

const run = (graph: AutomationGraph, data: unknown = {}, extra = {}) =>
  executeGraph({
    graph,
    trigger: { type: "manual", data },
    automation,
    runId: "autorun_1",
    container,
    ...extra,
  })

const graph: AutomationGraph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    {
      id: "check",
      name: "Is large",
      type: "if",
      parameters: { condition: "={{ $json.total > $vars.threshold }}" },
    },
    {
      id: "big",
      name: "Large order",
      type: "set",
      parameters: {
        values: {
          label: "=Large order {{ $('Trigger').json.id }}",
          total: "={{ $json.total }}",
          run: "={{ $execution.id }}",
        },
      },
    },
    {
      id: "small",
      name: "Small order",
      type: "set",
      parameters: { values: { label: "small" } },
    },
  ],
  connections: [
    { source: "t", target: "check" },
    { source: "check", target: "big", output: "true" },
    { source: "check", target: "small", output: "false" },
  ],
}

describe("executeGraph", () => {
  it("follows the branch chosen by a node", async () => {
    const result = await run(graph, { id: "order_1", total: 3900 })

    expect(result.status).toBe("success")
    expect(result.node_runs.map((nodeRun) => nodeRun.node_name)).toEqual([
      "Trigger",
      "Is large",
      "Large order",
    ])
    expect(result.node_runs[2].output).toEqual({
      label: "Large order order_1",
      total: 3900,
      run: "autorun_1",
    })

    const small = await run(graph, { id: "order_2", total: 100 })
    expect(small.node_runs.at(-1)?.node_name).toBe("Small order")
  })

  it("fails the run when a node fails and records the error", async () => {
    const result = await run({
      nodes: [
        { id: "t", name: "Trigger", type: "trigger" },
        {
          id: "bad",
          name: "Bad",
          type: "set",
          parameters: { values: { x: "={{ $json.constructor }}" } },
        },
        { id: "after", name: "After", type: "set" },
      ],
      connections: [
        { source: "t", target: "bad" },
        { source: "bad", target: "after" },
      ],
    })

    expect(result.status).toBe("failed")
    expect(result.error).toContain('Node "Bad" failed')
    expect(result.node_runs).toHaveLength(2)
    expect(result.node_runs[1].status).toBe("failed")
  })

  it("stops graphs that loop", async () => {
    const result = await run(
      {
        nodes: [
          { id: "t", name: "Trigger", type: "trigger" },
          { id: "a", name: "A", type: "set" },
          { id: "b", name: "B", type: "set" },
        ],
        connections: [
          { source: "t", target: "a" },
          { source: "a", target: "b" },
          { source: "b", target: "a" },
        ],
      },
      {},
      { maxNodeExecutions: 10 }
    )

    expect(result.status).toBe("failed")
    expect(result.node_runs).toHaveLength(10)
  })

  it("runs custom nodes", async () => {
    registerNode<{ value: number }>({
      type: "double",
      label: "Double",
      execute: async ({ parameters }) => ({ output: parameters.value * 2 }),
    })

    const result = await run(
      {
        nodes: [
          { id: "t", name: "Trigger", type: "trigger" },
          {
            id: "d",
            name: "Double",
            type: "double",
            parameters: { value: "={{ $json.n }}" },
          },
        ],
        connections: [{ source: "t", target: "d" }],
      },
      { n: 21 }
    )

    expect(result.node_runs[1].output).toBe(42)
  })
})

describe("validateGraph", () => {
  it("accepts a valid graph", () => {
    expect(validateGraph(graph)).toEqual([])
  })

  it("reports structural problems", () => {
    const errors = validateGraph({
      nodes: [
        { id: "a", name: "A", type: "set" },
        { id: "a", name: "A", type: "nope" },
      ],
      connections: [{ source: "a", target: "missing" }],
    })

    expect(errors).toEqual(
      expect.arrayContaining([
        'Duplicate node id "a"',
        'Duplicate node name "A"',
        'Node "A" has unknown type "nope"',
        "An automation needs exactly one trigger node, found 0",
        'Connection to unknown node "missing"',
      ])
    )
  })
})

describe("http_request address guard", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "fd00::1",
    "fe80::1",
    "not-an-ip",
  ])("blocks %s", (address) => {
    expect(isInternalAddress(address)).toBe(true)
  })

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("allows %s", (address) => {
    expect(isInternalAddress(address)).toBe(false)
  })
})
