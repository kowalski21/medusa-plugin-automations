import { Button, Drawer, Input, Label, Select, Switch, Text, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { sdk } from "../lib/sdk"
import type { Automation } from "../lib/api"
import { CronFields, browserTimezone } from "./cron-fields"
import { AutomationPicker } from "./flow/automation-picker"

type Trigger = Automation["trigger_type"]
type Mode = Automation["execution_mode"]

/** Activation and trigger of a saved automation: on/off, event name, or schedule. */
export function TriggerSettings({ automation }: { automation: Automation }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(automation.is_active)
  const [trigger, setTrigger] = useState<Trigger>(automation.trigger_type)
  const [mode, setMode] = useState<Mode>(automation.execution_mode)
  const [handler, setHandler] = useState<string | null>(automation.error_automation_id ?? null)
  const [event, setEvent] = useState(automation.trigger_event ?? "")
  const [cron, setCron] = useState(automation.trigger_cron ?? "0 9 * * *")
  const [timezone, setTimezone] = useState(automation.trigger_cron ? automation.trigger_timezone ?? "UTC" : browserTimezone())

  const reload = (next: boolean) => {
    setOpen(next)
    if (next) {
      setActive(automation.is_active)
      setTrigger(automation.trigger_type)
      setMode(automation.execution_mode)
      setHandler(automation.error_automation_id ?? null)
      setEvent(automation.trigger_event ?? "")
      setCron(automation.trigger_cron ?? "0 9 * * *")
      setTimezone(automation.trigger_cron ? automation.trigger_timezone ?? "UTC" : browserTimezone())
    }
  }

  const save = useMutation({
    mutationFn: () =>
      sdk.client.fetch(`/admin/automations/${automation.id}`, {
        method: "POST",
        body: {
          is_active: active,
          error_automation_id: handler,
          ...(mode !== automation.execution_mode ? { execution_mode: mode } : {}),
          trigger_type: trigger,
          trigger_event: trigger === "event" ? event.trim() : null,
          trigger_cron: trigger === "cron" ? cron.trim() : null,
          trigger_timezone: trigger === "cron" ? timezone.trim() || null : null,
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

  const missing =
    trigger === "event" && !event.trim() ? "Enter the event name." : trigger === "cron" && !cron.trim() ? "Enter a schedule." : null

  return (
    <Drawer open={open} onOpenChange={reload}>
      <Drawer.Trigger asChild>
        <Button size="small" variant="secondary">Trigger</Button>
      </Drawer.Trigger>
      <Drawer.Content>
        <Drawer.Header><Drawer.Title>Trigger and activation</Drawer.Title></Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4 overflow-y-auto">
          <div className="flex items-center justify-between">
            <div>
              <Label size="small" weight="plus">Active</Label>
              <Text size="xsmall" className="text-ui-fg-subtle">Events, webhooks and schedules only start active automations.</Text>
            </div>
            <Switch checked={active} onCheckedChange={setActive} />
          </div>
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Starts when</Label>
            <Select value={trigger} onValueChange={(v) => setTrigger(v as Trigger)}>
              <Select.Trigger><Select.Value /></Select.Trigger>
              <Select.Content>
                <Select.Item value="manual">Manual</Select.Item>
                <Select.Item value="event">Event</Select.Item>
                <Select.Item value="webhook">Webhook</Select.Item>
                <Select.Item value="cron">Cron</Select.Item>
              </Select.Content>
            </Select>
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
          {trigger === "event" && (
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus">Event name</Label>
              <Input value={event} onChange={(e) => setEvent(e.target.value)} placeholder="order.placed" />
            </div>
          )}
          {trigger === "cron" && (
            <CronFields cron={cron} timezone={timezone} onChange={(v) => { setCron(v.cron); setTimezone(v.timezone) }} />
          )}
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
