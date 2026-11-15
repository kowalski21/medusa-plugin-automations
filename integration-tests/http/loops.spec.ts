import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { AUTOMATION_MODULE } from "../../src/types"
import { Modules } from "@medusajs/framework/utils"
import { encryptValues } from "../../src/credentials"
import { registerNode } from "../../src/nodes"
import { startAutomationRun, dispatchPendingRuns, dispatchPreparedRun } from "../../src/durable/dispatch"
import { advanceDueLoops } from "../../src/durable/loops"
import { resumeDueWaits } from "../../src/durable/maintenance"
import { resumeWaitingRun } from "../../src/durable/resume"
import { cancelRun } from "../../src/durable/cancel"
import { unseal } from "../../src/durable/execution-data"
import { compileActiveVersions } from "../../src/durable/registry"
import { durableWorkflowName, unregisterDurableVersion } from "../../src/durable/compile"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(120_000)
const seen: unknown[] = []
const attempts = new Map<string, number>()
registerNode({ type: "test_loop_echo", label: "Effect", execute: ({ input }) => { seen.push(input); return { output: input } } })
registerNode({ type: "test_loop_retry", label: "Retry", execute: ({ input, durable }) => {
  const key = durable!.run_id
  const count = (attempts.get(key) ?? 0) + 1
  attempts.set(key, count)
  if (count === 1) throw new Error("temporary failure")
  seen.push(input)
  return { output: input }
} })
registerNode({ type: "test_loop_fail", label: "Fail", execute: ({ input }) => { if (input === 2) throw new Error("bad item"); seen.push(input); return { output: input } } })

registerNode({ type: "test_loop_slow", label: "Slow", execute: async ({ input }) => {
  await new Promise((resolve) => setTimeout(resolve, 500))
  seen.push(input)
  return { output: input }
} })

