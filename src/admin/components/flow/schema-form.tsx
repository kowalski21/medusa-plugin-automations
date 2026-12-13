import { credentialDefinition, credentialIdFromReference, credentialReference } from "../../../credential-definitions"
import { CredentialDrawer } from "../credential-drawer"
import { PencilSquare, Plus, XMark } from "@medusajs/icons"
import { Badge, Button, Input, Popover, Select, Switch, Text, Textarea } from "@medusajs/ui"
import { createContext, useContext, useState } from "react"
import { useCredentials, useNotificationChannels, useQueryEntities, useQueryEntityFields, type CredentialType, type JsonSchema } from "../../lib/api"
import { channelChoices } from "../../lib/notification-channels"
import { Mapping, WorkflowFields } from "./workflow-mapping"
import { ExpressionInput } from "./expression-input"
import { SqlEditor } from "./sql-editor"
import {
  describe,
  emptyValue,
  fromExpression,
  isExpression,
  isObject,
  looseType,
  parseLoose,
  resolve,
  showLoose,
  toExpression,
  type Definitions,
} from "../../lib/schema-form"

type Change = (value: unknown) => void
const CredentialBucketContext = createContext<string | undefined>(undefined)
const QueryEntityContext = createContext<string | undefined>(undefined)

type FieldProps = {
  schema: JsonSchema | undefined
  definitions: Definitions
  value: unknown
  /** `undefined` means the field was emptied or removed. */
  onChange: Change
  fieldName?: string
  label?: string
  required?: boolean
  depth?: number
}

const NONE = "__none__"

const Hint = ({ children }: { children?: string }) =>
  children ? (
    <Text size="xsmall" className="text-ui-fg-muted" style={{ marginTop: 2 }}>
      {children}
    </Text>
  ) : null

function FxButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={active ? "Use a fixed value" : "Use an expression"}
      style={{
        flex: "none",
        cursor: "pointer",
        height: 24,
        padding: "0 6px",
        borderRadius: 4,
        fontSize: 11,
        fontStyle: "italic",
        border: "1px solid var(--border-base, #e4e4e7)",
        background: active ? "var(--bg-interactive, #3b82f6)" : "var(--bg-base, #fff)",
        color: active ? "var(--fg-on-color, #fff)" : "var(--fg-subtle, #71717a)",
      }}
    >
      fx
    </button>
  )
}

function Remove({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      style={{ flex: "none", cursor: "pointer", background: "none", border: 0, padding: 4, display: "flex", color: "var(--fg-muted, #a1a1aa)" }}
    >
      <XMark />
    </button>
  )
}

/** A field that holds raw JSON, for values no simpler control fits. */
function JsonField({ value, onChange }: { value: unknown; onChange: Change }) {
  const [text, setText] = useState(() => (value === undefined ? "" : JSON.stringify(value, null, 2)))
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <Textarea
        rows={4}
        spellCheck={false}
        value={text}
        style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
        onChange={(e) => {
          setText(e.target.value)
          if (e.target.value.trim() === "") {
            setError(null)
            onChange(undefined)
            return
          }
          try {
            onChange(JSON.parse(e.target.value))
            setError(null)
          } catch (err) {
            setError((err as Error).message)
          }
        }}
      />
      {error && <Text size="xsmall" className="text-ui-fg-error">{error}</Text>}
    </>
  )
}

/** Selects a saved account, or opens the same editor used on the Credentials page. */
/** The channels the notification module can send on, named after their providers. */
function NotificationChannelSelect({ value, onChange, mode, fallback }: {
  value?: string
  onChange: (next: string | undefined) => void
  mode: "send" | "preview"
  /** What the node uses when nothing is chosen. */
  fallback?: string
}) {
  const { data, isLoading } = useNotificationChannels()
  const current = value ?? fallback
  const choices = channelChoices(data?.channels ?? [], mode, current)
  const nothing = !isLoading && mode === "send" && !(data?.channels ?? []).length
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 0 }}>
      <Select size="small" value={current ?? NONE} onValueChange={(next) => onChange(next === NONE ? undefined : next)}>
        <Select.Trigger aria-label="Channel"><Select.Value placeholder={isLoading ? "Loading channels…" : "Choose a channel"} /></Select.Trigger>
        <Select.Content>
          {choices.map((choice) => (
            <Select.Item key={choice.value} value={choice.value} disabled={choice.disabled}>{choice.label}</Select.Item>
          ))}
        </Select.Content>
      </Select>
      {nothing && (
        <Text size="xsmall" className="text-ui-fg-subtle">
          No notification provider is set up. Add one under the notification module in medusa-config, or use Show instead of sending.
        </Text>
      )}
    </div>
  )
}

