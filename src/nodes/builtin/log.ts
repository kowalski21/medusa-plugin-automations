import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type LogParameters = {
  /** A short note printed before the data. */
  label?: string
  /** What to print. Defaults to the data that reached the node. */
  data?: unknown
}

const MAX_CHARS = 10_000

function render(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "undefined"
  return text.length > MAX_CHARS
    ? `${text.slice(0, MAX_CHARS)}… (${text.length - MAX_CHARS} more characters)`
    : text
}

/**
 * Prints the data that reaches it to the server log and passes it on
 * unchanged, so it can be dropped anywhere in a flow to see what is going by.
 */
export const logNode: NodeDefinition<LogParameters> = {
  type: "log",
  label: "Log",
  description:
    "Prints the incoming data (or the data you choose) to the server console and the run log, and passes it on unchanged.",
  parameters: {
    type: "object",
    properties: {
      label: { type: "string", description: "A note printed before the data." },
      data: { description: "What to print. Leave empty to print the data that reached this node." },
    },
  },
  execute: ({ parameters, input, container, automation }) => {
    const payload = parameters.data !== undefined && parameters.data !== "" ? parameters.data : input
    const text = `${parameters.label ? `${parameters.label}: ` : ""}${render(payload)}`
    const line = `[automation "${automation.name}"] ${text}`

    try {
      container.resolve(ContainerRegistrationKeys.LOGGER).info(line)
    } catch {
      // no logger in this container: the console is what was asked for anyway
      console.log(line)
    }

    // the same text is kept on the run, so the run log can show it
    return { output: input, logs: [text] }
  },
}
