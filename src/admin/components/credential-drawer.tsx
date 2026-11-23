import { Plus, Trash } from "@medusajs/icons"
import { Button, Drawer, IconButton, Input, Label, Select, Switch, Text, Textarea, toast } from "@medusajs/ui"
import { useState } from "react"
import { CREDENTIAL_DEFINITIONS, credentialDefinition, type CredentialType } from "../../credential-definitions"
import { useCheckCredential, useSaveCredential, type CredentialRow } from "../lib/api"

const defaultsFor = (type: CredentialType) => Object.fromEntries(
  credentialDefinition(type).fields.flatMap((field) => field.defaultValue === undefined ? [] : [[field.name, field.defaultValue]])
)

export function CredentialDrawer({
  row, initialType, onClose, onSaved, bucket,
}: {
  row?: CredentialRow
  initialType?: CredentialType
  onClose: () => void
  onSaved?: (credential: CredentialRow) => void
  bucket?: string
}) {
  const save = useSaveCredential()
  const check = useCheckCredential()
  const [name, setName] = useState(row?.name ?? "")
  const [type, setType] = useState<CredentialType>(row?.type ?? initialType ?? "bearer")
  const [description, setDescription] = useState(row?.description ?? "")
  const [hosts, setHosts] = useState((row?.allowed_hosts ?? []).join("\n"))
  const [values, setValues] = useState<Record<string, string>>(() =>
    row ? Object.fromEntries(row.fields.filter((f) => !f.secret).map((f) => [f.name, f.value ?? ""])) : defaultsFor(type)
  )
  // custom credentials: the field names that exist, and new ones
  const [custom, setCustom] = useState<{ key: string; value: string; existing: boolean }[]>(
    row?.type === "custom" ? row.fields.map((f) => ({ key: f.name, value: "", existing: true })) : [{ key: "", value: "", existing: false }]
  )
  const spec = credentialDefinition(type)
  const hostList = hosts.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean)

  const submit = () => {
    const body: Record<string, unknown> = { description: description.trim() || null, allowed_hosts: hostList }
    let sent: Record<string, string | null> = {}
    if (type === "custom") {
      for (const { key, value } of custom) if (key.trim() && value !== "") sent[key.trim()] = value
    } else {
      sent = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""))
      if (row) {
        for (const field of spec.fields) {
          if (field.optional && values[field.name] === "") sent[field.name] = null
        }
      }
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
        onSuccess: ({ credential }) => {
          toast.success(row ? "Credential saved" : "Credential added")
          onSaved?.(credential)
          onClose()
        },
        onError: (e) => toast.error((e as Error).message),
      }
    )
  }

  return (
    <Drawer open onOpenChange={(open) => !open && onClose()}>
      <Drawer.Content>
        <Drawer.Header><Drawer.Title>{row ? `Edit ${row.name}` : "Add a credential"}</Drawer.Title></Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4 overflow-y-auto">
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Name</Label>
            <Input size="small" value={name} onChange={(e) => setName(e.target.value)} placeholder={spec.label} />
            <Text size="xsmall" className="text-ui-fg-subtle">Use a name that identifies this connection.</Text>
          </div>
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Type</Label>
            <Select size="small" value={type} onValueChange={(v) => {
              const nextType = v as CredentialType
              setType(nextType)
              setValues(defaultsFor(nextType))
              setCustom([{ key: "", value: "", existing: false }])
            }} disabled={!!row || !!initialType}>
              <Select.Trigger><Select.Value /></Select.Trigger>
              <Select.Content>{CREDENTIAL_DEFINITIONS.map((t) => <Select.Item key={t.value} value={t.value}>{t.label}</Select.Item>)}</Select.Content>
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
                {field.help && <Text size="small" className="text-ui-fg-subtle">{field.help}</Text>}
                {field.boolean ? (
                  <Switch
                    checked={values[field.name] === "true"}
                    onCheckedChange={(checked) => setValues({ ...values, [field.name]: String(checked) })}
                  />
                ) : field.multiline ? (
                  <Textarea
                    rows={4}
                    autoComplete="off"
                    placeholder={row && field.secret ? "unchanged" : undefined}
                    value={values[field.name] ?? ""}
                    onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
                  />
                ) : (
                  <Input
                    size="small"
                    type={field.secret ? "password" : "text"}
                    autoComplete={field.secret ? "new-password" : "off"}
                    placeholder={row && field.secret ? "unchanged" : field.defaultValue}
                    value={values[field.name] ?? ""}
                    onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
                  />
                )}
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
          {!!row?.used_by.length && (
            <Text size="xsmall" className="text-ui-fg-subtle">Used by {row.used_by.map((automation) => automation.name).join(", ")}</Text>
          )}
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Note</Label>
            <Input size="small" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          {row?.type === "s3" && (
            <div className="flex flex-col gap-y-2">
              <div>
                <Button size="small" variant="secondary" isLoading={check.isPending} onClick={() => check.mutate({ id: row.id, bucket })}>
                  Check saved connection
                </Button>
              </div>
              {check.data && (
                <Text size="small" role="status" className={check.data.connection.ok ? "text-ui-fg-subtle" : "text-ui-fg-error"}>
                  {check.data.connection.message}
                </Text>
              )}
              {check.error && <Text size="small" role="alert" className="text-ui-fg-error">{check.error.message}</Text>}
            </div>
          )}
        </Drawer.Body>
        <Drawer.Footer>
          <Button size="small" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button size="small" isLoading={save.isPending} disabled={!name.trim()} onClick={submit}>Save</Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}
