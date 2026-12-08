import { Button, Drawer, Label, Select, Switch, Text, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { sdk } from "../lib/sdk"
import { type Automation } from "../lib/api"
import { triggersOf, type TriggerConfig } from "../../triggers"
import { AutomationPicker } from "./flow/automation-picker"
import { TriggersEditor, triggersForSave, triggersProblem } from "./triggers-editor"

type Mode = Automation["execution_mode"]

/** Activation and triggers of a saved automation: on/off, and every way it starts. */
export function TriggerSettings({ automation, disabled = false, onSaved }: {
  automation: Automation
  disabled?: boolean
  onSaved?: (automation: Automation) => void
}) {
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

  const save = useMutation({
    mutationFn: () =>
      sdk.client.fetch<{ automation: Automation }>(`/admin/automations/${automation.id}`, {
        method: "POST",
        body: {
          is_active: active,
          error_automation_id: handler,
          ...(mode !== automation.execution_mode ? { execution_mode: mode } : {}),
          // the schedule's next time is the server's to work out
          triggers: triggersForSave(triggers),
        },
      }),
    onSuccess: async ({ automation: saved }) => {
      await client.invalidateQueries({ queryKey: ["automation", automation.id] })
      await client.invalidateQueries({ queryKey: ["automations"] })
      onSaved?.(saved)
      toast.success("Saved")
      setOpen(false)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  const missing = triggersProblem(triggers)

  return (
    <Drawer open={open} onOpenChange={reload}>
      <Drawer.Trigger asChild>
        <Button size="small" variant="secondary" disabled={disabled} title={disabled ? "Save or discard graph changes before editing triggers." : undefined}>Trigger</Button>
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

          <TriggersEditor automation={automation} triggers={triggers} onChange={setTriggers} onClose={() => setOpen(false)} />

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
