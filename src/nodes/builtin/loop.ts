import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"
import { listFrom } from "./list-helpers"

type LoopParameters = { items?: unknown; batch_size?: number }
const MAX_BATCH = 1000

type LoopState = { active?: boolean; items?: unknown[]; index?: number; size?: number; results?: unknown[] }

/**
 * Repeats the nodes after its `loop` output once for each item, then continues from `done`
 * with what each pass produced. The last node of the repeated section connects back to this one.
 */
export const loopNode: NodeDefinition<LoopParameters> = {
  type: "loop",
  label: "Loop over items",
  description:
    "Runs the nodes after its loop output once for each item of a list. Connect the last of them back to this node; when the list is done it continues from the done output with the list of results.",
  outputs: ["loop", "done"],
  simpleOnly: true,
  stateful: true,
  deferred: ["items"],
  parameters: {
    type: "object",
    properties: {
      items: { description: "The list to go through, such as ={{ $json.items }}. Empty uses the list that reached this node." },
      batch_size: { type: "number", description: `How many items each pass gets (default 1, which passes the item itself; more passes a list), up to ${MAX_BATCH}.` },
    },
  },
  check: ({ batch_size }) =>
    typeof batch_size === "number" && (!Number.isInteger(batch_size) || batch_size < 1 || batch_size > MAX_BATCH)
      ? [`parameters.batch_size: use a whole number from 1 to ${MAX_BATCH}`]
      : [],
  execute: ({ parameters, input, evaluate, state }) => {
    const memory = (state ?? {}) as LoopState

    if (!memory.active) {
      // first time here: take the list
      const size = Number(parameters.batch_size ?? 1)
      if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, `loop: batch_size must be a whole number from 1 to ${MAX_BATCH}`)
      }
      const wanted = evaluate ? evaluate(parameters.items) : parameters.items
      const items = listFrom("loop", wanted, input)
      Object.assign(memory, { active: true, items, index: 0, size, results: [] })
    } else {
      // back from the repeated section with what it made
      memory.results!.push(input)
      memory.index = memory.index! + memory.size!
    }

    const { items, index, size, results } = memory as Required<LoopState>
    if (index >= items.length) {
      for (const key of Object.keys(memory)) delete (memory as Record<string, unknown>)[key]
      return { output: results, branch: "done", logs: [`done: ${results.length} ${size === 1 ? "items" : "batches"}`] }
    }

    const batch = size === 1 ? items[index] : items.slice(index, index + size)
    const last = Math.min(index + size, items.length)
    return {
      output: batch,
      branch: "loop",
      logs: [size === 1 ? `item ${index + 1} of ${items.length}` : `items ${index + 1}-${last} of ${items.length}`],
    }
  },
}
