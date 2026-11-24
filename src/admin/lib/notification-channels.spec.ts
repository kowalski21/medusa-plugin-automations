import { channelChoices } from "./notification-channels"

const channels = [
  { channel: "email", providers: [{ id: "a", name: "SMTP", is_enabled: true }] },
  { channel: "sms", providers: [{ id: "b", name: "Hubtel", is_enabled: true }, { id: "c", name: "Backup", is_enabled: false }] },
  { channel: "whatsapp", providers: [{ id: "d", name: "WhatsApp", is_enabled: false }] },
]

describe("channelChoices", () => {
  it("offers the channels that have a provider, named after the providers that can send", () => {
    expect(channelChoices(channels, "send")).toEqual([
      { value: "email", label: "email · SMTP" },
      { value: "sms", label: "sms · Hubtel" },
      { value: "whatsapp", label: "whatsapp · WhatsApp (disabled)", disabled: true },
    ])
  })

  it("offers nothing when no provider is set up", () => {
    expect(channelChoices([], "send")).toEqual([])
  })

  it("keeps a value that is no longer offered, disabled for a send", () => {
    expect(channelChoices(channels, "send", "telegram").at(-1)).toEqual({ value: "telegram", label: "telegram · no provider set up", disabled: true })
    expect(channelChoices(channels, "send", "sms")).toHaveLength(3)
    expect(channelChoices(channels, "send", "  ")).toHaveLength(3)
  })

  it("lets a preview use the usual channels too, and any value it already has", () => {
    const values = channelChoices(channels, "preview", "carrier-pigeon")
    expect(values.map((c) => c.value)).toEqual(["email", "sms", "whatsapp", "telegram", "carrier-pigeon"])
    expect(values.find((c) => c.value === "telegram")).toEqual({ value: "telegram", label: "telegram · preview only" })
    expect(values.find((c) => c.value === "carrier-pigeon")).toEqual({ value: "carrier-pigeon", label: "carrier-pigeon · preview only" })
    expect(values.find((c) => c.value === "sms")).toEqual({ value: "sms", label: "sms · Hubtel" })
    expect(values.every((c) => !c.disabled || c.value === "whatsapp")).toBe(true)
  })

  it("offers the usual channels to a preview when nothing is set up", () => {
    expect(channelChoices([], "preview").map((c) => c.value)).toEqual(["email", "sms", "whatsapp", "telegram"])
  })
})
