import { registerNode } from "../../nodes"
import { isForbiddenAddress, isOwnAddress } from "../../nodes/builtin/http-request"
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
  it.each(["169.254.169.254", "169.254.1.1", "::ffff:169.254.169.254", "fe80::1", "not-an-ip"])("never allows %s", (address) => {
    expect(isForbiddenAddress(address)).toBe(true)
  })

  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "::1", "::ffff:127.0.0.1", "fd00::1", "8.8.8.8", "2606:4700:4700::1111"])(
    "lets %s through the forbidden list",
    (address) => {
      expect(isForbiddenAddress(address)).toBe(false)
    }
  )

  it.each(["127.0.0.1", "127.1.2.3", "0.0.0.0", "::1", "::", "::ffff:127.0.0.1"])("treats %s as this machine", (address) => {
    expect(isOwnAddress(address)).toBe(true)
  })

  it.each(["8.8.8.8", "10.254.254.254", "2606:4700:4700::1111"])("does not treat %s as this machine", (address) => {
    expect(isOwnAddress(address)).toBe(false)
  })
})

describe("http_request and the server itself", () => {
  const { httpRequestNode } = require("../../nodes/builtin/http-request")
  const call = (url: string, env: Record<string, string> = {}) => {
    const saved = { ...process.env }
    Object.assign(process.env, env)
    return httpRequestNode
      .execute({ parameters: { url, timeout_ms: 500 }, input: null, container: { resolve: () => ({}) } })
      .then(() => "ok", (e: Error) => e.message)
      .finally(() => { process.env = saved })
  }

  it("refuses this server's own port on this machine, however it is addressed", async () => {
    expect(await call("http://localhost:9000/admin")).toMatch(/is this server/)
    expect(await call("http://127.0.0.1:9000/")).toMatch(/is this server/)
    expect(await call("http://[::1]:7001/", { PORT: "7001" })).toMatch(/is this server/)
  })

  it("refuses its public addresses, and metadata", async () => {
    expect(await call("http://shop.example.test:8080/x", { MEDUSA_BACKEND_URL: "http://shop.example.test:8080" })).toMatch(/is this server/)
    expect(await call("http://169.254.169.254/latest/meta-data/")).toMatch(/not allowed/)
  })

  it("lets it reach other services on this machine", async () => {
    // nothing listens there, so the request is attempted and fails to connect rather than being refused
    const message = await call("http://127.0.0.1:1/")
    expect(message).not.toMatch(/is this server|not allowed/)
  })
})
