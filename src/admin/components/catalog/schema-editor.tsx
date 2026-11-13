import { XMark } from "@medusajs/icons"
import { Button, Input, Select, Switch, Text, Textarea } from "@medusajs/ui"
import { useState } from "react"
import type { JsonSchema } from "../../lib/api"
import {
  PROPERTY_KINDS,
  addProperty,
  inlineRoot,
  isEditableObject,
  propertiesOf,
  removeProperty,
  requiredOf,
  sameSchema,
  setDescription,
  setRequired,
  summarize,
  type PropertyKind,
} from "../../lib/schema-edit"
import type { Definitions } from "../../lib/schema-form"
import { SchemaForm } from "../flow/schema-form"

type Props = {
  title: string
  hint: string
  value: JsonSchema | null
  discovered: JsonSchema | null
  definitions: Definitions
  onChange: (value: JsonSchema | null) => void
}

type Tab = "fields" | "json" | "preview"

const TabButton = ({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) => (
  <button
    type="button"
    onClick={onClick}
    style={{
      cursor: "pointer",
      padding: "2px 10px",
      borderRadius: 4,
      border: "1px solid var(--border-base, #e4e4e7)",
      fontSize: 12,
      background: active ? "var(--bg-subtle-pressed, #e4e4e7)" : "var(--bg-base, #fff)",
      color: "var(--fg-base, #18181b)",
    }}
  >
    {children}
  </button>
)

function JsonTab({ value, onChange }: { value: JsonSchema | null; onChange: (value: JsonSchema | null) => void }) {
  const [text, setText] = useState(() => (value ? JSON.stringify(value, null, 2) : ""))
  const [error, setError] = useState<string | null>(null)
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <Textarea
        rows={16}
        spellCheck={false}
        value={text}
        style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
        onChange={(e) => {
          setText(e.target.value)
          if (e.target.value.trim() === "") {
            setError(null)
            onChange(null)
            return
          }
          try {
            const parsed = JSON.parse(e.target.value)
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              throw new Error("A schema must be a JSON object")
            }
            setError(null)
            onChange(parsed)
          } catch (err) {
            setError((err as Error).message)
          }
        }}
      />
      {error && <Text size="xsmall" className="text-ui-fg-error">{error}</Text>}
      <Text size="xsmall" className="text-ui-fg-muted">
        Understood: type, properties, required, items, anyOf, enum, const, $ref, additionalProperties, minItems,
        format, description, title, default, and x-… keys. Empty means no schema (anything is accepted).
      </Text>
    </div>
  )
}

/**
 * Edits a workflow's input or output schema: its fields one by one, as JSON,
 * and a preview of the form a node built from it will show.
 */