const graph = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    { id: "l", name: "Each", type: "loop", parameters: { items: "={{ $json.items }}" } },
    { id: "b", name: "Body", type: "test_loop_echo" },
    { id: "e", name: "End", type: "loop_end" },
    { id: "a", name: "After", type: "set", parameters: { values: { results: "={{ $json }}" } } },
  ],
  connections: [{ source: "t", target: "l" }, { source: "l", target: "b", output: "loop" }, { source: "b", target: "e" }, { source: "l", target: "a", output: "done" }],
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const service = () => getContainer().resolve(AUTOMATION_MODULE) as any
    const create = async (g: any = graph) => (await api.post("/admin/automations", { name: "Durable loop", execution_mode: "durable", graph: g }, adminHeaders)).data.automation
    const start = async (id: string, items: unknown[]) => startAutomationRun({ container: getContainer(), automationId: id, trigger: { type: "manual", data: { items } } })
    const tick = async (parentId: string) => {
      const loops = await service().listAutomationLoops({ parent_run_id: parentId, status: "active" })
      for (const loop of loops) await service().updateAutomationLoops({ id: loop.id, next_check_at: new Date(0) })
      await advanceDueLoops(getContainer())
      await dispatchPendingRuns(getContainer())
      await resumeDueWaits(getContainer())
    }
    const until = async (check: () => Promise<any>, pump?: () => Promise<void>, timeout = 20_000): Promise<any> => {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        if (pump) await pump()
        const value = await check()
        if (value) return value
        await sleep(100)
      }
      throw new Error("Timed out waiting for loop progress")
    }
    const finished = (id: string, status = "success") => until(async () => { const run = await service().retrieveAutomationRun(id); return run.status === status && run }, () => tick(id))
    const children = async (parentId: string) => {
      const [loop] = await service().listAutomationLoops({ parent_run_id: parentId })
      return loop ? service().listAutomationRuns({ loop_id: loop.id }, { order: { iteration: "ASC" } }) : []
    }
    beforeEach(async () => { seen.length = 0; attempts.clear(); await createAdminUser(getContainer()) })

    it("runs a bounded body sequentially and collects ordered, complete results", async () => {
      const automation = await create()
      const started = await start(automation.id, [1, 2, 3])
      const run = await finished(started.run_id)
      expect(seen).toEqual([1, 2, 3])
      expect(unseal<any>(getContainer(), run.result_data).output).toEqual({ results: [1, 2, 3] })
      expect(run.node_runs.items.map((n: any) => n.node_id)).toEqual(["t", "l", "a"])
      expect(run.node_runs.items[1].loop).toMatchObject({ total: 3, completed: 3, active_child_id: null })
      const history = (await api.get(`/admin/automations/${automation.id}/runs/${run.id}/loops/${run.node_runs.items[1].loop.id}/iterations`, adminHeaders)).data.iterations
      expect(history.map((entry: any) => entry.iteration)).toEqual([0, 1, 2])
      expect(history[0].input_data).toBeUndefined()
      expect(history[0].result_data).toBeUndefined()
      const publicRun = (await api.get(`/admin/automations/${automation.id}/runs/${run.id}`, adminHeaders)).data.run
      expect(publicRun.result_data).toBeUndefined()
      expect(publicRun.wait_checkpoint).toBeUndefined()
      expect(publicRun.redaction_data).toBeUndefined()
      expect(publicRun.status).toBe("success")
      const iterations = await children(run.id)
      expect(iterations.map((r: any) => r.iteration)).toEqual([0, 1, 2])
      expect(iterations.every((r: any) => r.scope_id === "l" && r.status === "success")).toBe(true)
    })

    it("returns collected results when the loop is the final parent node", async () => {
      const g = { nodes: graph.nodes.filter((n) => n.id !== "a"), connections: graph.connections.filter((c) => c.target !== "a") }
      const automation = await create(g)
      const run = await finished((await start(automation.id, [1, 2])).run_id)
      expect(unseal<any>(getContainer(), run.result_data).output).toEqual([1, 2])
    })

    it("completes empty lists without starting a child", async () => {
      const automation = await create()
      const run = await finished((await start(automation.id, [])).run_id)
      expect(await children(run.id)).toHaveLength(0)
      expect(unseal<any>(getContainer(), run.result_data).output).toEqual({ results: [] })
    })

    it("freezes batches and exposes isolated iteration context", async () => {
      const g = structuredClone(graph) as any
      g.nodes.find((n: any) => n.id === "l").parameters.batch_size = 2
      g.nodes.find((n: any) => n.id === "b").type = "set"
      g.nodes.find((n: any) => n.id === "b").parameters = { values: { batch: "={{ $json }}", index: "={{ $loop.index }}", total: "={{ $loop.total }}" } }
      const automation = await create(g)
      const run = await finished((await start(automation.id, [1, 2, 3])).run_id)
      expect(unseal<any>(getContainer(), run.result_data).output.results).toEqual([{ batch: [1, 2], index: 0, total: 2 }, { batch: [3], index: 1, total: 2 }])
    })

    it("retains results larger than the display log", async () => {
      const automation = await create()
      const value = { text: "x".repeat(60_000) }
      const run = await finished((await start(automation.id, [value])).run_id)
      expect(unseal<any>(getContainer(), run.result_data).output.results).toEqual([value])
      const [child] = await children(run.id)
      expect(child.node_runs.items.at(-1).output).toContain("[truncated:")
      expect(run.node_runs.items[1].output).toEqual([expect.stringContaining("[truncated:")])
    })

    it("keeps credentials out of iteration logs while preserving complete results", async () => {
      const previous = process.env.JWT_SECRET
      process.env.JWT_SECRET = "supersecret"
      try {
      const secret = "loop-private-token-12345"
      await service().createAutomationCredentials({ name: "LoopSecret", type: "custom", data: encryptValues({ token: secret }, { JWT_SECRET: "supersecret" }), allowed_hosts: [] })
      const g = structuredClone(graph) as any
      g.nodes.find((n: any) => n.id === "l").parameters.items = "={{ [$credentials.LoopSecret.token] }}"
      const automation = await create(g)
      const run = await finished((await start(automation.id, [])).run_id)
      expect(unseal<any>(getContainer(), run.result_data).output.results).toEqual([secret])
      const iterations = await children(run.id)
      expect(JSON.stringify([run.node_runs, iterations.map((r: any) => ({ trigger: r.trigger, logs: r.node_runs }))])).not.toContain(secret)
      } finally {
        if (previous === undefined) delete process.env.JWT_SECRET
        else process.env.JWT_SECRET = previous
      }
    })

    it("recovers a persisted iteration start after dispatch failure", async () => {
      const automation = await create()
      const started = await start(automation.id, [1])
      await until(async () => (await service().retrieveAutomationRun(started.run_id)).status === "waiting")
      const container = { resolve: (key: string) => key === Modules.WORKFLOW_ENGINE ? { run: async () => { throw new Error("dispatch offline") } } : getContainer().resolve(key) } as any
      const [loop] = await service().listAutomationLoops({ parent_run_id: started.run_id })
      await service().updateAutomationLoops({ id: loop.id, next_check_at: new Date(0) })
      await advanceDueLoops(container)
      const child = await until(async () => { const run = (await children(started.run_id))[0]; return run?.transaction_id && run })
      expect(child.start_pending).toBe(true)
      await service().updateAutomationRuns({ id: child.id, start_retry_at: new Date(0) })
      await dispatchPendingRuns(getContainer())
      await finished(started.run_id)
      expect(await children(started.run_id)).toHaveLength(1)
      expect(seen).toEqual([1])
    })

    it("serializes concurrent controllers without duplicate child effects", async () => {
      const automation = await create()
      const started = await start(automation.id, [1, 2])
      await until(async () => (await service().retrieveAutomationRun(started.run_id)).status === "waiting")
      await Promise.all([tick(started.run_id), tick(started.run_id), tick(started.run_id)])
      await finished(started.run_id)
      expect(seen).toEqual([1, 2])
      expect(await children(started.run_id)).toHaveLength(2)
    })

    it("keeps simple calls synchronous when another dispatcher owns their run", async () => {
      const plain = { nodes: [{ id: "t", name: "Trigger", type: "trigger" }, { id: "s", name: "Slow", type: "test_loop_slow" }], connections: [{ source: "t", target: "s" }] }
      const automation = (await api.post("/admin/automations", { name: "Simple owner", execution_mode: "simple", graph: plain }, adminHeaders)).data.automation
      const trigger = { type: "manual", data: 7 }
      const reserved = await service().prepareRun(automation.id, trigger, "foreground-owner")
      const dispatch = dispatchPreparedRun(getContainer(), reserved.id)
      await until(async () => (await service().retrieveAutomationRun(reserved.id)).transaction_id)
      const joined = await startAutomationRun({ container: getContainer(), automationId: automation.id, trigger: trigger as any, startKey: "foreground-owner" })
      await dispatch
      expect(joined.run_id).toBe(reserved.id)
      expect(joined.status).toBe("success")
      expect(seen).toEqual([7])
    })

    it("enforces the item limit before creating iterations", async () => {
      const automation = await create()
      const run = await finished((await start(automation.id, Array.from({ length: 1001 }, (_, i) => i))).run_id, "failed")
      expect(run.error).toContain("at most 1000 items")
      expect(await children(run.id)).toHaveLength(0)
    })

    it("retries only the failing body step", async () => {
      const g = structuredClone(graph) as any
      Object.assign(g.nodes.find((n: any) => n.id === "b"), { type: "test_loop_retry", options: { max_retries: 1, retry_interval: 1 } })
      const automation = await create(g)
      await finished((await start(automation.id, [1, 2])).run_id)
      expect(seen).toEqual([1, 2])
      expect([...attempts.values()]).toEqual([2, 2])
    })

    it("stops on a failed item without starting the rest", async () => {
      const g = structuredClone(graph) as any
      g.nodes.find((n: any) => n.id === "b").type = "test_loop_fail"
      const automation = await create(g)
      const run = await finished((await start(automation.id, [1, 2, 3])).run_id, "failed")
      expect(seen).toEqual([1])
      expect(await children(run.id)).toHaveLength(2)
      expect(run.node_runs.items.find((n: any) => n.node_id === "l").error).toMatch(/iteration 2 failed/)
    })

    it("pins the body version across edits and recompilation while a child waits", async () => {
      const g = structuredClone(graph) as any
      g.nodes.find((n: any) => n.id === "b").type = "wait"
      g.nodes.find((n: any) => n.id === "b").parameters = { seconds: 3600 }
      g.nodes.splice(3, 0, { id: "x", name: "Version", type: "set", parameters: { values: { version: "old", input: "={{ $json }}" } } })
      g.connections = g.connections.filter((w: any) => w.source !== "b")
      g.connections.push({ source: "b", target: "x" }, { source: "x", target: "e" })
      const automation = await create(g)
      const started = await start(automation.id, [1, 2])
      await until(async () => (await children(started.run_id))[0]?.status === "waiting", () => tick(started.run_id))
      const changed = structuredClone(g)
      changed.nodes.find((n: any) => n.id === "x").parameters.values.version = "new"
      await api.post(`/admin/automations/${automation.id}`, { graph: changed }, adminHeaders)
      unregisterDurableVersion(durableWorkflowName(automation.id, 1))
      unregisterDurableVersion(durableWorkflowName(automation.id, 1, "l"))
      await compileActiveVersions(service(), { info() {}, warn() {} })
      for (let i = 0; i < 2; i++) {
        const child = await until(async () => { const c = (await children(started.run_id))[i]; return c?.status === "waiting" && c }, () => tick(started.run_id))
        expect(child.version).toBe(1)
        await resumeWaitingRun(getContainer(), child)
      }
      const run = await finished(started.run_id)
      expect(unseal<any>(getContainer(), run.result_data).output.results).toEqual([{ version: "old", input: 1 }, { version: "old", input: 2 }])
    })

    it("allows approvals and timeout branches to complete their iterations", async () => {
      const g = structuredClone(graph) as any
      Object.assign(g.nodes.find((n: any) => n.id === "b"), { type: "approval", parameters: {} })
      g.connections = g.connections.filter((wire: any) => wire.source !== "b")
      for (const output of ["approved", "rejected", "timed_out"]) g.connections.push({ source: "b", target: "e", output })
      const automation = await create(g)
      const started = await start(automation.id, [1, 2])
      const first = await until(async () => { const child = (await children(started.run_id))[0]; return child?.status === "waiting" && child }, () => tick(started.run_id))
      await api.post(`/admin/automations/${automation.id}/runs/${first.id}/approval`, { decision: "approved" }, adminHeaders)
      const second = await until(async () => { const child = (await children(started.run_id))[1]; return child?.status === "waiting" && child }, () => tick(started.run_id))
      await service().updateAutomationRuns({ id: second.id, waiting_until: new Date(0) })
      await resumeDueWaits(getContainer())
      const run = await finished(started.run_id)
      expect(unseal<any>(getContainer(), run.result_data).output.results.map((value: any) => value.approval.decision)).toEqual(["approved", "timed_out"])
    })

    it("cancels an active approval and starts no remaining items", async () => {
      const g = structuredClone(graph) as any
      Object.assign(g.nodes.find((n: any) => n.id === "b"), { type: "approval", parameters: {} })
      g.connections = g.connections.filter((wire: any) => wire.source !== "b")
      for (const output of ["approved", "rejected", "timed_out"]) g.connections.push({ source: "b", target: "e", output })
      const automation = await create(g)
      const started = await start(automation.id, [1, 2])
      await until(async () => (await children(started.run_id))[0]?.status === "waiting", () => tick(started.run_id))
      await cancelRun(getContainer(), started.run_id)
      expect((await service().retrieveAutomationRun(started.run_id)).status).toBe("canceled")
      expect((await children(started.run_id))[0].status).toBe("canceled")
      await tick(started.run_id)
      expect(await children(started.run_id)).toHaveLength(1)
    })
  },
})
