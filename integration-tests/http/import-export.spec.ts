import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { parseFile, toCreateBody, toFile } from "../../src/admin/lib/automation-file"
import { TEMPLATES } from "../../src/admin/lib/templates"
import { adminHeaders, createAdminUser } from "../helpers/create-admin-user"

jest.setTimeout(240_000)

medusaIntegrationTestRunner({
  env: { REDIS_URL: process.env.REDIS_URL },
  testSuite: ({ api, getContainer }) => {
    beforeEach(async () => {
      await createAdminUser(getContainer())
    })

    describe("templates, export and import", () => {
      it.each(TEMPLATES.map((t) => [t.id, t] as const))("the template %s can be created as it is", async (_, template) => {
        const response = await api.post("/admin/automations", toCreateBody(template.file), adminHeaders)
        const automation = response.data.automation
        expect(automation.is_active).toBe(false)
        expect(automation.graph.nodes.length).toBe(template.file.graph.nodes.length)
        // the layout and the sticky notes are kept
        expect(automation.metadata.layout).toEqual(template.file.layout)
        expect(automation.metadata.notes).toHaveLength(template.file.notes!.length)
      })

      it("an exported automation imports to the same flow, inactive and with a fresh id", async () => {
        const template = TEMPLATES.find((t) => t.id === "route-by-condition")!
        const original = (await api.post("/admin/automations", { ...toCreateBody(template.file), is_active: true }, adminHeaders)).data.automation

        const exported = toFile(original, original.metadata.layout, original.metadata.notes)
        const text = JSON.stringify(exported)
        expect(text).not.toContain(original.id)

        const parsed = parseFile(text)
        if (!("file" in parsed)) throw new Error(parsed.error)
        const copy = (await api.post("/admin/automations", toCreateBody(parsed.file, "Imported"), adminHeaders)).data.automation

        expect(copy.id).not.toBe(original.id)
        expect(copy.is_active).toBe(false)
        expect(copy.graph).toEqual(original.graph)
        expect(copy.metadata.notes).toEqual(original.metadata.notes)
      })

      it("saving notes with an automation keeps them and does not make a new version", async () => {
        const created = (await api.post("/admin/automations", toCreateBody(TEMPLATES[0].file), adminHeaders)).data.automation
        const notes = [{ id: "sticky:abc12345", x: 1, y: 2, w: 200, h: 100, text: "hello", color: "blue" }]
        const saved = (await api.post(`/admin/automations/${created.id}`, { metadata: { ...created.metadata, notes } }, adminHeaders)).data.automation
        expect(saved.metadata.notes).toEqual(notes)
        expect(saved.version).toBe(created.version)
      })
    })
  },
})
