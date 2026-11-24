import { Button, Input, Label, Select, Text, Textarea } from "@medusajs/ui"
import { useState } from "react"
import { triggerSample, type Automation } from "../lib/api"
import { MAX_TRIGGERS, newTriggerId, triggersOf, type TriggerConfig } from "../../triggers"
import { eventFilterVerdict } from "../../triggers-runtime"
import { CronFields, browserTimezone } from "./cron-fields"
import { WebhookTest } from "./webhook-test"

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

/** What is missing before these triggers can be saved, or null. */
export function triggersProblem(triggers: TriggerConfig[]): string | null {
  if (triggers.some((t) => t.type === "event" && !t.event.trim())) return "Enter the event name."
  if (triggers.some((t) => t.type === "cron" && !t.cron.trim())) return "Enter a schedule."
  return null
}

/** Whether two lists start the automation in the same ways. The schedule's next time is the server's, so it is left out. */
export function sameTriggers(a: TriggerConfig[], b: TriggerConfig[]): boolean {
  const plain = (list: TriggerConfig[]) => JSON.stringify(list.map((t) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== "next_run_at"))))
  return plain(a) === plain(b)
}

/** The triggers as the update route takes them. */
export const triggersForSave = (triggers: TriggerConfig[]) =>
  triggers.map((t) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== "next_run_at")))

/** Every way the automation starts: events, schedules and a webhook, each one a card that can be changed or removed. */
export function TriggersEditor({ automation, triggers, onChange, onClose }: {
  automation: Automation
  triggers: TriggerConfig[]
  onChange: (triggers: TriggerConfig[]) => void
  onClose?: () => void
}) {
  const change = (id: string, patch: Partial<TriggerConfig>) =>
    onChange(triggers.map((t) => (t.id === id ? ({ ...t, ...patch } as TriggerConfig) : t)))
  const remove = (id: string) => onChange(triggers.filter((t) => t.id !== id))
  const add = (trigger: TriggerConfig) => onChange([...triggers, trigger])
  const hasWebhook = triggers.some((t) => t.type === "webhook")
  const full = triggers.length >= MAX_TRIGGERS
  const sample = triggerSample(automation)

  return (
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
                    <WebhookTest automation={automation} onClose={onClose} />
                  ) : (
                    <Text size="xsmall" className="text-ui-fg-subtle">Save to get the webhook's URLs and to try it with a real call.</Text>
                  )}
                </Card>
              )
            )}

            <div className="flex flex-wrap gap-2">
              <Button size="small" variant="secondary" disabled={full} onClick={() => add({ id: newTriggerId(), type: "event", event: "" })}>
                Add event
              </Button>
              <Button size="small" variant="secondary" disabled={full} onClick={() => add({ id: newTriggerId(), type: "cron", cron: "0 9 * * *", timezone: browserTimezone() })}>
                Add schedule
              </Button>
              <Button size="small" variant="secondary" disabled={full || hasWebhook} onClick={() => add({ id: newTriggerId(), type: "webhook" })}>
                Add webhook
              </Button>
            </div>
          </div>
  )
}
