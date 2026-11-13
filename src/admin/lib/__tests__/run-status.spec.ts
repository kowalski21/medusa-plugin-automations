import type { NodeRun } from "../../../types"
import { duration, latestByNode, nodeState, runCounts, wasTaken } from "../run-status"

const run = (node_id: string, status: NodeRun["status"], extra: Partial<NodeRun> = {}): NodeRun => ({
  node_id,
  node_name: node_id,
  node_type: "set",
  status,
  input: {},
  started_at: "2026-01-01T00:00:00.000Z",
  finished_at: "2026-01-01T00:00:00.250Z",
  ...extra,
})

describe("run status", () => {
  const items = [run("t", "success"), run("if", "success", { branch: "true" }), run("big", "success")]
  const latest = latestByNode(items)

  it("is idle without a run and skipped for a node that did not run", () => {
    expect(nodeState("t", undefined)).toBe("idle")
    expect(nodeState("small", latest)).toBe("skipped")
    expect(nodeState("big", latest)).toBe("success")
  })

  it("keeps the latest entry of a node that ran more than once", () => {
    const again = [run("a", "failed"), run("a", "success")]
    expect(nodeState("a", latestByNode(again))).toBe("success")
    expect(runCounts(again).get("a")).toBe(2)
  })

  it("follows a connection only on the branch that was taken", () => {
    expect(wasTaken({ source: "if", target: "big", output: "true" }, latest)).toBe(true)
    expect(wasTaken({ source: "if", target: "small", output: "false" }, latest)).toBe(false)
    expect(wasTaken({ source: "t", target: "if" }, latest)).toBe(true)
    expect(wasTaken({ source: "t", target: "if" }, undefined)).toBe(false)
  })

  it("does not follow a connection out of a failed node", () => {
    const failed = latestByNode([run("a", "failed"), run("b", "success")])
    expect(wasTaken({ source: "a", target: "b" }, failed)).toBe(false)
  })

  it("formats durations", () => {
    expect(duration(run("a", "success"))).toBe("250 ms")
    expect(duration(run("a", "success", { finished_at: "2026-01-01T00:00:02.400Z" }))).toBe("2.4 s")
    expect(duration(run("a", "success", { finished_at: "nope" }))).toBeNull()
  })
})
