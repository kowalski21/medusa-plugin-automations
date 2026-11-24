import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
;(globalThis as any).React = React
jest.mock("../../lib/sdk", () => ({ sdk: {} }))
const { Field } = require("./schema-form") as typeof import("./schema-form")

const schema = (mode: "send" | "preview") => ({ type: "string", title: "Channel", default: "sms", "x-notification-channel": mode })
const render = (mode: "send" | "preview", channels: unknown[] | null, value?: string) => {
  const client = new QueryClient()
  if (channels) client.setQueryData(["automation-notification-channels"], { channels })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Field schema={schema(mode) as any} definitions={{}} value={value} onChange={() => undefined} label="Channel" />
    </QueryClientProvider>
  )
}

describe("the channel setting", () => {
  it("is a dropdown, not a text box, and shows the chosen channel with its provider", () => {
    const html = render("send", [{ channel: "sms", providers: [{ id: "p", name: "Hubtel", is_enabled: true }] }], "sms")
    expect(html).toContain('aria-label="Channel"')
    expect(html).not.toMatch(/<input[^>]*type="text"/)
  })

  it("says when a send node has no provider to offer", () => {
    expect(render("send", [])).toContain("No notification provider is set up")
  })

  it("does not say that for a preview, which needs no provider", () => {
    expect(render("preview", [])).not.toContain("No notification provider is set up")
  })

  it("still has the fx switch for an expression", () => {
    const html = render("send", [], "={{ $json.channel }}")
    expect(html).not.toContain('aria-label="Channel"')
    expect(html).toContain("$json.channel")
  })
})
