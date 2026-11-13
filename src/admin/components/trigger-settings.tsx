import { Button, Drawer, Input, Label, Select, Switch, Text, Textarea, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { sdk } from "../lib/sdk"
import { triggerSample, type Automation } from "../lib/api"
import { MAX_TRIGGERS, newTriggerId, triggersOf, type TriggerConfig } from "../../triggers"
import { eventFilterVerdict } from "../../triggers-runtime"
import { CronFields, browserTimezone } from "./cron-fields"
import { AutomationPicker } from "./flow/automation-picker"
import { WebhookTest } from "./webhook-test"

type Mode = Automation["execution_mode"]

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"

/** Tries an event filter against sample event data, as the server will. */
function FilterTest({ filter, event, sample }: { filter: string; event: string; sample: string }) {
  const [text, setText] = useState(sample)
  let verdict: { pass: boolean; error?: string } | { parse: string } | null = null
  if (filter.trim()) {
    try {
      verdict = eventFilterVerdict(filter, { name: event, data: JSON.parse(text || "{}") })
    } catch (error) {
      verdict = { parse: (error as Error).message }
    }
  }
  return (
    <div className="flex flex-col gap-y-1">
      <Textarea rows={4} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder='{ "total": 250 }' style={{ fontFamily: MONO, fontSize: 12 }} />
      {verdict && (
        <Text size="xsmall" className={"parse" in verdict || verdict.error ? "text-ui-fg-error" : verdict.pass ? "text-ui-fg-interactive" : "text-ui-fg-subtle"}>
          {"parse" in verdict
            ? `The sample is not valid JSON: ${verdict.parse}`
            : verdict.error
              ? `The filter fails on this data: ${verdict.error}`
              : verdict.pass
                ? "This event would start the automation."
                : "This event would not start the automation."}
        </Text>
      )}
    </div>
  )
}

const Card = ({ title, onRemove, children }: { title: string; onRemove: () => void; children: React.ReactNode }) => (
  <div className="flex flex-col gap-y-3 rounded-lg border border-ui-border-base p-3">
    <div className="flex items-center justify-between">
      <Text size="small" weight="plus">{title}</Text>
      <button type="button" onClick={onRemove} className="text-ui-fg-subtle" style={{ fontSize: 12, cursor: "pointer" }}>Remove</button>
    </div>
    {children}
  </div>
)

/** Activation and triggers of a saved automation: on/off, and every way it starts. */
export function TriggerSettings({ automation }: { automation: Automation }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(automation.is_active)
  const [triggers, setTriggers] = useState<TriggerConfig[]>(() => triggersOf(automation))
  const [mode, setMode] = useState<Mode>(automation.execution_mode)
  const [handler, setHandler] = useState<string | null>(automation.error_automation_id ?? null)

  const reload = (next: boolean) => {
    setOpen(next)
    if (next) {
      setActive(automation.is_active)
      setTriggers(triggersOf(automation))
      setMode(automation.execution_mode)
      setHandler(automation.error_automation_id ?? null)
    }
  }

  const change = (id: string, patch: Partial<TriggerConfig>) =>
    setTriggers((list) => list.map((t) => (t.id === id ? ({ ...t, ...patch } as TriggerConfig) : t)))
  const remove = (id: string) => setTriggers((list) => list.filter((t) => t.id !== id))
  const hasWebhook = triggers.some((t) => t.type === "webhook")
  const full = triggers.length >= MAX_TRIGGERS

  const save = useMutation({
    mutationFn: () =>
      sdk.client.fetch(`/admin/automations/${automation.id}`, {
        method: "POST",
        body: {
          is_active: active,
          error_automation_id: handler,
          ...(mode !== automation.execution_mode ? { execution_mode: mode } : {}),
          // the schedule's next time is the server's to work out
          triggers: triggers.map(({ id, ...t }) => ({ id, ...Object.fromEntries(Object.entries(t).filter(([k]) => k !== "next_run_at")) })),
        },
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["automation", automation.id] })
      await client.invalidateQueries({ queryKey: ["automations"] })
      toast.success("Saved")
      setOpen(false)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const missing = triggers.some((t) => t.type === "event" && !t.event.trim())
    ? "Enter the event name."
    : triggers.some((t) => t.type === "cron" && !t.cron.trim())
      ? "Enter a schedule."
      : null
  const sample = triggerSample(automation)

  return (
    <Drawer open={open} onOpenChange={reload}>
      <Drawer.Trigger asChild>
        <Button size="small" variant="secondary">Trigger</Button>
      </Drawer.Trigger>
      <Drawer.Content>
        <Drawer.Header><Drawer.Title>Triggers and activation</Drawer.Title></Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4 overflow-y-auto">
          <div className="flex items-center justify-between">
            <div>
              <Label size="small" weight="plus">Active</Label>
              <Text size="xsmall" className="text-ui-fg-subtle">Events, webhooks and schedules only start active automations.</Text>
            </div>
            <Switch checked={active} onCheckedChange={setActive} />
          </div>

          <div className="flex flex-col gap-y-3">
            <div>
              <Label size="small" weight="plus">Starts when</Label>
              <Text size="xsmall" className="text-ui-fg-subtle">
                Any of these starts it. Running it by hand (Test run) always works, so with none it is manual only.
              </Text>
            </div>

            {triggers.map((trigger) =>
              trigger.type === "event" ? (
                <Card key={trigger.id} title="Event" onRemove={() => remove(trigger.id)}>
                  <div className="flex flex-col gap-y-1">
                    <Label size="small">Event name</Label>
                    <Input value={trigger.event} onChange={(e) => change(trigger.id, { event: e.target.value })} placeholder="order.placed" />
                  </div>
                  <div className="flex flex-col gap-y-1">
                    <Label size="small">Only when (optional)</Label>
                    <Input
                      value={trigger.filter ?? ""}
                      onChange={(e) => change(trigger.id, { filter: e.target.value })}
                      placeholder="$json.total > 100"
                      style={{ fontFamily: MONO, fontSize: 12 }}
                    />
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      A condition on the event: <code>$json</code> is its data, <code>$trigger.name</code> its name. When it is
                      false the event is ignored and no run is made.
                    </Text>
                  </div>
                  {trigger.filter?.trim() ? (
                    <details>
                      <summary className="cursor-pointer text-ui-fg-subtle" style={{ fontSize: 12 }}>Try the filter on sample data</summary>
                      <div style={{ marginTop: 6 }}>
                        <FilterTest filter={trigger.filter} event={trigger.event} sample={sample ? JSON.stringify(sample.data, null, 2) : "{}"} />
                      </div>
                    </details>
                  ) : null}
                </Card>
              ) : trigger.type === "cron" ? (
                <Card key={trigger.id} title="Schedule" onRemove={() => remove(trigger.id)}>
                  <CronFields
                    cron={trigger.cron}
                    timezone={trigger.timezone ?? "UTC"}
                    onChange={(v) => change(trigger.id, { cron: v.cron, timezone: v.timezone })}
                  />
                </Card>
              ) : (
                <Card key={trigger.id} title="Webhook" onRemove={() => remove(trigger.id)}>
                  <div className="flex flex-col gap-y-1" style={{ marginBottom: 8 }}>
                    <Label size="small" weight="plus">Answer to the caller</Label>
                    <Select value={trigger.respond ?? "immediately"} onValueChange={(v) => change(trigger.id, { respond: v as "immediately" | "from_node" })}>
                      <Select.Trigger><Select.Value /></Select.Trigger>
                      <Select.Content>
                        <Select.Item value="immediately">At once, with the run id</Select.Item>
                        <Select.Item value="from_node">From a Respond to webhook node</Select.Item>
                      </Select.Content>
                    </Select>
                    {trigger.respond === "from_node" && (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        The caller waits for the node (up to 30 seconds) and gets its status, headers and body. Add a Respond to webhook node to the flow.
                      </Text>
                    )}
                  </div>
                  {triggersOf(automation).some((t) => t.type === "webhook") ? (
                    <WebhookTest automation={automation} onClose={() => setOpen(false)} />
                  ) : (
                    <Text size="xsmall" className="text-ui-fg-subtle">Save to get the webhook's URLs and to try it with a real call.</Text>
                  )}
                </Card>
              )
            )}

            <div className="flex flex-wrap gap-2">
              <Button size="small" variant="secondary" disabled={full} onClick={() => setTriggers((l) => [...l, { id: newTriggerId(), type: "event", event: "" }])}>
                Add event
              </Button>
              <Button size="small" variant="secondary" disabled={full} onClick={() => setTriggers((l) => [...l, { id: newTriggerId(), type: "cron", cron: "0 9 * * *", timezone: browserTimezone() }])}>
                Add schedule
              </Button>
              <Button size="small" variant="secondary" disabled={full || hasWebhook} onClick={() => setTriggers((l) => [...l, { id: newTriggerId(), type: "webhook" }])}>
                Add webhook
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Execution</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as Mode)}>
              <Select.Trigger><Select.Value /></Select.Trigger>
              <Select.Content>
                <Select.Item value="simple">Simple – runs in one step</Select.Item>
                <Select.Item value="durable">Durable – retries, timeouts, waiting, rollback</Select.Item>
              </Select.Content>
            </Select>
            {mode !== automation.execution_mode && (
              <Text size="xsmall" className="text-ui-fg-subtle">
                Saving makes a new version{mode === "simple" ? ". Durable-only nodes such as Wait must be removed first" : ""}.
              </Text>
            )}
          </div>
          <div className="flex flex-col gap-y-1">
            <div className="flex items-center justify-between">
              <Label size="small" weight="plus">When this fails</Label>
              {handler && (
                <button type="button" onClick={() => setHandler(null)} className="text-ui-fg-subtle" style={{ fontSize: 12, cursor: "pointer" }}>
                  Remove
                </button>
              )}
            </div>
            <AutomationPicker value={handler ?? undefined} excludeId={automation.id} onChange={setHandler} />
            <Text size="xsmall" className="text-ui-fg-subtle">
              Runs this automation when a run fails. It gets the error, the failed run and the node that failed as its trigger data.
            </Text>
          </div>
        </Drawer.Body>
        <Drawer.Footer>
          {missing && <Text size="small" className="mr-auto text-ui-fg-subtle">{missing}</Text>}
          <Drawer.Close asChild><Button size="small" variant="secondary">Cancel</Button></Drawer.Close>
          <Button size="small" disabled={Boolean(missing) || save.isPending} isLoading={save.isPending} onClick={() => save.mutate()}>Save</Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}
