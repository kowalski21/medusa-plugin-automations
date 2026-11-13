import { MedusaError, Modules } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type EmitEventParameters = {
  name?: string
  data?: unknown
}

const EVENT_NAME = /^[A-Za-z0-9_.:-]{1,128}$/

export const emitEventNode: NodeDefinition<EmitEventParameters> = {
  type: "emit_event",
  label: "Emit event",
  description:
    "Raises a Medusa event that subscribers and other automations can react to. Passes its input on unchanged.",
  parameters: {
    type: "object",
    required: ["name"],
    properties: {
      name: { type: "string", description: "The event name, such as customer.vip-tagged." },
      data: { description: "The event payload. Defaults to the data this node received." },
    },
  },
  check: ({ name }) =>
    typeof name === "string" && !name.startsWith("=") && !EVENT_NAME.test(name)
      ? ["parameters.name: use letters, digits and . _ : - only"]
      : [],
  execute: async ({ parameters, input, trigger, container }) => {
    const name = parameters.name
    if (typeof name !== "string" || !EVENT_NAME.test(name)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "emit_event: name is required and may use letters, digits and . _ : - only"
      )
    }
    // the plain way to loop forever is an automation that raises its own trigger
    if (trigger.type === "event" && trigger.name === name) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `emit_event: this automation starts on "${name}", so emitting it would start itself again`
      )
    }

    const data = parameters.data === undefined ? input : parameters.data
    await container.resolve(Modules.EVENT_BUS).emit({ name, data })

    return { output: input, logs: [`emitted ${name}`] }
  },
}
