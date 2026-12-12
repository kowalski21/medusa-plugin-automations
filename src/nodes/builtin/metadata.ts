import {
  updateCustomersWorkflow,
  updateInventoryItemsWorkflow,
  updateOrderWorkflow,
  updateProductsWorkflow,
} from "@medusajs/core-flows"
import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { NodeDefinition } from "../registry"

type MetadataParameters = {
  operation?: "get" | "set"
  entity?: "customer" | "order" | "product" | "inventory_item"
  id?: string
  /** For `set`: keys to write. A key set to null is removed. */
  values?: Record<string, unknown>
}

type Meta = Record<string, unknown>

const ENTITIES = ["customer", "order", "product", "inventory_item"] as const

const isObject = (value: unknown): value is Meta =>
  typeof value === "object" && value !== null && !Array.isArray(value)

async function readMetadata(container: MedusaContainer, entity: string, id: string): Promise<Meta> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({ entity, fields: ["id", "metadata"], filters: { id } } as any)
  if (!data.length) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `metadata: ${entity} "${id}" was not found`)
  }
  return isObject(data[0].metadata) ? data[0].metadata : {}
}

/**
 * Makes the stored metadata equal `desired`, through the entity's own update
 * workflow so its events fire. Medusa merges what it is given into what is
 * stored and removes a key whose value is "", so keys that are stored but not
 * wanted are sent as "".
 */
async function writeMetadata(
  container: MedusaContainer,
  entity: string,
  id: string,
  desired: Meta,
  stored: Meta
) {
  const metadata: Meta = { ...desired }
  for (const key of Object.keys(stored)) {
    if (!(key in desired)) metadata[key] = ""
  }

  if (entity === "customer") {
    await updateCustomersWorkflow(container).run({ input: { selector: { id }, update: { metadata } } })
  } else if (entity === "product") {
    await updateProductsWorkflow(container).run({ input: { selector: { id }, update: { metadata } } })
  } else if (entity === "inventory_item") {
    await updateInventoryItemsWorkflow(container).run({ input: { updates: [{ id, metadata }] } })
  } else {
    await updateOrderWorkflow(container).run({ input: { id, user_id: "automation", metadata } as any })
  }
}

export const metadataNode: NodeDefinition<MetadataParameters> = {
  type: "metadata",
  label: "Get / set metadata",
  description:
    "Reads or changes the metadata of a customer, order, product or inventory item. Set merges the keys you give into what is there; a key set to null (or empty text) is removed.",
  parameters: {
    type: "object",
    required: ["operation", "entity", "id"],
    properties: {
      operation: { enum: ["get", "set"], description: "Read the metadata, or merge keys into it." },
      entity: { enum: [...ENTITIES] },
      id: { type: "string", description: "The record's id, usually an expression such as ={{ $json.id }}." },
      values: {
        type: "object",
        additionalProperties: {},
        description: "Set only: the keys to write. Use null to remove a key.",
      },
    },
  },
  check: ({ operation, values }) =>
    operation === "set" && (values === undefined || values === null || (isObject(values) && !Object.keys(values).length))
      ? ["parameters.values: set needs at least one key"]
      : [],
  execute: async ({ parameters, container }) => {
    const { operation, entity, id } = parameters
    if (!ENTITIES.includes(entity as any) || typeof id !== "string" || !id) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "metadata: entity and id are required")
    }
    const current = await readMetadata(container, entity!, id)

    if (operation === "get") {
      return { output: { id, entity, metadata: current } }
    }
    if (operation !== "set" || !isObject(parameters.values) || !Object.keys(parameters.values).length) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "metadata: set needs operation set and at least one key in values")
    }

    const merged: Meta = { ...current }
    for (const [key, value] of Object.entries(parameters.values)) {
      // Medusa drops a key whose value is empty text, so null and "" both remove it
      if (value === null || value === "") delete merged[key]
      else merged[key] = value
    }
    await writeMetadata(container, entity!, id, merged, current)

    return {
      output: { id, entity, metadata: merged },
      logs: [`${entity} ${id}: set ${Object.keys(parameters.values).join(", ")}`],
      // durable mode puts the previous metadata back if a later node fails
      compensation: { entity, id, previous: current },
    }
  },
  compensate: async ({ compensation, container }) => {
    const { entity, id, previous } = (compensation ?? {}) as { entity?: string; id?: string; previous?: Meta }
    if (entity && id && previous) {
      const stored = await readMetadata(container, entity, id)
      await writeMetadata(container, entity, id, previous, stored)
    }
  },
}
