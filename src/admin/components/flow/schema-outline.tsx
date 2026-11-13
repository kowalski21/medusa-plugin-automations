import { Text } from "@medusajs/ui"
import type { JsonSchema } from "../../lib/api"
import { inlineRoot, isEditableObject, propertiesOf, requiredOf, summarize } from "../../lib/schema-edit"
import type { Definitions } from "../../lib/schema-form"

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"

/** A read-only list of the fields a schema describes, with their types. */
export function SchemaOutline({ schema, definitions }: { schema: JsonSchema | null; definitions: Definitions }) {
  if (!schema) {
    return <Text size="xsmall" className="text-ui-fg-muted">Not known for this workflow.</Text>
  }
  const root = inlineRoot(schema, definitions)
  if (!root || !isEditableObject(root) || !Object.keys(propertiesOf(root)).length) {
    return (
      <Text size="xsmall" style={{ fontFamily: MONO }}>
        {summarize(schema, definitions)}
      </Text>
    )
  }
  const required = requiredOf(root)
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {Object.entries(propertiesOf(root)).map(([name, field]) => (
        <div key={name} style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 12 }}>
          <span style={{ fontFamily: MONO }}>{name}{required.includes(name) ? "*" : ""}</span>
          <span style={{ color: "var(--fg-subtle, #71717a)", fontSize: 11 }}>{summarize(field, definitions)}</span>
        </div>
      ))}
    </div>
  )
}
