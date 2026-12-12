import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import {
  compileActiveVersions,
  durableWorkflowName,
  isDurableVersionRegistered,
  reapStuckRuns,
  resumeDueWaits,
  syncInstanceId,
  unregisterDurableVersion,
} from "../../src/durable"
import { getNode, registerNode } from "../../src/nodes"
import { AUTOMATION_MODULE } from "../../src/types"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T>(check: () => Promise<T | undefined>, ms = 20_000) {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) {
      return value
    }
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the condition")
    }
    await sleep(200)
  }
}

// ---- test nodes ----------------------------------------------------------

const attempts = new Map<string, number>()
const compensated: string[] = []

registerNode({
  type: "test_flaky",
  label: "Flaky",
  execute: ({ parameters, automation }) => {
    const key = `${automation.id}:${parameters.key}`
    const attempt = (attempts.get(key) ?? 0) + 1
    attempts.set(key, attempt)
    if (attempt <= parameters.fail_times) {
      throw new Error(`flaky failure ${attempt}`)
    }
    return { output: { attempt } }
  },
})

registerNode({
  type: "test_effect",
  label: "Effect",
  execute: ({ parameters }) => ({ output: { done: parameters.name } }),
  compensate: ({ parameters }) => {
    compensated.push(parameters.name)
  },
})

registerNode({
  type: "test_fail",
  label: "Fail",
  execute: () => {
    throw new Error("boom")
  },
})

// ---- graphs --------------------------------------------------------------

