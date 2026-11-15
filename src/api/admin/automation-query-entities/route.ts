import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaModule } from "@medusajs/framework/modules-sdk"

/** Query Graph entry points exposed by the modules loaded in this Medusa app. */
function fieldsForType(schema: string, typeName: string): { value: string; type: string }[] {
  const escaped = typeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const blocks = schema.matchAll(new RegExp(`(?:extend\\s+)?type\\s+${escaped}\\b[^\\{]*\\{([^}]*)\\}`, "g"))
  const fields = new Map<string, { value: string; type: string }>()

  for (const block of blocks) {
    for (const line of block[1].split("\n")) {
      const match = line.trim().match(/^([_A-Za-z][_0-9A-Za-z]*)\s*(?:\([^)]*\))?\s*:\s*(.+?)\s*$/)
      if (!match) continue
      const [, value, rawType] = match
      fields.set(value, { value, type: rawType.replace(/\s+@[A-Za-z_].*$/, "").trim() })
    }
  }

  return [...fields.values()]
}

export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const entities = new Map<string, { value: string; label: string; module: string }>()
  const entity = typeof req.query.entity === "string" ? req.query.entity : ""
  let entityType: string | undefined

  for (const config of MedusaModule.getAllJoinerConfigs()) {
    const aliases = Array.isArray(config.alias) ? config.alias : config.alias ? [config.alias] : []
    for (const alias of aliases) {
      const values = Array.isArray(alias.name) ? alias.name : [alias.name]
      // Medusa places the canonical, singular Query Graph name first.
      const value = values[0]
      if (!value || entities.has(value)) continue

      entities.set(value, {
        value,
        label: alias.entity ?? value,
        module: config.serviceName ?? "Medusa",
      })
    }

    if (entity && aliases.some((alias) => {
      const names = Array.isArray(alias.name) ? alias.name : [alias.name]
      if (!names.includes(entity)) return false
      entityType = alias.entity ?? entity
      return true
    })) {
      // Keep scanning: other modules may extend this entity's GraphQL type.
    }
  }

  const fields = entityType
    ? MedusaModule.getAllJoinerConfigs().flatMap((config) => fieldsForType(config.schema ?? "", entityType!))
    : []
  const uniqueFields = [...new Map(fields.map((field) => [field.value, field])).values()]

  res.json({
    entities: [...entities.values()].sort((a, b) => a.value.localeCompare(b.value)),
    ...(entity ? { fields: uniqueFields } : {}),
  })
}
