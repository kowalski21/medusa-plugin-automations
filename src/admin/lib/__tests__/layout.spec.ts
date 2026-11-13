import { edgeKey, layoutGraph, NODE_WIDTH } from "../layout"

const node = (id: string, type = "set") => ({ id, name: id, type })
const link = (source: string, target: string, output?: string) => ({ source, target, output })

describe("layoutGraph", () => {
  it("puts a chain in consecutive layers from left to right", () => {
    const { positions } = layoutGraph({
      nodes: [node("t", "trigger"), node("a"), node("b")],
      connections: [link("t", "a"), link("a", "b")],
    })
    expect(positions.t.x).toBeLessThan(positions.a.x)
    expect(positions.a.x).toBeLessThan(positions.b.x)
    expect(positions.b.x - positions.a.x).toBeGreaterThan(NODE_WIDTH)
  })

  it("stacks the branches of an if node and centres them on the parent", () => {
    const { positions } = layoutGraph({
      nodes: [node("t", "trigger"), node("if", "if"), node("yes"), node("no")],
      connections: [link("t", "if"), link("if", "yes", "true"), link("if", "no", "false")],
    })
    expect(positions.yes.x).toBe(positions.no.x)
    expect(positions.yes.y).not.toBe(positions.no.y)
    // the single nodes sit between the two branches
    expect(positions.if.y).toBeGreaterThan(positions.yes.y - 1)
    expect(positions.if.y).toBeLessThan(positions.no.y + 1)
  })

  it("puts a node after all of its parents when branches rejoin", () => {
    const { positions } = layoutGraph({
      nodes: [node("t", "trigger"), node("if", "if"), node("a"), node("b"), node("c"), node("join")],
      connections: [
        link("t", "if"), link("if", "a", "true"), link("if", "b", "false"),
        link("b", "c"), link("a", "join"), link("c", "join"),
      ],
    })
    expect(positions.join.x).toBeGreaterThan(positions.c.x)
    expect(positions.join.x).toBeGreaterThan(positions.a.x)
  })

  it("marks a connection that loops back and does not let it move nodes", () => {
    const loop = link("b", "a")
    const { positions, backEdges } = layoutGraph({
      nodes: [node("t", "trigger"), node("a"), node("b")],
      connections: [link("t", "a"), link("a", "b"), loop],
    })
    expect(backEdges).toEqual(new Set([edgeKey(loop)]))
    expect(positions.a.x).toBeLessThan(positions.b.x)
  })

  it("puts nodes the trigger cannot reach in their own column", () => {
    const { positions, unreachable } = layoutGraph({
      nodes: [node("t", "trigger"), node("a"), node("orphan")],
      connections: [link("t", "a")],
    })
    expect(unreachable).toEqual(new Set(["orphan"]))
    expect(positions.orphan.x).toBeGreaterThan(positions.a.x)
  })

  it("ignores connections to nodes that do not exist", () => {
    const { positions } = layoutGraph({
      nodes: [node("t", "trigger"), node("a")],
      connections: [link("t", "a"), link("a", "ghost")],
    })
    expect(Object.keys(positions).sort()).toEqual(["a", "t"])
  })

  it("lays out an empty graph", () => {
    expect(layoutGraph({ nodes: [], connections: [] }).positions).toEqual({})
  })
})
