import { isDeepStrictEqual } from "node:util"
import { NodeDefinition } from "../registry"

type SwitchParameters = {
  /** The value to look at, usually an expression such as `={{ $json.country }}`. */
  value?: unknown
  /** Each case is an output of the node; the first one whose `equals` matches is followed. */
  cases?: { name?: string; equals?: unknown }[]
}

const isExpression = (value: unknown) => typeof value === "string" && value.startsWith("=")

export const DEFAULT_OUTPUT = "default"

export const switchNode: NodeDefinition<SwitchParameters> = {
  type: "switch",
  label: "Switch",
  description:
    "Follows the output of the first case whose value equals the one given, or `default` when none does.",
  outputs: [DEFAULT_OUTPUT],
  outputsFrom: { parameter: "cases", field: "name", always: [DEFAULT_OUTPUT] },
  parameters: {
    type: "object",
    required: ["value", "cases"],
    properties: {
      value: { description: "The value to compare, usually an expression such as ={{ $json.country }}" },
      cases: {
        type: "array",
        description: "Each case becomes an output. The first case that equals the value wins.",
        items: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", description: "The name of the output. It cannot be \"default\"." },
            equals: { description: "The value that selects this case. Numbers and text are not interchangeable." },
          },
        },
      },
    },
  },
  check: ({ cases }) => {
    if (isExpression(cases)) return []
    if (!Array.isArray(cases) || cases.length === 0) {
      return ["add at least one case"]
    }
    const problems: string[] = []
    const seen = new Set<string>()
    cases.forEach((entry, index) => {
      const name = typeof entry?.name === "string" ? entry.name.trim() : ""
      if (!name) {
        problems.push(`parameters.cases[${index}].name: is required`)
      } else if (name === DEFAULT_OUTPUT) {
        problems.push(`parameters.cases[${index}].name: "default" is reserved for when no case matches`)
      } else if (seen.has(name)) {
        problems.push(`parameters.cases[${index}].name: "${name}" is used twice`)
      }
      seen.add(name)
    })
    return problems
  },
  execute: ({ parameters, input }) => {
    const match = (parameters.cases ?? []).find(
      (entry) => entry?.name && isDeepStrictEqual(entry.equals, parameters.value)
    )
    return { output: input, branch: match?.name ?? DEFAULT_OUTPUT }
  },
}
