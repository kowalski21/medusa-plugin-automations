import { Button, Drawer, Text, toast } from "@medusajs/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { parseFile, toCreateBody, type AutomationFile } from "../lib/automation-file"
import { sdk } from "../lib/sdk"
import { TEMPLATES } from "../lib/templates"

/** Creates an automation from a file's contents and opens it. It starts inactive. */
function useCreateFromFile() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file: AutomationFile) =>
      sdk.client.fetch<{ automation: { id: string } }>("/admin/automations", {
        method: "POST",
        body: toCreateBody(file),
      }),
    onSuccess: ({ automation }) => {
      queryClient.invalidateQueries({ queryKey: ["automations"] })
      toast.success("Created. It is inactive until you activate it")
      navigate(`/automations/${automation.id}`)
    },
    onError: (error: Error) => toast.error(error.message),
  })
}

/** "Import": pick an exported automation file. */
export function ImportAutomation() {
  const input = useRef<HTMLInputElement>(null)
  const create = useCreateFromFile()

  const onFile = async (file: File | undefined) => {
    if (!file) return
    const parsed = parseFile(await file.text())
    if ("error" in parsed) {
      toast.error(parsed.error)
      return
    }
    create.mutate(parsed.file)
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          void onFile(event.target.files?.[0])
          event.target.value = ""
        }}
      />
      <Button size="small" variant="secondary" isLoading={create.isPending} onClick={() => input.current?.click()}>
        Import
      </Button>
    </>
  )
}

/** "Templates": starting points to create an automation from. */
export function TemplatePicker() {
  const [open, setOpen] = useState(false)
  const create = useCreateFromFile()

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <Drawer.Trigger asChild>
        <Button size="small" variant="secondary">Templates</Button>
      </Drawer.Trigger>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>Templates</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-3 overflow-y-auto">
          <Text size="small" className="text-ui-fg-subtle">
            Each one is created inactive, with a note on the canvas saying what to change.
          </Text>
          {TEMPLATES.map((template) => (
            <div
              key={template.id}
              className="flex items-start justify-between gap-x-4 rounded-lg border border-ui-border-base p-4"
            >
              <div className="flex flex-col gap-y-1">
                <Text size="small" weight="plus">{template.title}</Text>
                <Text size="small" className="text-ui-fg-subtle">{template.summary}</Text>
                <Text size="xsmall" className="text-ui-fg-muted">
                  {template.file.trigger_type}
                  {template.file.trigger_event ? ` · ${template.file.trigger_event}` : ""}
                  {template.file.trigger_cron ? ` · ${template.file.trigger_cron}` : ""} · {template.file.execution_mode}
                </Text>
              </div>
              <Button
                size="small"
                variant="secondary"
                disabled={create.isPending}
                onClick={() => create.mutate(template.file, { onSuccess: () => setOpen(false) })}
              >
                Use
              </Button>
            </div>
          ))}
        </Drawer.Body>
      </Drawer.Content>
    </Drawer>
  )
}