export function SchemaEditor({ title, hint, value, discovered, definitions, onChange }: Props) {
  const [tab, setTab] = useState<Tab>("fields")
  const [newName, setNewName] = useState("")
  const [newKind, setNewKind] = useState<PropertyKind>("string")
  // bumped when the value is replaced from outside, so the JSON box starts over
  const [revision, setRevision] = useState(0)
  const [preview, setPreview] = useState<Record<string, unknown>>({})

  const changed = !sameSchema(value, discovered)
  const root = value ? inlineRoot(value, definitions) : null
  const editable = isEditableObject(root)

  // editing a field turns a root that is a `$ref` into its own copy
  const edit = (fn: (schema: JsonSchema) => JsonSchema) => onChange(fn(editable ? root! : { type: "object" }))

  const properties = editable ? propertiesOf(root!) : {}
  const required = editable ? new Set(requiredOf(root!)) : new Set<string>()

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text size="base" weight="plus">{title}</Text>
        {changed && <Text size="xsmall" className="text-ui-fg-interactive">edited</Text>}
        <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
          <TabButton active={tab === "fields"} onClick={() => setTab("fields")}>Fields</TabButton>
          <TabButton active={tab === "json"} onClick={() => setTab("json")}>JSON</TabButton>
          <TabButton active={tab === "preview"} onClick={() => setTab("preview")}>Form preview</TabButton>
        </div>
      </div>
      <Text size="xsmall" className="text-ui-fg-subtle">{hint}</Text>

      {tab === "fields" && (
        <>
          {!value && (
            <Text size="small" className="text-ui-fg-subtle">
              No schema: nodes using this workflow get a JSON box and nothing is checked on save.
            </Text>
          )}
          {value && !editable && (
            <Text size="small" className="text-ui-fg-subtle">
              The top level is not a plain object, so its fields cannot be listed here. Use the JSON tab.
            </Text>
          )}

          {editable && (
            <div style={{ border: "1px solid var(--border-base, #e4e4e7)", borderRadius: 6 }}>
              {Object.keys(properties).length === 0 && (
                <Text size="small" className="text-ui-fg-subtle" style={{ padding: 12 }}>No fields.</Text>
              )}
              {Object.entries(properties).map(([name, schema], index) => (
                <div
                  key={name}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "170px 150px 70px 1fr 28px",
                    gap: 10,
                    alignItems: "center",
                    padding: "8px 12px",
                    borderTop: index ? "1px solid var(--border-base, #e4e4e7)" : undefined,
                  }}
                >
                  <span style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, wordBreak: "break-all" }}>{name}</span>
                  <Text size="xsmall" className="text-ui-fg-subtle">{summarize(schema, definitions)}</Text>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                    <Switch
                      checked={required.has(name)}
                      onCheckedChange={(checked) => edit((s) => setRequired(s, name, checked))}
                    />
                    req.
                  </label>
                  <Input
                    size="small"
                    placeholder="Description shown under the field"
                    value={typeof schema.description === "string" ? schema.description : ""}
                    onChange={(e) => edit((s) => setDescription(s, name, e.target.value))}
                  />
                  <button
                    type="button"
                    aria-label={`Remove ${name}`}
                    title="Remove the field: nodes can no longer set it"
                    onClick={() => edit((s) => removeProperty(s, name))}
                    style={{ cursor: "pointer", background: "none", border: 0, display: "flex", color: "var(--fg-muted, #a1a1aa)" }}
                  >
                    <XMark />
                  </button>
                </div>
              ))}
            </div>
          )}

          {(editable || !value) && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ width: 200 }}>
                <Input size="small" placeholder="New field name" value={newName} onChange={(e) => setNewName(e.target.value)} />
              </div>
              <div style={{ width: 120 }}>
                <Select size="small" value={newKind} onValueChange={(k) => setNewKind(k as PropertyKind)}>
                  <Select.Trigger><Select.Value /></Select.Trigger>
                  <Select.Content>
                    {PROPERTY_KINDS.map((k) => <Select.Item key={k} value={k}>{k}</Select.Item>)}
                  </Select.Content>
                </Select>
              </div>
              <Button
                size="small"
                variant="secondary"
                disabled={!newName.trim() || Boolean(properties[newName.trim()])}
                onClick={() => {
                  edit((s) => addProperty(s, newName.trim(), newKind))
                  setNewName("")
                }}
              >
                Add field
              </Button>
            </div>
          )}
          {editable && (
            <Text size="xsmall" className="text-ui-fg-muted">
              Fields inside a field (a customer's address, say) are edited in the JSON tab.
            </Text>
          )}
        </>
      )}

      {tab === "json" && <JsonTab key={revision} value={value} onChange={onChange} />}

      {tab === "preview" && (
        <div style={{ border: "1px solid var(--border-base, #e4e4e7)", borderRadius: 6, padding: 12 }}>
          {value ? (
            <SchemaForm schema={value} definitions={definitions} value={preview} onChange={setPreview} />
          ) : (
            <Text size="small" className="text-ui-fg-subtle">Without a schema the node shows a JSON box.</Text>
          )}
        </div>
      )}

      {changed && (
        <div>
          <Button size="small" variant="secondary" onClick={() => {
              setRevision((n) => n + 1)
              onChange(discovered)
            }}>
            Back to what was discovered
          </Button>
        </div>
      )}
    </div>
  )
}
