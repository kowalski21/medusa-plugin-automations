import { credentialDefinition } from "../../../../credential-definitions"
import { withAutomationQueryClient } from "../../../components/query-provider"
import { CredentialDrawer } from "../../../components/credential-drawer"
import { ChevronLeft, PencilSquare, Plus, Trash } from "@medusajs/icons"
import { Badge, Button, Container, Heading, IconButton, Table, Text, toast, usePrompt } from "@medusajs/ui"
import { useState } from "react"
import { Link } from "react-router-dom"
import { CredentialRow, useCredentials, useDeleteCredential } from "../../../lib/api"

type Editing = CredentialRow | "new" | null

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
      description: used ? `${row.used_by.map((a) => a.name).join(", ")} use it. Select another credential in those automations after deleting it.` : "This cannot be undone.",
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
          <Text size="small" className="text-ui-fg-subtle">Logins for other services, stored encrypted. Reuse saved accounts across automations.</Text>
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
                <Table.Cell>{credentialDefinition(row.type).label}</Table.Cell>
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
      {editing && <CredentialDrawer key={editing === "new" ? "new" : editing.id} row={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </Container>
  )
}

export default withAutomationQueryClient(CredentialsPage)
