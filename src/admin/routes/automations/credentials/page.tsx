import { ChevronLeft, PencilSquare, Plus, Trash } from "@medusajs/icons"
import { Badge, Button, Container, Drawer, Heading, IconButton, Input, Label, Select, Table, Text, Textarea, toast, usePrompt } from "@medusajs/ui"
import { useState } from "react"
import { Link } from "react-router-dom"
import { CredentialRow, CredentialType, useCredentials, useDeleteCredential, useSaveCredential } from "../../../lib/api"

const TYPES: { value: CredentialType; label: string; help: string; fields: { name: string; label: string; secret: boolean }[] }[] = [
  { value: "bearer", label: "Bearer token", help: "Sent as Authorization: Bearer <token>.", fields: [{ name: "token", label: "Token", secret: true }] },
  { value: "basic", label: "Basic auth", help: "A user name and password, sent as Authorization: Basic.", fields: [{ name: "username", label: "User name", secret: false }, { name: "password", label: "Password", secret: true }] },
  { value: "header", label: "Header", help: "One header, such as X-Api-Key.", fields: [{ name: "name", label: "Header name", secret: false }, { name: "value", label: "Value", secret: true }] },
  { value: "query", label: "Query parameter", help: "One parameter added to the URL, such as api_key.", fields: [{ name: "name", label: "Parameter name", secret: false }, { name: "value", label: "Value", secret: true }] },
  { value: "custom", label: "Custom", help: "Your own fields, used in nodes as {{ $credentials.Name.field }}.", fields: [] },
]

type Editing = CredentialRow | "new" | null

function CredentialDrawer({ editing, onClose }: { editing: Editing; onClose: () => void }) {
  const row = editing && editing !== "new" ? editing : null
  const save = useSaveCredential()
  const [name, setName] = useState(row?.name ?? "")
  const [type, setType] = useState<CredentialType>(row?.type ?? "bearer")
  const [description, setDescription] = useState(row?.description ?? "")
  const [hosts, setHosts] = useState((row?.allowed_hosts ?? []).join("\n"))
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((row?.fields ?? []).filter((f) => !f.secret).map((f) => [f.name, f.value ?? ""]))
  )
  // custom credentials: the field names that exist, and new ones
  const [custom, setCustom] = useState<{ key: string; value: string; existing: boolean }[]>(
    row?.type === "custom" ? row.fields.map((f) => ({ key: f.name, value: "", existing: true })) : [{ key: "", value: "", existing: false }]
  )
  const spec = TYPES.find((t) => t.value === type)!
  const hostList = hosts.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean)

  const submit = () => {
    const body: Record<string, unknown> = { description: description.trim() || null, allowed_hosts: hostList }
    let sent: Record<string, string> = {}
    if (type === "custom") {
      for (const { key, value } of custom) if (key.trim() && value !== "") sent[key.trim()] = value
    } else {
      sent = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""))
    }
    if (row) {
      if (name.trim() !== row.name) body.name = name.trim()
      if (Object.keys(sent).length) body.values = sent
    } else {
      body.name = name.trim()
      body.type = type
      body.values = sent
    }
    save.mutate(
      { id: row?.id, body },
      {
        onSuccess: () => {
          toast.success(row ? "Credential saved" : "Credential added")
          onClose()
        },
        onError: (e) => toast.error((e as Error).message),
      }
    )
  }

  return (
    <Drawer open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      <Drawer.Content>
        <Drawer.Header><Drawer.Title>{row ? `Edit ${row.name}` : "Add a credential"}</Drawer.Title></Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4 overflow-y-auto">
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Name</Label>
            <Input size="small" value={name} onChange={(e) => setName(e.target.value)} placeholder="Stripe live key" />
            <Text size="xsmall" className="text-ui-fg-subtle">Nodes refer to the credential by this name.{row?.used_by.length ? " It is in use, so it cannot be renamed." : ""}</Text>
          </div>
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Type</Label>
            <Select size="small" value={type} onValueChange={(v) => setType(v as CredentialType)} disabled={!!row}>
              <Select.Trigger><Select.Value /></Select.Trigger>
              <Select.Content>{TYPES.map((t) => <Select.Item key={t.value} value={t.value}>{t.label}</Select.Item>)}</Select.Content>
            </Select>
            <Text size="xsmall" className="text-ui-fg-subtle">{spec.help}</Text>
          </div>

          {type === "custom" ? (
            <div className="flex flex-col gap-y-2">
              <Label size="small" weight="plus">Fields</Label>
              {custom.map((field, i) => (
                <div key={i} className="flex items-center gap-x-2">
                  <Input size="small" placeholder="name" value={field.key} disabled={field.existing} onChange={(e) => setCustom(custom.map((c, j) => (j === i ? { ...c, key: e.target.value } : c)))} />
                  <Input size="small" type="password" autoComplete="new-password" placeholder={field.existing ? "unchanged" : "value"} value={field.value} onChange={(e) => setCustom(custom.map((c, j) => (j === i ? { ...c, value: e.target.value } : c)))} />
                  {!field.existing && <IconButton size="small" variant="transparent" onClick={() => setCustom(custom.filter((_, j) => j !== i))}><Trash /></IconButton>}
                </div>
              ))}
              <div><Button size="small" variant="secondary" onClick={() => setCustom([...custom, { key: "", value: "", existing: false }])}><Plus /> Add field</Button></div>
            </div>
          ) : (
            spec.fields.map((field) => (
              <div key={field.name} className="flex flex-col gap-y-1">
                <Label size="small" weight="plus">{field.label}</Label>
                <Input
                  size="small"
                  type={field.secret ? "password" : "text"}
                  autoComplete={field.secret ? "new-password" : "off"}
                  placeholder={row && field.secret ? "unchanged" : undefined}
                  value={values[field.name] ?? ""}
                  onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
                />
              </div>
            ))
          )}

          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Only send to these hosts</Label>
            <Textarea rows={3} value={hosts} onChange={(e) => setHosts(e.target.value)} placeholder={"api.stripe.com\n*.example.com"} />
            {hostList.length === 0 ? (
              <Text size="xsmall" className="text-ui-fg-error">Without hosts, a node can send this to any address. List the hosts it belongs to.</Text>
            ) : (
              <Text size="xsmall" className="text-ui-fg-subtle">One per line. *.example.com covers its subdomains.</Text>
            )}
          </div>
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Note</Label>
            <Input size="small" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </Drawer.Body>
        <Drawer.Footer>
          <Button size="small" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button size="small" isLoading={save.isPending} disabled={!name.trim()} onClick={submit}>Save</Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}