function CredentialSelect({ value, onChange, credentialType }: {
  value?: string
  onChange: (next: string | undefined) => void
  credentialType?: CredentialType
}) {
  const bucket = useContext(CredentialBucketContext)
  const { data, isLoading } = useCredentials()
  const [editing, setEditing] = useState<"new" | NonNullable<typeof data>["credentials"][number] | null>(null)
  const accounts = (data?.credentials ?? []).filter((account) => !credentialType || account.type === credentialType)
  const selected = accounts.find((account) => value === credentialReference(account.id) || value === account.name)
  const missing = value && !selected
  const create = "__create_credential__"
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
      <Select size="small" value={selected ? credentialReference(selected.id) : value ?? NONE} onValueChange={(next) => {
        if (next === create) setEditing("new")
        else onChange(next === NONE ? undefined : next)
      }}>
        <Select.Trigger aria-label="Credential"><Select.Value /></Select.Trigger>
        <Select.Content>
          <Select.Item value={NONE}>Choose a credential</Select.Item>
          {accounts.map((account) => (
            <Select.Item key={account.id} value={credentialReference(account.id)}>{account.name}</Select.Item>
          ))}
          {missing && (
            <Select.Item value={value} disabled>
              {isLoading ? "Loading credential…" : credentialIdFromReference(value) !== undefined ? "Credential unavailable · select an account" : `${value} · unavailable`}
            </Select.Item>
          )}
          {data?.encryption_ready && (
            <Select.Item value={create}>+ {credentialType ? `Create ${credentialDefinition(credentialType).label}` : "Create credential"}</Select.Item>
          )}
        </Select.Content>
      </Select>
      {selected && (
        <Button size="small" variant="secondary" aria-label="Edit selected credential" onClick={() => setEditing(selected)}>
          <PencilSquare />
        </Button>
      )}
      {editing && (
        <CredentialDrawer
          row={editing === "new" ? undefined : editing}
          initialType={credentialType}
          bucket={bucket}
          onClose={() => setEditing(null)}
          onSaved={(account) => onChange(credentialReference(account.id))}
        />
      )}
    </div>
  )
}

