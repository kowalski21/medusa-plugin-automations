import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { resumeWaitingRun, deliverPendingResumes } from "../../src/durable/resume"
import { cancelRun } from "../../src/durable/cancel"
import { resumeDueWaits } from "../../src/durable/maintenance"
import { startAutomationRun } from "../../src/durable/dispatch"
import { durableStepName, durableWorkflowName } from "../../src/durable/compile"
import { seal, unseal } from "../../src/durable/execution-data"
import { runAutomationNode } from "../../src/nodes/builtin/run-automation"
import { registerNode } from "../../src/nodes"
import Redis from "ioredis"
import { sendDueReminders } from "../../src/durable/reminders"
import { dispatchPendingRuns } from "../../src/durable/dispatch"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(120_000)
const trigger = { id: "t", name: "Trigger", type: "trigger" }
const plain = { nodes: [trigger], connections: [] }
async function waitFor(check: () => Promise<any>, ms = 15_000): Promise<any> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("Timed out waiting for execution")
}
const waitGraph = {
  nodes: [trigger, { id: "w", name: "Wait", type: "wait", parameters: { seconds: 3600 } },
    { id: "s", name: "Length", type: "set", parameters: { values: { length: "={{ $json.text.length }}" } } }],
  connections: [{ source: "t", target: "w" }, { source: "w", target: "s" }],
}
registerNode({
  type: "test_cancellable_child", label: "Slow child",
  execute: ({ signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ output: "done" }), 10_000)
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")) }, { once: true })
  }),
})

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const create = async (graph = plain, mode = "durable") =>
      (await api.post("/admin/automations", { name: "Reliability", graph, execution_mode: mode }, adminHeaders)).data.automation
    const engineContainer = (engine: any) => ({ resolve: (key: string) => key === Modules.WORKFLOW_ENGINE ? engine : getContainer().resolve(key) }) as any
    const parked = async () => {
      const automation = await create(waitGraph)
      const stepId = durableStepName(durableWorkflowName(automation.id, 1), "w")
      const input = { text: "x".repeat(60_000), token: "private-token" }
      const run = await service().createAutomationRuns({
        automation_id: automation.id, version: 1, execution_mode: "durable", status: "waiting",
        trigger: { type: "manual", data: {} }, wait_step_id: stepId, waiting_until: new Date(0),
        wait_checkpoint: seal(getContainer(), { stepId, input }),
        node_runs: { items: [{ node_id: "w", node_name: "Wait", node_type: "wait", status: "waiting", input: "[truncated: 60000 characters]", started_at: "", finished_at: "" }] },
      })
      return { run, input, stepId, automation }
    }
    beforeEach(async () => { await createAdminUser(getContainer()) })
    afterEach(() => jest.restoreAllMocks())

    it("never reuses a version after failed activation", async () => {
      const automation = await create()
      const graphA = { nodes: [trigger, { id: "a", name: "A", type: "set", parameters: { values: { value: "A" } } }], connections: [{ source: "t", target: "a" }] }
      const graphB = { ...graphA, nodes: [trigger, { ...graphA.nodes[1], parameters: { values: { value: "B" } } }] }
      const redis = new Redis(process.env.REDIS_URL!)
      const missing = "automations:instance:reliability-unavailable"
      let failed: any
      try {
        await redis.set(missing, "1", "EX", 30)
        failed = await api.post(`/admin/automations/${automation.id}`, { graph: graphA }, { ...adminHeaders, validateStatus: () => true })
      } finally {
        await redis.del(missing)
        redis.disconnect()
      }
      expect(failed.status).toBeGreaterThanOrEqual(400)
      const saved = (await api.post(`/admin/automations/${automation.id}`, { graph: graphB }, adminHeaders)).data.automation
      expect(saved.version).toBe(3)
      expect((await service().listAutomationVersions({ automation_id: automation.id })).length).toBe(3)
      const started = await startAutomationRun({ container: getContainer(), automationId: automation.id, trigger: { type: "manual", data: {} } })
      const finished = await waitFor(async () => { const run = await service().retrieveAutomationRun(started.run_id); return run.status === "success" && run })
      expect(finished.node_runs.items.at(-1).output).toEqual({ value: "B" })
    })

    it("allocates concurrent versions uniquely and rejects a stale graph update", async () => {
      const automation = await create()
      const versions = await Promise.all(Array.from({ length: 4 }, () => service().reserveVersion(automation.id, plain)))
      expect(versions.sort()).toEqual([2, 3, 4, 5])
      await service().updateAutomationIfUnchanged(automation.id, automation.updated_at, { version: 2 }, 1)
      await expect(service().updateAutomationIfUnchanged(automation.id, automation.updated_at, { version: 3 }, 1)).rejects.toThrow(/changed while saving/)
    })

    it("accepts only one concurrent decision and preserves the complete checkpoint", async () => {
      const { run, input } = await parked()
      const responses: any[] = []
      const container = engineContainer({ setStepSuccess: async (args: any) => { responses.push(args) } })
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
        resumeWaitingRun(container, run, (value) => ({ output: { value, decision: i }, branch: "approved" }))
      ))
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(responses).toHaveLength(1)
      expect(responses[0].stepResponse.toJSON().output.output.value).toEqual(input)
      expect((await service().retrieveAutomationRun(run.id)).resume_command).toBeNull()
    })

    it("keeps an accepted decision across engine failure and retries its original value", async () => {
      const { run, input } = await parked()
      const container = engineContainer({ setStepSuccess: async () => { throw new Error("engine unavailable") } })
      expect(await resumeWaitingRun(container, run, (value) => ({ output: value, branch: "approved" }))).toBe(true)
      const pending = await service().retrieveAutomationRun(run.id)
      expect(pending.status).toBe("running")
      expect(unseal<any>(getContainer(), pending.resume_command).output).toEqual(input)
      expect(await resumeWaitingRun(container, run, { branch: "rejected" })).toBe(false)
      await service().updateAutomationRuns({ id: run.id, resume_retry_at: new Date(0) })
      const responses: any[] = []
      await deliverPendingResumes(engineContainer({ setStepSuccess: async (args: any) => { responses.push(args) } }))
      expect(responses[0].stepResponse.toJSON().output.output).toEqual(input)
      expect((await service().retrieveAutomationRun(run.id)).resume_command).toBeNull()
    })

    it("does not let stale waits or failed deliveries undo cancellation", async () => {
      const { run } = await parked()
      const container = engineContainer({ setStepSuccess: async () => { throw new Error("offline") } })
      expect(await resumeWaitingRun(container, { ...run, wait_step_id: "old-step" })).toBe(false)
      await Promise.all([resumeWaitingRun(container, run), cancelRun(container, run.id)])
      expect((await service().retrieveAutomationRun(run.id)).status).toBe("canceled")
      expect(await resumeWaitingRun(container, run)).toBe(false)
    })

    it("passes a large value through a real engine wait without using the truncated log", async () => {
      const automation = await create(waitGraph)
      const started = await startAutomationRun({ container: getContainer(), automationId: automation.id, trigger: { type: "manual", data: { text: "x".repeat(60_000) } } })
      const waiting = await waitFor(async () => { const run = await service().retrieveAutomationRun(started.run_id); return run.status === "waiting" && run })
      expect(waiting.status).toBe("waiting")
      expect(waiting.node_runs.items.at(-1).input).toContain("[truncated:")
      await service().updateAutomationRuns({ id: waiting.id, waiting_until: new Date(0) })
      await resumeDueWaits(getContainer())
      const finished = await waitFor(async () => { const run = await service().retrieveAutomationRun(waiting.id); return run.status === "success" && run })
      expect(finished.status).toBe("success")
      expect(finished.node_runs.items.at(-1).output).toEqual({ length: 60_000 })
    })

    it("reserves one child run under concurrent starts and reuses it on parent retry", async () => {
      const child = await create(plain, "simple")
      const parent = await create()
      const prepared = await Promise.all(Array.from({ length: 8 }, () => service().prepareRun(child.id, { type: "automation", data: {} }, "concurrent-child")))
      expect(new Set(prepared.map((r: any) => r.id)).size).toBe(1)
      const parentRun = await service().createAutomationRuns({ automation_id: parent.id, trigger: { type: "manual", data: {} }, node_runs: { items: [] } })
      const args: any = {
        parameters: { automation_id: child.id }, input: {}, trigger: { type: "manual", data: {} },
        automation: parent, run_id: parentRun.id, container: getContainer(),
        durable: { run_id: parentRun.id, node_id: "child", attempt: 1 },
      }
      await runAutomationNode.execute(args)
      await runAutomationNode.execute({ ...args, durable: { ...args.durable, attempt: 2 } })
      expect((await service().listAutomationRuns({ start_key: `${parentRun.id}:child:0` })).length).toBe(1)
      const each = { ...args, parameters: { automation_id: child.id, for_each: true, items: [1, 2, 3], concurrency: 2 }, durable: { ...args.durable, node_id: "each" } }
      expect((await runAutomationNode.execute(each)).output).toEqual([1, 2, 3])
      expect((await runAutomationNode.execute({ ...each, durable: { ...each.durable, attempt: 2 } })).output).toEqual([1, 2, 3])
      const children = await service().listAutomationRuns({ automation_id: child.id })
      expect(children.filter((run: any) => run.start_key?.startsWith(`${parentRun.id}:each:`))).toHaveLength(3)
    })

    it("recovers a persisted child start after interruption before dispatch", async () => {
      const child = await create(plain, "simple")
      const run = await service().prepareRun(child.id, { type: "manual", data: { value: 1 } }, "interrupted-start")
      await dispatchPendingRuns(getContainer())
      const done = await waitFor(async () => { const current = await service().retrieveAutomationRun(run.id); return current.status === "success" && current })
      expect(done.node_runs.items).toHaveLength(1)
      expect(done.start_pending).toBe(false)
      expect((await service().listAutomationRuns({ start_key: "interrupted-start" })).length).toBe(1)
    })

    it("acknowledges a delivered decision after losing the engine response", async () => {
      const automation = await create(waitGraph)
      const started = await startAutomationRun({ container: getContainer(), automationId: automation.id, trigger: { type: "manual", data: { text: "complete" } } })
      const run = await waitFor(async () => { const current = await service().retrieveAutomationRun(started.run_id); return current.status === "waiting" && current })
      const engine: any = getContainer().resolve(Modules.WORKFLOW_ENGINE)
      const container = engineContainer({
        getRunningTransaction: (...args: any[]) => engine.getRunningTransaction(...args),
        setStepSuccess: async (args: any) => { await engine.setStepSuccess(args); throw new Error("response lost") },
      })
      expect(await resumeWaitingRun(container, run)).toBe(true)
      await waitFor(async () => (await service().retrieveAutomationRun(run.id)).status === "success")
      expect((await service().retrieveAutomationRun(run.id)).resume_command).toBeTruthy()
      await service().updateAutomationRuns({ id: run.id, resume_retry_at: new Date(0) })
      expect(await deliverPendingResumes(getContainer())).toBe(1)
      expect((await service().retrieveAutomationRun(run.id)).resume_command).toBeNull()
    })

    it("claims an approval reminder once across concurrent maintenance calls", async () => {
      const { run } = await parked()
      const items = run.node_runs.items
      items[0].pending = { kind: "approval", title: "Decide", remind_at: new Date(0).toISOString() }
      await service().updateAutomationRuns({ id: run.id, node_runs: { items }, reminder_at: new Date(0) })
      const events: any[] = []
      const container = { resolve: (key: string) => key === Modules.EVENT_BUS ? { emit: async (event: any) => { events.push(event) } } : getContainer().resolve(key) } as any
      const counts = await Promise.all([sendDueReminders(container), sendDueReminders(container)])
      expect(counts.reduce((a, b) => a + b, 0)).toBe(1)
      expect(events).toHaveLength(1)
    })

    it("applies timeout to simple children and cancels the child", async () => {
      const child = await create({ nodes: [trigger, { id: "s", name: "Slow", type: "test_cancellable_child" }], connections: [{ source: "t", target: "s" }] }, "simple")
      const parent = await create()
      const before = Date.now()
      await expect(runAutomationNode.execute({ parameters: { automation_id: child.id, timeout_seconds: 1 }, input: {}, trigger: { type: "manual", data: {} }, automation: parent, container: getContainer() })).rejects.toThrow(/after 1 s/)
      expect(Date.now() - before).toBeLessThan(5000)
      expect((await service().listAutomationRuns({ automation_id: child.id }))[0].status).toBe("canceled")
      // Let the interpreter observe cancellation before the fixture database is reset.
      await new Promise((resolve) => setTimeout(resolve, 1200))
    })

    it("serializes deletion against a concurrent run reservation", async () => {
      const automation = await create()
      const outcomes = await Promise.allSettled([
        service().prepareRun(automation.id, { type: "manual", data: {} }),
        service().deleteIdleAutomation(automation.id),
      ])
      expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1)
      if (outcomes[0].status === "fulfilled") {
        expect((await service().retrieveAutomation(outcomes[0].value.automation_id)).id).toBe(automation.id)
      } else {
        expect(await service().listAutomationRuns({ automation_id: automation.id })).toHaveLength(0)
      }
    })

    it("blocks deletion while a run is active", async () => {
      const { automation, run } = await parked()
      await expect(service().deleteIdleAutomation(automation.id)).rejects.toThrow(/active runs/)
      await service().updateAutomationRuns({ id: run.id, status: "success" })
      await service().deleteIdleAutomation(automation.id)
      await expect(service().prepareRun(automation.id, { type: "manual", data: {} })).rejects.toThrow(/not found/)
    })
  },
})