/** Logins automations use, stored encrypted. The secrets cannot be read back here. */
const CredentialsPage = () => {
  const { data, isLoading, error } = useCredentials()
  const remove = useDeleteCredential()
  const prompt = usePrompt()
  const [editing, setEditing] = useState<Editing>(null)
  const rows = data?.credentials ?? []

  const askDelete = async (row: CredentialRow) => {
    const used = row.used_by.length > 0
    const ok = await prompt({
      title: `Delete ${row.name}?`,
      description: used ? `${row.used_by.map((a) => a.name).join(", ")} use it and will fail until it is added again.` : "This cannot be undone.",
      confirmText: "Delete",
      cancelText: "Cancel",
    })
    if (ok) remove.mutate({ id: row.id, force: used }, { onError: (e) => toast.error((e as Error).message) })
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <div>
          <Link to="/automations" className="text-ui-fg-subtle flex items-center gap-x-1" style={{ fontSize: 12 }}>
            <ChevronLeft /> Automations
          </Link>
          <Heading>Credentials</Heading>
          <Text size="small" className="text-ui-fg-subtle">Logins for other services, stored encrypted. Automations refer to them by name, so exports and run logs never hold the secret.</Text>
        </div>
        <Button size="small" onClick={() => setEditing("new")} disabled={data ? !data.encryption_ready : false}><Plus /> Add credential</Button>
      </div>

      {data && !data.encryption_ready && (
        <Text size="small" className="text-ui-fg-error px-6 py-3">
          No encryption key is set. Set AUTOMATIONS_ENCRYPTION_KEY (or JWT_SECRET) on the server to store credentials.
        </Text>
      )}

      {isLoading ? (
        <Text size="small" className="text-ui-fg-subtle px-6 py-4">Loading…</Text>
      ) : error ? (
        <Text size="small" className="text-ui-fg-error px-6 py-4">{(error as Error).message}</Text>
      ) : rows.length === 0 ? (
        <Text size="small" className="text-ui-fg-subtle px-6 py-8">No credentials yet.</Text>
      ) : (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Name</Table.HeaderCell>
              <Table.HeaderCell>Type</Table.HeaderCell>
              <Table.HeaderCell>Sent only to</Table.HeaderCell>
              <Table.HeaderCell>Used by</Table.HeaderCell>
              <Table.HeaderCell>Updated</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => (
              <Table.Row key={row.id}>
                <Table.Cell>
                  {row.name}
                  {row.unreadable && <Badge size="2xsmall" color="red" className="ml-2">unreadable</Badge>}
                </Table.Cell>
                <Table.Cell>{TYPES.find((t) => t.value === row.type)?.label}</Table.Cell>
                <Table.Cell>{row.allowed_hosts.length ? row.allowed_hosts.join(", ") : <span className="text-ui-fg-error">any host</span>}</Table.Cell>
                <Table.Cell>
                  {row.used_by.length
                    ? row.used_by.map((a, i) => (
                        <span key={a.id}>{i ? ", " : ""}<Link to={`/automations/${a.id}`} className="text-ui-fg-interactive">{a.name}</Link></span>
                      ))
                    : <span className="text-ui-fg-muted">—</span>}
                </Table.Cell>
                <Table.Cell>{new Date(row.updated_at).toLocaleDateString()}</Table.Cell>
                <Table.Cell>
                  <div className="flex justify-end gap-x-1">
                    <IconButton size="small" variant="transparent" onClick={() => setEditing(row)}><PencilSquare /></IconButton>
                    <IconButton size="small" variant="transparent" onClick={() => askDelete(row)}><Trash /></IconButton>
                  </div>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}
      {editing && <CredentialDrawer key={editing === "new" ? "new" : editing.id} editing={editing} onClose={() => setEditing(null)} />}
    </Container>
  )
}

export default CredentialsPage
