import { channelsOf } from "./notification-channels"

describe("channelsOf", () => {
  it("groups providers under each channel they serve, sorted, with a provider in every channel it has", () => {
    expect(channelsOf([
      { id: "np_smtp", name: "SMTP", channels: ["email"] },
      { id: "np_hubtel", handle: "hubtel-sms", channels: ["sms", "whatsapp"] },
      { id: "np_backup", name: "Backup SMS", channels: ["sms"], is_enabled: false },
    ])).toEqual([
      { channel: "email", providers: [{ id: "np_smtp", name: "SMTP", is_enabled: true }] },
      { channel: "sms", providers: [{ id: "np_hubtel", name: "hubtel-sms", is_enabled: true }, { id: "np_backup", name: "Backup SMS", is_enabled: false }] },
      { channel: "whatsapp", providers: [{ id: "np_hubtel", name: "hubtel-sms", is_enabled: true }] },
    ])
  })

  it("ignores blank channels and providers without any, and copes with nothing", () => {
    expect(channelsOf([{ id: "a", channels: ["", "  "] }, { id: "b", channels: null }, { id: "c" }])).toEqual([])
    expect(channelsOf([])).toEqual([])
    expect(channelsOf([{ id: "x", name: null, handle: null, channels: [" feed "] }])).toEqual([{ channel: "feed", providers: [{ id: "x", name: "x", is_enabled: true }] }])
  })
})