/** Search and select a Query Graph entity that this Medusa app actually exposes. */
function QueryEntitySelect({ value, onChange }: { value: string | undefined; onChange: (next: string | undefined) => void }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const { data, isLoading, isError } = useQueryEntities()
  const entities = data?.entities ?? []
  const selected = entities.find((entity) => entity.value === value)
  const current = selected ?? (value ? { value, label: value, module: "Unknown / no longer loaded" } : undefined)
  const filtered = entities.filter((entity) =>
    `${entity.value} ${entity.label} ${entity.module}`.toLowerCase().includes(search.trim().toLowerCase())
  )

  const pick = (entity: string) => {
    onChange(entity)
    setOpen(false)
    setSearch("")
  }

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch("") }}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="Choose a Query Graph entity"
          style={{
            minHeight: 36,
            width: "100%",
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 10px",
            border: "1px solid var(--border-base, #e4e4e7)",
            borderRadius: 6,
            background: "var(--bg-field, #fff)",
            color: current ? "var(--fg-base, #18181b)" : "var(--fg-muted, #a1a1aa)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span style={{ flex: 1 }}>{current?.value ?? "Search and select an entity…"}</span>
          {current && <Badge size="2xsmall" color="grey">{current.label}</Badge>}
          <span aria-hidden="true" style={{ color: "var(--fg-muted, #a1a1aa)" }}>⌄</span>
        </button>
      </Popover.Trigger>
      <Popover.Content align="start" style={{ width: 360, padding: 8, display: "flex", flexDirection: "column", gap: 8 }}>
        <Input
          size="small"
          type="search"
          autoFocus
          placeholder="Search entities or modules"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div role="listbox" aria-label="Query Graph entities" style={{ maxHeight: 280, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
          {isLoading && <Text size="small" className="text-ui-fg-subtle" style={{ padding: 8 }}>Loading loaded entities…</Text>}
          {isError && <Text size="small" className="text-ui-fg-error" style={{ padding: 8 }}>Could not load Query Graph entities.</Text>}
          {filtered.map((entity) => (
            <button
              key={`${entity.module}:${entity.value}`}
              type="button"
              role="option"
              aria-selected={entity.value === value}
              onClick={() => pick(entity.value)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                width: "100%",
                padding: "7px 8px",
                border: 0,
                borderRadius: 6,
                background: entity.value === value ? "var(--bg-base-pressed, #f4f4f5)" : "transparent",
                color: "var(--fg-base, #18181b)",
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <span style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>{entity.value}</span>
              <Badge size="2xsmall" color="grey">{entity.label}</Badge>
              <Text size="xsmall" className="text-ui-fg-muted">{entity.module}</Text>
            </button>
          ))}
          {!isLoading && !isError && filtered.length === 0 && (
            <Text size="small" className="text-ui-fg-subtle" style={{ padding: 8 }}>No loaded entity matches this search.</Text>
          )}
        </div>
      </Popover.Content>
    </Popover>
  )
}

/** One setting. Scalars get an `fx` switch to turn the value into an expression. */
export function Field({ fieldName, schema, definitions, value, onChange, label, required, depth = 0 }: FieldProps) {
  const { kind, schema: shape } = describe(schema, definitions)
  const description = typeof shape.description === "string" ? shape.description : undefined
  const scalar = kind === "string" || kind === "number" || kind === "boolean" || kind === "enum" || kind === "any"
  const workflow = useContext(WorkflowFields)
  const expression = (scalar || workflow) && isExpression(value)
  const shownValue = shape["x-show-default"] && value === undefined ? shape.default : value

  const heading = label ? (
    <Text size="small" weight="plus" style={{ marginBottom: 4 }}>
      {label}
      {required && <span className="text-ui-fg-error"> *</span>}
    </Text>
  ) : null

  let control: React.ReactNode

  if (expression) {
    control = (
      <div style={{ display: "flex", gap: 6, alignItems: "center", flex: 1 }}>
        <ExpressionInput value={(value as string).slice(1)} onChange={(text) => onChange(`=${text}`)} />
        <FxButton active onClick={() => onChange(scalar ? fromExpression(value as string, kind) : emptyValue(schema,definitions))} />
      </div>
    )
  } else {
    const fx = scalar ? <FxButton active={false} onClick={() => onChange(toExpression(value))} /> : null
    switch (kind) {
      case "string":
        control = shape["x-notification-channel"] ? (
          <Row fx={fx}>
            <NotificationChannelSelect
              value={typeof value === "string" ? value : undefined}
              onChange={onChange}
              mode={shape["x-notification-channel"] === "preview" ? "preview" : "send"}
              fallback={typeof shape.default === "string" ? shape.default : undefined}
            />
          </Row>
        ) : shape["x-query-entity"] ? (
          <Row fx={fx}>
            <QueryEntitySelect value={typeof value === "string" ? value : undefined} onChange={onChange} />
          </Row>
        ) : shape["x-credential"] ? (
          <Row fx={fx}>
            <CredentialSelect
              value={typeof value === "string" ? value : undefined}
              onChange={onChange}
              credentialType={typeof shape["x-credential-type"] === "string" ? shape["x-credential-type"] as CredentialType : undefined}
            />
          </Row>
        ) : shape["x-sql"] ? (
          <Row fx={fx}>
            <SqlEditor value={typeof value === "string" ? value : ""} onChange={(text) => onChange(text === "" ? undefined : text)} />
          </Row>
        ) : shape["x-textarea"] ? (
          <Row fx={fx}>
            <Textarea
              rows={8}
              spellCheck={false}
              value={typeof value === "string" ? value : ""}
              onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
              style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
            />
          </Row>
        ) : (
          <Row fx={fx}>
            <Input size="small" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
          </Row>
        )
        break
      case "number":
        control = (
          <Row fx={fx}>
            <Input
              size="small"
              type="number"
              value={typeof value === "number" ? value : ""}
              onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
            />
          </Row>
        )
        break
      case "boolean":
        control = (
          <Row fx={fx}>
            <Switch checked={value === undefined ? shape.default === true : value === true} onCheckedChange={(checked) => onChange(checked)} />
          </Row>
        )
        break
      case "enum": {
        const options = shape.enum as unknown[]
        control = (
          <Row fx={fx}>
            <Select
              size="small"
              value={shownValue === undefined ? NONE : JSON.stringify(shownValue)}
              onValueChange={(next) => onChange(next === NONE ? undefined : JSON.parse(next))}
            >
              <Select.Trigger><Select.Value placeholder="Choose" /></Select.Trigger>
              <Select.Content>
                {!required && <Select.Item value={NONE}>—</Select.Item>}
                {options.map((option) => (
                  <Select.Item key={JSON.stringify(option)} value={JSON.stringify(option)}>{shape["x-enum-labels"]?.[String(option)] ?? String(option)}</Select.Item>
                ))}
              </Select.Content>
            </Select>
          </Row>
        )
        break
      }
      case "any":
        control = (
          <Row fx={fx}>
            <div style={{ display: "flex", flexDirection: "column", gap: 2, flex: 1, minWidth: 0 }}>
              <Input
                size="small"
                value={showLoose(value)}
                onChange={(e) => onChange(e.target.value === "" ? undefined : parseLoose(e.target.value))}
              />
              {looseType(value) && looseType(value) !== "expression" && (
                <Text size="xsmall" className="text-ui-fg-muted">
                  {looseType(value) === "text" ? "text, put quotes around a number to keep it as text" : looseType(value)}
                </Text>
              )}
            </div>
          </Row>
        )
        break
      case "object":
        control = (
          <ObjectFields
            schema={shape}
            definitions={definitions}
            value={isObject(value) ? value : {}}
            onChange={onChange}
            depth={depth + 1}
          />
        )
        break
      case "map":
        control = (
          <MapFields
            schema={shape}
            definitions={definitions}
            value={isObject(value) ? value : {}}
            onChange={onChange}
            depth={depth + 1}
          />
        )
        break
      case "array":
        control = (
          <ArrayFields
            schema={shape}
            definitions={definitions}
            value={Array.isArray(value) ? value : []}
            onChange={onChange}
            depth={depth + 1}
          />
        )
        break
      default:
        control = <JsonField value={value} onChange={onChange} />
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {heading}
      {control}
      {workflow && fieldName && <Mapping field={shape["x-resource"] ?? fieldName} array={kind==="array"} onChange={onChange}/>}
      <Hint>{description}</Hint>
    </div>
  )
}

const Row = ({ children, fx }: { children: React.ReactNode; fx: React.ReactNode }) => (
  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
    <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    {fx}
  </div>
)

const Box = ({ children, depth }: { children: React.ReactNode; depth: number }) => (
  <div
    style={{
      display: "flex",
      flexDirection: "column",
      gap: 12,
      padding: depth > 1 ? 10 : 0,
      borderLeft: depth > 1 ? "2px solid var(--border-base, #e4e4e7)" : undefined,
      marginLeft: depth > 1 ? 2 : 0,
    }}
  >
    {children}
  </div>
)

type GroupProps = {
  schema: JsonSchema
  definitions: Definitions
  value: Record<string, unknown>
  onChange: Change
  depth: number
}

/** An object with known properties: required ones, the ones set, and a picker for the rest. */
function ObjectFields({ schema, definitions, value, onChange, depth }: GroupProps) {
  const properties = schema.properties as Record<string, JsonSchema>
  const required = new Set<string>((schema.required as string[] | undefined) ?? [])
  // Fields picked from "Add field" stay on screen even while empty: a number starts with no
  // value, and a field with no value would otherwise count as not added.
  const [added, setAdded] = useState<string[]>([])
  const operation = value.operation ?? properties.operation?.default
  const active = Object.keys(properties).filter((name) => {
    const operations = properties[name]["x-operations"]
    return !Array.isArray(operations) || isExpression(operation) || operations.includes(operation)
  })
  const shown = active.filter((name) => {
    const field = properties[name]
    return required.has(name) || value[name] !== undefined || added.includes(name)
      || field["x-show-default"] === true || field["x-show-for-operations"]?.includes(operation)
  })
  const unknown = Object.keys(value).filter((name) => !(name in properties))
  // older settings that are kept working are not offered for new use
  const remaining = active.filter((name) => !shown.includes(name) && !properties[name].deprecated)

  const set = (name: string, next: unknown) => {
    const copy = { ...value }
    if (next === undefined) delete copy[name]
    else copy[name] = next
    onChange(copy)
  }

  return (
    <Box depth={depth}>
      {shown.map((name) => (
        <div key={name} style={{ display: "flex", gap: 4, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Field
              fieldName={name}
              label={properties[name].title ?? name}
              required={required.has(name)}
              schema={properties[name]}
              definitions={definitions}
              value={value[name]}
              onChange={(next) => set(name, next)}
              depth={depth}
            />
          </div>
          {!required.has(name) && !properties[name]["x-show-default"] && !properties[name]["x-show-for-operations"]?.includes(operation) && (
            <Remove
              label={`Remove ${name}`}
              onClick={() => {
                setAdded((names) => names.filter((n) => n !== name))
                set(name, undefined)
              }}
            />
          )}
        </div>
      ))}

      {unknown.map((name) => (
        <div key={name} style={{ display: "flex", gap: 4, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Field
              label={`${name} (not in the schema)`}
              schema={{}}
              definitions={definitions}
              value={value[name]}
              onChange={(next) => set(name, next)}
              depth={depth}
            />
          </div>
          <Remove label={`Remove ${name}`} onClick={() => set(name, undefined)} />
        </div>
      ))}

      {remaining.length > 0 && (
        <div style={{ width: 200 }}>
          <Select
            size="small"
            value=""
            onValueChange={(name) => {
              setAdded((names) => [...names, name])
              set(name, emptyValue(properties[name], definitions))
            }}
          >
            <Select.Trigger><Select.Value placeholder={`Add field (${remaining.length})`} /></Select.Trigger>
            <Select.Content>
              {remaining.map((name) => (
                <Select.Item key={name} value={name}>{name}</Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>
      )}
    </Box>
  )
}

/** An object with any keys: rows of key and value. */
function MapFields({ schema, definitions, value, onChange, depth }: GroupProps) {
  const entries = Object.entries(value)
  const valueSchema = isObject(schema.additionalProperties) ? (schema.additionalProperties as JsonSchema) : {}

  const rename = (index: number, key: string) =>
    onChange(Object.fromEntries(entries.map(([k, v], i) => (i === index ? [key, v] : [k, v]))))

  return (
    <Box depth={depth}>
      {entries.map(([key, item], index) => (
        <div key={index} style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <Input size="small" value={key} placeholder="name" onChange={(e) => rename(index, e.target.value)} />
            <Field
              schema={valueSchema}
              definitions={definitions}
              value={item}
              onChange={(next) => onChange({ ...value, [key]: next === undefined ? "" : next })}
              depth={depth}
            />
          </div>
          <Remove
            label={`Remove ${key}`}
            onClick={() => onChange(Object.fromEntries(entries.filter((_, i) => i !== index)))}
          />
        </div>
      ))}
      <div>
        <Button
          size="small"
          variant="secondary"
          type="button"
          onClick={() => {
            let name = "field"
            for (let n = 2; name in value; n++) name = `field_${n}`
            onChange({ ...value, [name]: emptyValue(valueSchema, definitions) })
          }}
        >
          <Plus /> Add
        </Button>
      </div>
    </Box>
  )
}

function ArrayFields({
  schema,
  definitions,
  value,
  onChange,
  depth,
}: {
  schema: JsonSchema
  definitions: Definitions
  value: unknown[]
  onChange: Change
  depth: number
}) {
  const items = resolve(schema.items as JsonSchema | undefined, definitions)
  const queryEntity = useContext(QueryEntityContext)
  const suggestions = useQueryEntityFields(schema["x-query-fields"] ? queryEntity : undefined)
  const used = new Set(value.filter((item): item is string => typeof item === "string"))
  const available = (suggestions.data?.fields ?? []).filter((field) => !used.has(field.value))

  return (
    <Box depth={depth}>
      {schema["x-query-fields"] && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: value.length ? 8 : 0 }}>
          <Text size="xsmall" className="text-ui-fg-subtle">
            {queryEntity ? `Available fields for ${queryEntity}` : "Select an entity to see available fields"}
          </Text>
          {queryEntity && suggestions.isLoading && <Text size="xsmall" className="text-ui-fg-muted">Loading fields…</Text>}
          {queryEntity && suggestions.isError && <Text size="xsmall" className="text-ui-fg-error">Could not load fields for this entity.</Text>}
          {available.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {available.map((field) => (
                <button
                  key={field.value}
                  type="button"
                  title={`${field.value}: ${field.type}`}
                  onClick={() => onChange([...value, field.value])}
                  style={{
                    padding: "3px 7px",
                    border: "1px solid var(--border-base, #e4e4e7)",
                    borderRadius: 5,
                    background: "var(--bg-base, #fff)",
                    color: "var(--fg-base, #18181b)",
                    cursor: "pointer",
                    fontSize: 11,
                    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
                  }}
                >
                  + {field.value}
                </button>
              ))}
            </div>
          )}
          {queryEntity && !suggestions.isLoading && !suggestions.isError && !available.length && (
            <Text size="xsmall" className="text-ui-fg-muted">All suggested fields are added. You can still add a custom path below.</Text>
          )}
        </div>
      )}
      {value.map((item, index) => (
        <div key={index} style={{ display: "flex", gap: 4, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Field
              label={`#${index + 1}`}
              schema={schema.items as JsonSchema}
              definitions={definitions}
              value={item}
              onChange={(next) => onChange(value.map((v, i) => (i === index ? next ?? "" : v)))}
              depth={depth}
            />
          </div>
          <Remove label={`Remove item ${index + 1}`} onClick={() => onChange(value.filter((_, i) => i !== index))} />
        </div>
      ))}
      <div>
        <Button
          size="small"
          variant="secondary"
          type="button"
          onClick={() => onChange([...value, emptyValue(items, definitions)])}
        >
          <Plus /> Add item
        </Button>
      </div>
    </Box>
  )
}

/** The settings of a node as a form built from its schema. */
export function SchemaForm({
  schema,
  definitions,
  value,
  onChange,
}: {
  schema: JsonSchema
  definitions: Definitions
  value: Record<string, unknown>
  onChange: (value: Record<string, unknown>) => void
}) {
  const root = resolve(schema, definitions)
  if (isObject(root.properties) && Object.keys(root.properties).length) {
    return (
      <CredentialBucketContext.Provider value={typeof value.bucket === "string" && value.bucket.trim() && !value.bucket.startsWith("=") ? value.bucket.trim() : undefined}>
        <QueryEntityContext.Provider value={typeof value.entity === "string" ? value.entity : undefined}>
          <ObjectFields schema={root} definitions={definitions} value={value} onChange={onChange as Change} depth={1} />
        </QueryEntityContext.Provider>
      </CredentialBucketContext.Provider>
    )
  }
  return <JsonField value={value} onChange={(next) => onChange(isObject(next) ? next : {})} />
}
