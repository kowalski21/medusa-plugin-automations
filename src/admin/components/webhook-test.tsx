import { Button, Text, toast } from "@medusajs/ui"
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { sdk } from "../lib/sdk"
import {
  backendOrigin,
  triggerSample,
  useRunAutomation,
  useWebhookTest,
  useWebhookTestControl,
  type Automation,
} from "../lib/api"

const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"

function UrlLine({ label, url }: { label: string; url: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <Text size="xsmall" weight="plus">{label}</Text>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <code style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: MONO, fontSize: 11.5 }} title={url}>
          {url}
        </code>
        <Button
          size="small"
          variant="transparent"
          onClick={() => navigator.clipboard?.writeText(url).then(() => toast.success("Copied"), () => toast.error("Could not copy"))}
        >
          Copy
        </Button>
      </div>
    </div>
  )
}

const secondsLeft = (until: string | null) => (until ? Math.max(0, Math.ceil((new Date(until).getTime() - Date.now()) / 1000)) : 0)

/** The webhook's two URLs, and "listen for one call" to capture a real payload. */
export function WebhookTest({ automation, onClose }: { automation: Automation; onClose?: () => void }) {
  const client = useQueryClient()
  const status = useWebhookTest(automation.id, true)
  const { listen, stop } = useWebhookTestControl(automation.id)
  const run = useRunAutomation(automation.id)
  const [, tick] = useState(0)
  const state = status.data
  const sample = triggerSample(automation)

  // counts the seconds down while listening
  useEffect(() => {
    if (!state?.listening) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [state?.listening])

  const token = automation.webhook_token ?? "…"
  const base = `${backendOrigin()}/hooks/automations/${token}`
  const payload = state?.captured ? { body: state.captured.body, query: state.captured.query } : null

  const saveSample = async () => {
    if (!payload) return
    try {
      await sdk.client.fetch(`/admin/automations/${automation.id}`, {
        method: "POST",
        body: { metadata: { ...(automation.metadata ?? {}), trigger_sample: { data: payload, captured_at: state!.captured!.received_at } } },
      })
      await client.invalidateQueries({ queryKey: ["automation", automation.id] })
      toast.success("Saved as sample trigger data: Test run and the expression suggestions use it")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <UrlLine label="Production URL (POST, active automations only)" url={base} />
      <UrlLine label="Test URL (POST, only while listening)" url={`${backendOrigin()}/hooks/automations-test/${token}`} />

      {state?.listening ? (
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Text size="small">Listening… send one request to the test URL ({secondsLeft(state.expires_at)} s left)</Text>
          <Button size="small" variant="secondary" isLoading={stop.isPending} onClick={() => stop.mutate()}>Stop</Button>
        </div>
      ) : (
        <div>
          <Button size="small" variant="secondary" isLoading={listen.isPending} onClick={() => listen.mutate()}>
            {payload ? "Listen again" : "Listen for a test call"}
          </Button>
        </div>
      )}
      {(listen.isError || stop.isError) && (
        <Text size="xsmall" className="text-ui-fg-error">{((listen.error ?? stop.error) as Error).message}</Text>
      )}

      {payload && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <Text size="xsmall" className="text-ui-fg-subtle">
            Captured {new Date(state!.captured!.received_at).toLocaleTimeString()}. Nothing was run.
          </Text>
          <pre style={{ margin: 0, padding: 8, maxHeight: 180, overflow: "auto", fontFamily: MONO, fontSize: 11.5, background: "var(--bg-subtle, #fafafa)", borderRadius: 6 }}>
            {JSON.stringify(payload, null, 2)}
          </pre>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button size="small" variant="secondary" onClick={saveSample}>Use as sample data</Button>
            <Button
              size="small"
              variant="secondary"
              isLoading={run.isPending}
              onClick={() =>
                run.mutate(payload, {
                  onSuccess: ({ run: started }) => {
                    toast.success(`Test run ${started.status}`)
                    onClose?.()
                  },
                  onError: (error) => toast.error((error as Error).message),
                })
              }
            >
              Run with this
            </Button>
          </div>
        </div>
      )}
      {sample && !payload && (
        <Text size="xsmall" className="text-ui-fg-muted">
          Sample data saved{sample.captured_at ? ` from ${new Date(sample.captured_at).toLocaleString()}` : ""}.
        </Text>
      )}
      <Text size="xsmall" className="text-ui-fg-muted">
        The test URL keeps the first call it receives and then goes quiet. Headers are not kept. With several servers,
        listening needs a shared cache module (Redis).
      </Text>
    </div>
  )
}
