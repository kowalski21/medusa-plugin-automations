import { ChevronLeft } from "@medusajs/icons"
import { withAutomationQueryClient } from "../../../../components/query-provider"
import { Badge, Button, Container, Heading, Input, Label, Switch, Text, Textarea, toast } from "@medusajs/ui"
import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { SchemaEditor } from "../../../../components/catalog/schema-editor"
import {
  useResetWorkflowOverride,
  useSaveWorkflowOverride,
  useWorkflowDetail,
  type JsonSchema,
  type WorkflowDetail,
  type WorkflowOverride,
} from "../../../../lib/api"
import { sameSchema } from "../../../../lib/schema-edit"

const Section = ({ title, children }: { title?: string; children: React.ReactNode }) => (
  <div className="px-6 py-5" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
    {title && <Heading level="h2">{title}</Heading>}
    {children}
  </div>
)

/** The default label, as the catalog makes it from the id. */
const defaultLabel = (id: string) => id.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())

function Editor({ workflow }: { workflow: WorkflowDetail }) {
  const save = useSaveWorkflowOverride(workflow.id)
  const reset = useResetWorkflowOverride(workflow.id)

  const [label, setLabel] = useState(workflow.label)
  const [category, setCategory] = useState(workflow.category ?? "")
  const [description, setDescription] = useState(workflow.description ?? "")
  const [hidden, setHidden] = useState(workflow.hidden)
  const [input, setInput] = useState<JsonSchema | null>(workflow.input)
  const [output, setOutput] = useState<JsonSchema | null>(workflow.output)

  const discovered = workflow.discovered
  const shownDescription = workflow.description ?? ""

  // only what changed is sent; a value equal to what was discovered clears the override
  const changes: WorkflowOverride = {}
  if (label.trim() && label.trim() !== workflow.label) changes.label = label.trim() === defaultLabel(workflow.id) ? null : label.trim()
  if (category.trim() !== (workflow.category ?? "")) changes.category = category.trim() || null
  if (description !== shownDescription) changes.description = description.trim() || null
  if (hidden !== workflow.hidden) changes.hidden = hidden
  if (!sameSchema(input, workflow.input)) changes.input = sameSchema(input, discovered.input) ? null : input
  if (!sameSchema(output, workflow.output)) changes.output = sameSchema(output, discovered.output) ? null : output
  const dirty = Object.keys(changes).length > 0

  return (
    <>
      <Section title="Display">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Label size="small" weight="plus">Name in the palette</Label>
            <Input size="small" value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Label size="small" weight="plus">Category</Label>
            <Input size="small" value={category} placeholder="other" onChange={(e) => setCategory(e.target.value)} />
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <Label size="small" weight="plus">Description</Label>
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Switch checked={!hidden} onCheckedChange={(visible) => setHidden(!visible)} />
          <Text size="small">Show in the palette</Text>
          <Text size="xsmall" className="text-ui-fg-muted">
            Hiding only removes it from the palette; automations already using it keep running, and it can still be
            run by id.
          </Text>
        </label>
      </Section>

      <Section>
        <SchemaEditor
          title="Input"
          hint="What a node using this workflow can set. Saving an automation is refused when a node does not match."
          value={input}
          discovered={discovered.input}
          definitions={{ ...discovered.definitions, ...workflow.definitions }}
          onChange={setInput}
        />
      </Section>

      <Section>
        <SchemaEditor
          title="Output"
          hint="What the workflow returns. Used for suggestions in later nodes' expressions; it is not checked."
          value={output}
          discovered={discovered.output}
          definitions={{ ...discovered.definitions, ...workflow.definitions }}
          onChange={setOutput}
        />
      </Section>

      <Section title="Steps">
        {workflow.steps.length === 0 ? (
          <Text size="small" className="text-ui-fg-subtle">No steps found.</Text>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {workflow.steps.map((step) => (
              <Badge key={step.name} size="2xsmall" color={step.compensable ? "green" : "grey"}>
                {step.name}{step.compensable ? " · undoable" : ""}
              </Badge>
            ))}
          </div>
        )}
        {workflow.required_modules.length > 0 && (
          <Text size="xsmall" className="text-ui-fg-subtle">Needs modules: {workflow.required_modules.join(", ")}</Text>
        )}
      </Section>

      <div className="flex flex-wrap items-center gap-3 px-6 py-4" style={{ position: "sticky", bottom: 0, background: "var(--bg-base, #fff)" }}>
        <Button
          size="small"
          disabled={!dirty}
          isLoading={save.isPending}
          onClick={() =>
            save.mutate(changes, {
              onSuccess: () => toast.success("Saved"),
            })
          }
        >
          Save
        </Button>
        {workflow.customized && (
          <Button
            size="small"
            variant="secondary"
            isLoading={reset.isPending}
            onClick={() => {
              if (window.confirm("Go back to what was discovered? Your changes to this workflow are removed.")) {
                reset.mutate(undefined, { onSuccess: () => toast.success("Reset") })
              }
            }}
          >
            Reset everything
          </Button>
        )}
        {dirty && <Text size="small" className="text-ui-fg-subtle">Unsaved changes</Text>}
        {save.isError && (
          <Text size="small" className="text-ui-fg-error" style={{ wordBreak: "break-word", flexBasis: "100%" }}>
            {(save.error as Error).message}
          </Text>
        )}
        {reset.isError && <Text size="small" className="text-ui-fg-error">{(reset.error as Error).message}</Text>}
      </div>
    </>
  )
}

const CatalogDetailPage = () => {
  const { id = "" } = useParams()
  const detail = useWorkflowDetail(id)
  const workflow = detail.data?.workflow

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4">
        <Link to="/automations/catalog" aria-label="Back to the catalog" className="text-ui-fg-subtle" style={{ display: "flex" }}>
          <ChevronLeft />
        </Link>
        <div>
          <Heading>{workflow?.label ?? id}</Heading>
          <Text size="xsmall" className="text-ui-fg-subtle" style={{ fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace" }}>{id}</Text>
        </div>
        {workflow && (
          <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
            <Badge size="2xsmall">{workflow.source}</Badge>
            {workflow.customized && <Badge size="2xsmall" color="blue">customized</Badge>}
            {workflow.hidden && <Badge size="2xsmall" color="grey">hidden</Badge>}
          </div>
        )}
      </div>

      {detail.isLoading && <Section><Text className="text-ui-fg-subtle">Loading…</Text></Section>}
      {detail.isError && <Section><Text className="text-ui-fg-error">{(detail.error as Error).message}</Text></Section>}
      {/* a fresh editor after a save or reset (the override changed), not on every refetch */}
      {workflow && <Editor key={JSON.stringify(workflow.override)} workflow={workflow} />}
    </Container>
  )
}

export default withAutomationQueryClient(CatalogDetailPage)
