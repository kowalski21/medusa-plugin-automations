import { readFileSync } from "node:fs"
import { join } from "node:path"
import "../../nodes/index"
import { validateGraph } from "../validate-graph"

describe("example automations", () => {
  it.each(["inventory-sync-guarded.json"])("%s has a valid graph", (file) => {
    const { graph } = JSON.parse(readFileSync(join(__dirname, "../../../examples", file), "utf8"))
    expect(validateGraph(graph)).toEqual([])
  })
})