const branching = {
  nodes: [
    { id: "t", name: "Trigger", type: "trigger" },
    {
      id: "check",
      name: "Is large",
      type: "if",
      parameters: { condition: "={{ $json.total > 100 }}" },
    },
    {
      id: "big",
      name: "Large",
      type: "set",
      parameters: { values: { label: "=Large {{ $json.id }}" } },
    },
    { id: "small", name: "Small", type: "set", parameters: { values: { label: "small" } } },
    {
      id: "join",
      name: "Join",
      type: "merge",
      parameters: { mode: "merge_objects" },
    },
  ],
  connections: [
    { source: "t", target: "check" },
    { source: "check", target: "big", output: "true" },
    { source: "check", target: "small", output: "false" },
    { source: "big", target: "join" },
    { source: "small", target: "join" },
  ],
}

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    const create = async (body: Record<string, unknown>) =>
      (
        await api.post(
          "/admin/automations",
          { name: "Durable", execution_mode: "durable", is_active: true, ...body },
          adminHeaders
        )
      ).data.automation

    const run = async (automationId: string, data: unknown = {}) =>
      (
        await api.post(
          `/admin/automations/${automationId}/run`,
          { data },
          adminHeaders
        )
      ).data.run

    const getRun = async (automationId: string, runId: string) => {
      const res = await api.get(`/admin/automations/${automationId}/runs`, adminHeaders)
      return res.data.runs.find((r: any) => r.id === runId)
    }

    const waitForStatus = (automationId: string, runId: string, status: string) =>
      waitFor(async () => {
        const current = await getRun(automationId, runId)
        return current?.status === status ? current : undefined
      })

    beforeEach(async () => {
      attempts.clear()
      compensated.length = 0
      await createAdminUser(getContainer())
    })

    describe("state nodes", () => {
      const graphFor = (type: string, parameters: Record<string, unknown>, outputs: string[]) => ({
        nodes: [
          { id: "start", name: "Start", type: "trigger" },
          { id: "gate", name: "Gate", type, parameters },
          ...outputs.map(id => ({ id, name: id, type: "no_op" })),
        ],
        connections: [
          { source: "start", target: "gate" },
          ...outputs.map(output => ({ source: "gate", target: output, output })),
        ],
      })

      it("limits concurrent runs and isolates claims by node type", async () => {
        const automation = await create({ graph: graphFor("run_once", { key: "same" }, ["first", "duplicate"]) })
        const execute = (type: string, parameters: Record<string, unknown>) => getNode(type)!.execute({
          container: getContainer(), automation, parameters: { key: "same", ...parameters },
          trigger: { type: "manual", data: {} }, input: {},
        })
        const race = (type: string, parameters: Record<string, unknown>) =>
          Promise.all(Array.from({ length: 4 }, () => execute(type, parameters)))
        const claims = await race("run_once", {})
        expect(claims.filter(c => c.branch === "first")).toHaveLength(1)
        const attempts = await race("rate_limit", { seconds: 60, limit: 2 })
        expect(attempts.filter(c => c.branch === "allowed")).toHaveLength(2)
        const store = (operation: string) => execute("persistent_storage", { operation, value: false })
        await store("set")
        expect((await store("get")).output).toMatchObject({ found: true, value: false })
        await store("delete")
        expect((await store("get")).output).toMatchObject({ found: false })
      })

      it.each(["debounce", "wait_for_event"])("routes competing waits for %s", async type => {
        const event = type === "wait_for_event"
        const outputs = event ? ["matched", "timeout"] : ["superseded", "latest"]
        const parameters = event
          ? { seconds: 600, event: "test.received", field: "id", expected: "={{ $json.id }}" }
          : { seconds: 600, key: "same" }
        const { id } = await create({ graph: graphFor(type, parameters, outputs) })
        const first = await run(id, { id: 1 })
        await waitForStatus(id, first.id, "waiting")
        const second = await run(id, { id: 2 })
        await waitForStatus(id, second.id, "waiting")
        if (event) {
          await getContainer().resolve(Modules.EVENT_BUS).emit({ name: "test.received", data: { id: 1 } })
          await waitForStatus(id, first.id, "success")
          expect((await getRun(id, second.id)).status).toBe("waiting")
        }
        await resumeDueWaits(getContainer(), new Date(Date.now() + 700_000))
        for (const [index, entry] of [first, second].entries()) {
          const result = await waitForStatus(id, entry.id, "success")
          expect(result.node_runs.items.at(-1).node_id).toBe(outputs[index])
        }
      })
    })

    describe("durable automations", () => {
      it("counts the runs that have not finished in the automations list", async () => {
        const automation = await create({
          graph: {
            nodes: [
              { id: "t", name: "Trigger", type: "trigger" },
              { id: "pause", name: "Pause", type: "wait", parameters: { seconds: 600 } },
            ],
            connections: [{ source: "t", target: "pause" }],
          },
        })
        const quiet = await create({ name: "Quiet", graph: branching })

        const row = async (id: string) =>
          (await api.get("/admin/automations?limit=100", adminHeaders)).data.automations.find((a: any) => a.id === id)

        expect(await row(automation.id)).toMatchObject({ running_runs: 0, waiting_runs: 0 })

        const first = await run(automation.id)
        const second = await run(automation.id)
        await waitForStatus(automation.id, first.id, "waiting")
        await waitForStatus(automation.id, second.id, "waiting")

        expect(await row(automation.id)).toMatchObject({ running_runs: 0, waiting_runs: 2 })
        // another automation is not counted, and neither is a finished run
        const done = await run(quiet.id, { id: "o1", total: 500 })
        await waitForStatus(quiet.id, done.id, "success")
        expect(await row(quiet.id)).toMatchObject({ running_runs: 0, waiting_runs: 0 })

        // the in-progress filter keeps only automations with unfinished runs
        const only = async (query: string) =>
          (await api.get(`/admin/automations?limit=100&in_progress=true${query}`, adminHeaders)).data
        const filtered = await only("")
        expect(filtered.automations.map((a: any) => a.id)).toEqual([automation.id])
        expect(filtered.count).toBe(1)
        expect((await only("&q=Quiet")).count).toBe(0)

        // let both finish so the test runner has nothing left in flight
        await resumeDueWaits(getContainer(), new Date(Date.now() + 2 * 3600_000))
        await waitForStatus(automation.id, first.id, "success")
        await waitForStatus(automation.id, second.id, "success")
        expect(await row(automation.id)).toMatchObject({ running_runs: 0, waiting_runs: 0 })
        expect((await only("")).count).toBe(0)
      })

      it("keeps the processes in sync over Redis", () => {
        expect(syncInstanceId()).toBeDefined()
      })

      it("compiles a workflow per version and runs one step per node", async () => {
        const automation = await create({ graph: branching })
        expect(automation.version).toBe(1)

        const name = durableWorkflowName(automation.id, 1)
        expect(isDurableVersionRegistered(name)).toBe(true)

        const started = await run(automation.id, { id: "o1", total: 500 })
        expect(started.execution_mode).toBe("durable")
        expect(started.version).toBe(1)

        const finished = await waitForStatus(automation.id, started.id, "success")
        const ran = finished.node_runs.items.map((n: any) => n.node_id)
        expect(ran).toEqual(["t", "check", "big", "join"])
        expect(finished.node_runs.items[3].output).toEqual({ label: "Large o1" })

        // each node was a step of a real workflow execution
        const engine: any = getContainer().resolve(Modules.WORKFLOW_ENGINE)
        const executions = await engine.listWorkflowExecutions({ workflow_id: name })
        expect(executions.length).toBe(1)
      })

      it("takes the other branch", async () => {
        const automation = await create({ graph: branching })
        const started = await run(automation.id, { id: "o2", total: 5 })
        const finished = await waitForStatus(automation.id, started.id, "success")
        expect(finished.node_runs.items.map((n: any) => n.node_id)).toEqual([
          "t",
          "check",
          "small",
          "join",
        ])
      })

      it("retries a failing node with the engine's retry policy", async () => {
        const automation = await create({
          graph: {
            nodes: [
              { id: "t", name: "Trigger", type: "trigger" },
              {
                id: "f",
                name: "Flaky",
                type: "test_flaky",
                parameters: { key: "a", fail_times: 2 },
                options: { max_retries: 3, retry_interval: 1 },
              },
            ],
            connections: [{ source: "t", target: "f" }],
          },
        })
        const started = await run(automation.id)
        const finished = await waitForStatus(automation.id, started.id, "success")

        expect(attempts.get(`${automation.id}:a`)).toBe(3)
        expect(finished.node_runs.items[1].output).toEqual({ attempt: 3 })
      })

      it("fails the run and compensates completed nodes in reverse", async () => {
        const automation = await create({
          graph: {
            nodes: [
              { id: "t", name: "Trigger", type: "trigger" },
              { id: "a", name: "A", type: "test_effect", parameters: { name: "a" } },
              { id: "b", name: "B", type: "test_effect", parameters: { name: "b" } },
              { id: "x", name: "Explode", type: "test_fail" },
            ],
            connections: [
              { source: "t", target: "a" },
              { source: "a", target: "b" },
              { source: "b", target: "x" },
            ],
          },
        })
        const started = await run(automation.id)
        const failed = await waitForStatus(automation.id, started.id, "failed")

        expect(failed.error).toContain('Node "Explode" failed: boom')
        expect(failed.node_runs.items.at(-1)).toMatchObject({ node_id: "x", status: "failed" })
        await waitFor(async () => (compensated.length === 2 ? true : undefined))
        expect(compensated).toEqual(["b", "a"])
      })

      it("undoes a run_workflow node through the workflow's own compensation", async () => {
        const email = "undo@example.com"
        const automation = await create({
          graph: {
            nodes: [
              { id: "t", name: "Trigger", type: "trigger" },
              {
                id: "c",
                name: "Create",
                type: "run_workflow",
                parameters: {
                  workflow_id: "create-customers",
                  input: { customersData: [{ email }] },
                },
              },
              { id: "x", name: "Explode", type: "test_fail" },
            ],
            connections: [
              { source: "t", target: "c" },
              { source: "c", target: "x" },
            ],
          },
        })
        const customers: any = getContainer().resolve(Modules.CUSTOMER)
        const started = await run(automation.id)
        const failed = await waitForStatus(automation.id, started.id, "failed")

        // the node did create a customer ...
        const created = failed.node_runs.items.find((n: any) => n.node_id === "c")
        expect(created.status).toBe("success")
        const customerId = created.output[0].id

        // ... and the workflow's own compensation removed it again
        await waitFor(async () => {
          const found = await customers.listCustomers({ id: customerId })
          return found.length === 0 ? true : undefined
        })
      })

      it("waits without holding anything, then resumes", async () => {
        const automation = await create({
          graph: {
            nodes: [
              { id: "t", name: "Trigger", type: "trigger" },
              { id: "w", name: "Pause", type: "wait", parameters: { seconds: 3600 } },
              {
                id: "s",
                name: "After",
                type: "set",
                parameters: { values: { echoed: "={{ $json.who }}" } },
              },
            ],
            connections: [
              { source: "t", target: "w" },
              { source: "w", target: "s" },
            ],
          },
        })

        const started = await run(automation.id, { who: "ada" })
        const waiting = await waitForStatus(automation.id, started.id, "waiting")
        expect(waiting.node_runs.items.map((n: any) => n.status)).toEqual([
          "success",
          "waiting",
        ])

        // not due yet
        expect(await resumeDueWaits(getContainer())).toBe(0)

        // jump forward past the wait
        const resumed = await resumeDueWaits(
          getContainer(),
          new Date(Date.now() + 2 * 3600_000)
        )
        expect(resumed).toBe(1)

        const finished = await waitForStatus(automation.id, started.id, "success")
        expect(finished.node_runs.items.map((n: any) => n.node_id)).toEqual(["t", "w", "s"])
        expect(finished.node_runs.items[2].output).toEqual({ echoed: "ada" })
      })

      it("pins a run to its version while the automation is edited", async () => {
        const v1 = {
          nodes: [
            { id: "t", name: "Trigger", type: "trigger" },
            { id: "w", name: "Pause", type: "wait", parameters: { seconds: 3600 } },
            { id: "s", name: "After", type: "set", parameters: { values: { v: 1 } } },
          ],
          connections: [
            { source: "t", target: "w" },
            { source: "w", target: "s" },
          ],
        }
        const automation = await create({ graph: v1 })
        const started = await run(automation.id)
        await waitForStatus(automation.id, started.id, "waiting")

        const edited = (
          await api.post(
            `/admin/automations/${automation.id}`,
            {
              graph: {
                ...v1,
                nodes: [
                  ...v1.nodes.slice(0, 2),
                  { id: "s", name: "After", type: "set", parameters: { values: { v: 2 } } },
                ],
              },
            },
            adminHeaders
          )
        ).data.automation
        expect(edited.version).toBe(2)

        await resumeDueWaits(getContainer(), new Date(Date.now() + 2 * 3600_000))
        const finished = await waitForStatus(automation.id, started.id, "success")
        expect(finished.version).toBe(1)
        expect(finished.node_runs.items[2].output).toEqual({ v: 1 })

        // a new run uses the new version
        const next = await run(automation.id)
        expect(next.version).toBe(2)

        // let it finish so the test runner has nothing left in flight
        await waitForStatus(automation.id, next.id, "waiting")
        await resumeDueWaits(getContainer(), new Date(Date.now() + 2 * 3600_000))
        const second = await waitForStatus(automation.id, next.id, "success")
        expect(second.node_runs.items[2].output).toEqual({ v: 2 })
      })

      it("rejects graphs a durable workflow cannot express", async () => {
        const post = (body: Record<string, unknown>) =>
          api
            .post("/admin/automations", { name: "X", ...body }, adminHeaders)
            .catch((e: any) => e.response)

        const cycle = await post({
          execution_mode: "durable",
          graph: {
            nodes: [
              { id: "t", name: "Trigger", type: "trigger" },
              { id: "a", name: "A", type: "set" },
              { id: "b", name: "B", type: "set" },
            ],
            connections: [
              { source: "t", target: "a" },
              { source: "a", target: "b" },
              { source: "b", target: "a" },
            ],
          },
        })
        expect(cycle.status).toBe(400)
        expect(cycle.data.message).toContain("cycle")

        const waitInSimple = await post({
          graph: {
            nodes: [
              { id: "t", name: "Trigger", type: "trigger" },
              { id: "w", name: "Pause", type: "wait", parameters: { seconds: 1 } },
            ],
            connections: [{ source: "t", target: "w" }],
          },
        })
        expect(waitInSimple.status).toBe(400)
        expect(waitInSimple.data.message).toContain("durable")

        const badId = await post({
          execution_mode: "durable",
          graph: {
            nodes: [{ id: "a.b", name: "Trigger", type: "trigger" }],
            connections: [],
          },
        })
        expect(badId.status).toBe(400)
      })

      it("closes runs that stopped progressing", async () => {
        const automation = await create({ graph: branching })
        const service: any = getContainer().resolve(AUTOMATION_MODULE)
        const stuck = await service.createAutomationRuns({
          automation_id: automation.id,
          status: "running",
          execution_mode: "durable",
          version: 1,
          trigger: { type: "manual", data: {} },
          node_runs: { items: [] },
        })

        expect(await reapStuckRuns(getContainer(), { olderThanMs: 3600_000 })).toBe(0)
        expect(
          await reapStuckRuns(getContainer(), {
            olderThanMs: 3600_000,
            now: new Date(Date.now() + 2 * 3600_000),
          })
        ).toBe(1)

        const closed = await service.retrieveAutomationRun(stuck.id)
        expect(closed.status).toBe("failed")
        expect(closed.error).toContain("no progress")
      })

      it("recompiles active versions at boot", async () => {
        const automation = await create({ graph: branching })
        const name = durableWorkflowName(automation.id, 1)

        unregisterDurableVersion(name)
        expect(isDurableVersionRegistered(name)).toBe(false)

        const service: any = getContainer().resolve(AUTOMATION_MODULE)
        await compileActiveVersions(service, { info() {}, warn() {} })
        expect(isDurableVersionRegistered(name)).toBe(true)

        const started = await run(automation.id, { id: "o3", total: 1 })
        await waitForStatus(automation.id, started.id, "success")
      })
    })
  },
})
