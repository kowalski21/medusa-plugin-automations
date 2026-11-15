/**
 * Outputs that depend on a node's settings: one per entry of an array
 * parameter (a switch has one per case), plus fixed ones. Kept free of server
 * imports so the admin can use it to draw a node's connection points.
 */
export type OutputsFrom = {
  /** The array parameter, such as `cases`. */
  parameter: string
  /** The field of each entry that names its output, such as `name`. */
  field: string
  /** Outputs every node of the type has, such as `default`. */
  always?: string[]
}

export type OutputSource = {
  outputs?: string[]
  outputsFrom?: OutputsFrom | null
}

/** The output names of one node, given its settings. */
export function outputsOf(
  source: OutputSource,
  parameters?: Record<string, unknown> | null,
  onError?: string | null
): string[] {
  const names = baseOutputs(source, parameters)
  // a node set to follow its errors gets one more output, unless it never continues anywhere
  return onError === "branch" && !names.includes(ERROR_OUTPUT) ? [...names, ERROR_OUTPUT] : names
}

/** The output a failing node follows when its `on_error` is `branch`. */
export const ERROR_OUTPUT = "error"

function baseOutputs(source: OutputSource, parameters?: Record<string, unknown> | null): string[] {
  const from = source.outputsFrom
  if (!from) {
    return source.outputs ?? ["main"]
  }

  const entries = parameters?.[from.parameter]
  const names: string[] = []
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const name = (entry as Record<string, unknown> | null)?.[from.field]
      if (typeof name === "string" && name.trim() && !names.includes(name)) {
        names.push(name)
      }
    }
  }
  for (const name of from.always ?? []) {
    if (!names.includes(name)) names.push(name)
  }
  return names
}
