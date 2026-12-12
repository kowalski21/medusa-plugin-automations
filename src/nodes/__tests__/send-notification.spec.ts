import { sendNotificationNode as node } from "../builtin/send-notification"
import { sendNotificationWorkflow } from "../../workflows/send-notification"

jest.mock("../../workflows/send-notification", () => ({ sendNotificationWorkflow: jest.fn() }))
const run = jest.fn()
const execute = async (parameters: any) => node.execute({
  parameters, input: { order: "123" }, automation: { id: "a", name: "Test" },
  trigger: { type: "manual", data: {} }, run_id: "r",
  container: { resolve: () => ({ info: jest.fn() }) } as any,
})
beforeEach(() => {
  jest.clearAllMocks()
  ;(sendNotificationWorkflow as jest.Mock).mockReturnValue({ run })
  run.mockResolvedValue({ result: [{ id: "one", status: "success" }] })
})

it("offers a required provider-backed channel picker", () => {
  expect(node.parameters).toMatchObject({ required: ["channel"], properties: { channel: { "x-notification-channel": "send" } } })
})
it("uses the shared Admin feed payload", async () => {
  await execute({ channel: "feed", subject: "Packed", text: "Order 123" })
  expect(run.mock.calls[0][0].input.notifications[0]).toMatchObject({
    to: "", channel: "feed", template: "admin-ui", data: { title: "Packed", description: "Order 123" },
  })
})
it("routes a provider template to distinct device IDs and returns the workflow IDs", async () => {
  run.mockResolvedValue({ result: [{ id: "one" }, { id: "two" }] })
  const result = await execute({ channel: "push", to: "device1,device2,device1", template: "ready", provider_data: { sound: "ping" } })
  const messages = run.mock.calls[0][0].input.notifications
  expect(messages.map((m: any) => m.to)).toEqual(["device1", "device2"])
  expect(messages[0]).toMatchObject({ channel: "push", data: { order: "123" }, provider_data: { sound: "ping" } })
  expect(result.output).toMatchObject({ order: "123", notification_ids: ["one","two"] })
})
it("previews without running the workflow", async () => {
  const result = await execute({ channel:"sms",to:"123",text:"Hello",preview_only:true })
  expect(result.output).toMatchObject({ previewed:true, notification_id:null, notification:{ body:"Hello" } })
  expect(sendNotificationWorkflow).not.toHaveBeenCalled()
})
it("does not pass on the IDs of an earlier send when previewing", async () => {
  const { output } = await node.execute({
    parameters: { channel:"sms",to:"123",text:"Hello",preview_only:true },
    input: { notification_id:"noti_earlier", notification_ids:["noti_earlier"] },
    automation: { id: "a", name: "Test" }, trigger: { type: "manual", data: {} }, run_id: "r",
    container: { resolve: () => ({ info: jest.fn() }) } as any,
  })
  expect(output).toMatchObject({ previewed:true, notification_id:null, notification_ids:[] })
})
it("refuses incomplete requests and invalid preview flags", async () => {
  await expect(execute({ to:"x",text:"Hello" })).rejects.toThrow(/channel/)
  await expect(execute({ channel:"email",text:"Hello" })).rejects.toThrow(/recipient/)
  await expect(execute({ channel:"feed",text:"Hello" })).rejects.toThrow(/title/)
  await expect(execute({ channel:"push",to:"x",text:"Hello",preview_only:"false" })).rejects.toThrow(/boolean/)
  expect(run).not.toHaveBeenCalled()
})
it("fails if delivery was rejected", async () => {
  run.mockResolvedValue({ result:[{ id:"one", status:"failure" }] })
  await expect(execute({ channel:"email",to:"demo@example.invalid",text:"Hello" })).rejects.toThrow(/delivery failed/)
})
