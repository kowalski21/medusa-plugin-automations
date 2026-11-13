import { MedusaError } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type WaitParameters = {
  /** Seconds to wait. */
  seconds?: number
  /** Or an ISO date-time to wait until. */
  until?: string
}

const MAX_WAIT_SECONDS = 60 * 60 * 24 * 90

/**
 * Pauses a durable automation. The run is parked (status `waiting`) and
 * costs nothing while it waits; the maintenance job resumes it later, even
 * if the server restarted in between.
 */
export const waitNode: NodeDefinition<WaitParameters> = {
  type: "wait",
  label: "Wait",
  description:
    "Pauses the automation for a number of seconds or until a date. Durable mode only.",
  durableOnly: true,
  parameters: {
    type: "object",
    properties: {
      seconds: { type: "number", description: "How long to wait, in seconds." },
      until: { type: "string", description: "Or an ISO date-time to wait until." },
    },
  },
  check: (parameters) => {
    const isSet = (value: unknown) => value !== undefined && value !== null && value !== ""
    const isExpression = (value: unknown) => typeof value === "string" && value.startsWith("=")
    const problems: string[] = []

    if (!isSet(parameters.seconds) && !isSet(parameters.until)) {
      return ["set seconds or until: the node does not know how long to wait"]
    }
    if (isSet(parameters.seconds) && !isExpression(parameters.seconds)) {
      const seconds = parameters.seconds as number
      if (typeof seconds === "number" && (seconds < 0 || seconds * 1000 > MAX_WAIT_SECONDS * 1000)) {
        problems.push("parameters.seconds: must be between 0 and 7776000 (90 days)")
      }
    }
    if (isSet(parameters.until) && !isExpression(parameters.until)) {
      if (Number.isNaN(new Date(parameters.until as string).getTime())) {
        problems.push("parameters.until: is not a valid date and time, such as 2026-12-01T09:00:00Z")
      }
    }
    return problems
  },
  execute: () => {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "The wait node needs execution_mode durable"
    )
  },
  suspend: ({ parameters }) => {
    let resumeAt: Date

    if (parameters.until) {
      resumeAt = new Date(parameters.until)
    } else if (typeof parameters.seconds === "number") {
      resumeAt = new Date(Date.now() + parameters.seconds * 1000)
    } else {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "wait: set seconds or until"
      )
    }

    const delayMs = resumeAt.getTime() - Date.now()
    if (Number.isNaN(delayMs)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "wait: invalid date")
    }
    if (delayMs > MAX_WAIT_SECONDS * 1000) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "wait: the maximum wait is 90 days"
      )
    }

    return { resume_at: resumeAt }
  },
}
