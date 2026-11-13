import { Button, Drawer, Input, Label, Select, Text, Textarea, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { sdk } from "../lib/sdk"
import { CronFields, browserTimezone } from "./cron-fields"

type TriggerType = "manual" | "event" | "webhook" | "cron"
type Mode = "simple" | "durable"

const TRIGGERS: { value: TriggerType; label: string }[] = [
  { value: "manual", label: "Manual – started by hand or from the API" },
  { value: "event", label: "Event – a Medusa event, such as order.placed" },
  { value: "webhook", label: "Webhook – an HTTP call to a secret URL" },
  { value: "cron", label: "Cron – on a schedule" },
]

const MODES: { value: Mode; label: string }[] = [
  { value: "simple", label: "Simple – runs in one step" },
  { value: "durable", label: "Durable – retries, timeouts, waiting, rollback" },
]

/** "New automation" button with its form. Opens the editor once created. */
export function CreateAutomation() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [trigger, setTrigger] = useState<TriggerType>("manual")
  const [event, setEvent] = useState("")
  const [cron, setCron] = useState("0 9 * * *")
  const [timezone, setTimezone] = useState(browserTimezone())
  const [mode, setMode] = useState<Mode>("simple")

  const reset = () => {
    setName("")
    setDescription("")
    setTrigger("manual")
    setEvent("")
    setMode("simple")
    setCron("0 9 * * *")
    setTimezone(browserTimezone())
  }

  const create = useMutation({
    mutationFn: () =>
      sdk.client.fetch<{ automation: { id: string } }>("/admin/automations", {
        method: "POST",
        body: {
          name: name.trim(),
          description: description.trim() || undefined,
          trigger_type: trigger,
          trigger_event: trigger === "event" ? event.trim() : undefined,
          trigger_cron: trigger === "cron" ? cron.trim() : undefined,
          trigger_timezone: trigger === "cron" ? timezone.trim() || undefined : undefined,
          execution_mode: mode,
        },
      }),
    onSuccess: ({ automation }) => {
      queryClient.invalidateQueries({ queryKey: ["automations"] })
      setOpen(false)
      reset()
      // the editor opens straight into edit mode
      navigate(`/automations/${automation.id}?edit=1`)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const missing = !name.trim() ? "Give it a name." : trigger === "event" && !event.trim() ? "Enter the event name." : trigger === "cron" && !cron.trim() ? "Enter a schedule." : null

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <Drawer.Trigger asChild>
        <Button size="small">New automation</Button>
      </Drawer.Trigger>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>New automation</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-4 overflow-y-auto">
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tag new orders" autoFocus />
          </div>
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Description (optional)</Label>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
          </div>
          <div className="flex flex-col gap-y-1">
            <Label size="small" weight="plus">Starts when</Label>
            <Select value={trigger} onValueChange={(v) => setTrigger(v as TriggerType)}>
              <Select.Trigger><Select.Value /></Select.Trigger>
              <Select.Content>
                {TRIGGERS.map((t) => (
                  <Select.Item key={t.value} value={t.value}>{t.label}</Select.Item>
                ))}
              </Select.Content>
            </Select>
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
            <Label size="small" weight="plus">Execution</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as Mode)}>
              <Select.Trigger><Select.Value /></Select.Trigger>
              <Select.Content>
                {MODES.map((m) => (
                  <Select.Item key={m.value} value={m.value}>{m.label}</Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
          <Text size="small" className="text-ui-fg-subtle">
            It is created inactive, with just a trigger node. You build the flow next.
          </Text>
        </Drawer.Body>
        <Drawer.Footer>
          {missing && <Text size="small" className="mr-auto text-ui-fg-subtle">{missing}</Text>}
          <Drawer.Close asChild>
            <Button size="small" variant="secondary">Cancel</Button>
          </Drawer.Close>
          <Button size="small" disabled={Boolean(missing) || create.isPending} isLoading={create.isPending} onClick={() => create.mutate()}>
            Create and edit
          </Button>
        </Drawer.Footer>
      </Drawer.Content>
    </Drawer>
  )
}
