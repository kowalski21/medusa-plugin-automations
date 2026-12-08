import { ChevronLeft } from "@medusajs/icons"
import { withAutomationQueryClient } from "../../../components/query-provider"
import { Badge, Button, Container, Heading, Input, Select, Switch, Table, Text, toast } from "@medusajs/ui"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { useToggleWorkflowHidden, useWorkflowCatalog } from "../../../lib/api"

const ALL = "__all__"

const CatalogPage = () => {
  const catalog = useWorkflowCatalog()
  const toggle = useToggleWorkflowHidden()
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState(ALL)
  const [limit, setLimit] = useState(60)

  const workflows = catalog.data?.workflows ?? []
  const categories = useMemo(
    () => [...new Set(workflows.map((w) => w.category ?? "other"))].sort(),
    [workflows]
  )
  const shown = workflows.filter(
    (w) =>
      (category === ALL || (w.category ?? "other") === category) &&
      (!query || `${w.id} ${w.label} ${w.summary ?? ""}`.toLowerCase().includes(query.toLowerCase()))
  )

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4">
        <Link to="/automations" aria-label="Back to automations" className="text-ui-fg-subtle" style={{ display: "flex" }}>
          <ChevronLeft />
        </Link>
        <div>
          <Heading>Workflow catalog</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            The workflows automations can run. Rename them, hide them from the palette, and change the input they accept.
          </Text>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 px-6 py-3">
        <div style={{ width: 260 }}>
          <Input size="small" placeholder="Search workflows" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div style={{ width: 180 }}>
          <Select size="small" value={category} onValueChange={setCategory}>
            <Select.Trigger><Select.Value /></Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>All categories</Select.Item>
              {categories.map((c) => <Select.Item key={c} value={c}>{c}</Select.Item>)}
            </Select.Content>
          </Select>
        </div>
        <Text size="small" className="text-ui-fg-subtle">
          {Math.min(limit, shown.length)} of {shown.length}{shown.length !== workflows.length ? ` (${workflows.length} in all)` : ""}
        </Text>
      </div>

      {catalog.isError && (
        <div className="px-6 py-4">
          <Text className="text-ui-fg-error">{(catalog.error as Error).message}</Text>
        </div>
      )}

      <Table>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Workflow</Table.HeaderCell>
            <Table.HeaderCell>Category</Table.HeaderCell>
            <Table.HeaderCell>Source</Table.HeaderCell>
            <Table.HeaderCell>Input</Table.HeaderCell>
            <Table.HeaderCell>In palette</Table.HeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {shown.slice(0, limit).map((w) => (
            <Table.Row key={w.id}>
              <Table.Cell>
                <Link to={`/automations/catalog/${encodeURIComponent(w.id)}`}>
                  <Text size="small" weight="plus" className="hover:underline">{w.label}</Text>
                </Link>
                <Text size="xsmall" className="text-ui-fg-subtle" style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace" }}>{w.id}</Text>
              </Table.Cell>
              <Table.Cell><Text size="small">{w.category ?? "other"}</Text></Table.Cell>
              <Table.Cell><Badge size="2xsmall">{w.source}</Badge></Table.Cell>
              <Table.Cell>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Badge size="2xsmall" color={w.typed ? "green" : "grey"}>{w.typed ? "typed" : "untyped"}</Badge>
                  {w.customized && <Badge size="2xsmall" color="blue">customized</Badge>}
                  {w.can_rollback && <Badge size="2xsmall" color="green">undoable</Badge>}
                </div>
              </Table.Cell>
              <Table.Cell>
                <Switch
                  checked={!w.hidden}
                  onCheckedChange={(visible) =>
                    toggle.mutate(
                      { id: w.id, hidden: !visible },
                      { onError: (e) => toast.error((e as Error).message) }
                    )
                  }
                />
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>

      {shown.length > limit && (
        <div className="px-6 py-3">
          <Button size="small" variant="secondary" onClick={() => setLimit((n) => n + 60)}>
            Show more
          </Button>
        </div>
      )}
    </Container>
  )
}

export default withAutomationQueryClient(CatalogPage)
