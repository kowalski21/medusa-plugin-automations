import { MedusaError } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type StopParameters = {
  /** Fail the run instead of ending quietly. */
  fail?: boolean
  message?: string
}

export const stopNode: NodeDefinition<StopParameters> = {
  type: "stop",
  label: "Stop / Fail",
  description:
    "Ends this path of the automation. With Fail on, the run fails with the message instead (and in durable mode, earlier steps are undone).",
  outputs: [],
  parameters: {
    type: "object",
    properties: {
      fail: { type: "boolean", description: "Fail the run with the message. Off ends only this path, as a success." },
      message: { type: "string", description: "Shown in the run log, or as the failure reason." },
    },
  },
  check: ({ fail, message }) =>
    fail === true && (typeof message !== "string" || !message.trim())
      ? ["parameters.message: say why the run fails"]
      : [],
  execute: ({ parameters, input }) => {
    const message = typeof parameters.message === "string" ? parameters.message.trim() : ""
    if (parameters.fail) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message || "Stopped by the automation")
    }
    return { output: input, ...(message ? { logs: [message] } : {}) }
  },
}
