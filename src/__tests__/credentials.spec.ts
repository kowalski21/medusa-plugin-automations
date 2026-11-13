import {
  CredentialSession,
  REDACTED,
  authFor,
  checkHosts,
  checkValues,
  credentialRefs,
  credentialUsage,
  decryptValues,
  encryptValues,
  encryptionReady,
  hostAllowed,
} from "../credentials"
import { httpRequestNode } from "../nodes/builtin/http-request"

const KEY = { AUTOMATIONS_ENCRYPTION_KEY: "a".repeat(64) } as unknown as NodeJS.ProcessEnv

describe("encryption", () => {
  it("round-trips and does not contain the plain text", () => {
    const text = encryptValues({ token: "sk_live_123456" }, KEY)
    expect(text.startsWith("v1:")).toBe(true)
    expect(text).not.toContain("sk_live_123456")
    expect(decryptValues(text, KEY)).toEqual({ token: "sk_live_123456" })
  })

  it("gives a different text each time", () => {
    expect(encryptValues({ a: "x" }, KEY)).not.toBe(encryptValues({ a: "x" }, KEY))
  })

  it("rejects tampering and a wrong key", () => {
    const text = encryptValues({ token: "secret-value" }, KEY)
    const parts = text.split(":")
    parts[3] = Buffer.from("tampered-data-here").toString("base64")
    expect(() => decryptValues(parts.join(":"), KEY)).toThrow()
    expect(() => decryptValues(text, { AUTOMATIONS_ENCRYPTION_KEY: "b".repeat(64) } as any)).toThrow()
  })

  it("accepts a passphrase, falls back to JWT_SECRET, and needs one of them", () => {
    const phrase = { AUTOMATIONS_ENCRYPTION_KEY: "a long passphrase" } as any
    expect(decryptValues(encryptValues({ a: "bbbb" }, phrase), phrase)).toEqual({ a: "bbbb" })
    const jwt = { JWT_SECRET: "supersecret" } as any
    expect(decryptValues(encryptValues({ a: "bbbb" }, jwt), jwt)).toEqual({ a: "bbbb" })
    expect(encryptionReady({} as any)).toBe(false)
    expect(() => encryptValues({ a: "b" }, {} as any)).toThrow(/encryption key/)
  })
})

describe("checks", () => {
  it("checks the fields of each type", () => {
    expect(checkValues("bearer", { token: "abc" })).toEqual([])
    expect(checkValues("bearer", {}).length).toBeGreaterThan(0)
    expect(checkValues("basic", { username: "u", password: "p" })).toEqual([])
    expect(checkValues("basic", { username: "u" }).length).toBeGreaterThan(0)
    expect(checkValues("header", { name: "X-Key", value: "v" })).toEqual([])
    expect(checkValues("custom", { a: "1" })).toEqual([])
    expect(checkValues("custom", {}).length).toBeGreaterThan(0)
  })

  it("checks hosts", () => {
    expect(checkHosts(["api.example.com", "*.example.org"])).toEqual([])
    expect(checkHosts(["https://api.example.com/path"]).length).toBeGreaterThan(0)
  })

  it("matches hosts exactly or by wildcard; no hosts means any", () => {
    const c = { allowed_hosts: ["api.example.com", "*.example.org"] }
    expect(hostAllowed(c, "api.example.com")).toBe(true)
    expect(hostAllowed(c, "evil.com")).toBe(false)
    expect(hostAllowed(c, "evilapi.example.com")).toBe(false)
    expect(hostAllowed(c, "a.example.org")).toBe(true)
    expect(hostAllowed({ allowed_hosts: [] }, "anything.test")).toBe(true)
  })
})

describe("authFor", () => {
  it("builds the request login for each type", () => {
    expect(authFor({ name: "n", type: "bearer", values: { token: "t" } }).headers).toEqual({ authorization: "Bearer t" })
    expect(authFor({ name: "n", type: "basic", values: { username: "u", password: "p" } }).headers.authorization).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`)
    expect(authFor({ name: "n", type: "header", values: { name: "X-Key", value: "v" } }).headers).toEqual({ "x-key": "v" })
    expect(authFor({ name: "n", type: "query", values: { name: "k", value: "v" } }).query).toEqual({ k: "v" })
    expect(() => authFor({ name: "n", type: "custom", values: { a: "b" } })).toThrow(/\$credentials/)
  })
})

describe("references", () => {
  it("finds the credentials a setting names", () => {
    expect(credentialRefs({ a: "={{ $credentials.Stripe.token }}", b: ['={{ $credentials["My key"].value }}'] }).sort()).toEqual(["My key", "Stripe"])
    expect(credentialRefs({ a: "nothing" })).toEqual([])
  })

  it("lists which automations use each credential", () => {
    const usage = credentialUsage([
      { id: "1", name: "A", graph: { nodes: [{ parameters: { credential: "Stripe" } }, { parameters: { x: "={{ $credentials.Stripe.token }}" } }] } },
      { id: "2", name: "B", graph: { nodes: [{ parameters: { credential: "Other" } }] } },
    ])
    expect(usage.get("Stripe")).toEqual([{ id: "1", name: "A" }])
    expect(usage.get("Other")).toEqual([{ id: "2", name: "B" }])
  })
})

describe("CredentialSession", () => {
  const withKey = <T,>(fn: () => Promise<T>) => {
    const before = process.env.AUTOMATIONS_ENCRYPTION_KEY
    process.env.AUTOMATIONS_ENCRYPTION_KEY = "c".repeat(64)
    return fn().finally(() => {
      if (before === undefined) delete process.env.AUTOMATIONS_ENCRYPTION_KEY
      else process.env.AUTOMATIONS_ENCRYPTION_KEY = before
    })
  }
  const containerWith = (rows: any[]) =>
    ({ resolve: () => ({ listAutomationCredentials: async ({ name }: any) => rows.filter((r) => r.name === name) }) }) as any

  it("redacts every secret it handed out, and nothing before that", async () => {
    await withKey(async () => {
      const data = encryptValues({ token: "sk_live_abcdef" })
      const session = new CredentialSession(containerWith([{ id: "c1", name: "Stripe", type: "bearer", data, allowed_hosts: [] }]))
      expect(session.redact({ a: "sk_live_abcdef" })).toEqual({ a: "sk_live_abcdef" })
      const credential = await session.get("Stripe")
      expect(credential.values.token).toBe("sk_live_abcdef")
      expect(session.redact({ a: "x sk_live_abcdef y", b: ["Bearer sk_live_abcdef"], c: { d: "sk_live_abcdef" }, n: 5 })).toEqual({
        a: `x ${REDACTED} y`,
        b: [REDACTED],
        c: { d: REDACTED },
        n: 5,
      })
    })
  })

  it("says what is missing", async () => {
    await withKey(async () => {
      await expect(new CredentialSession(containerWith([])).get("Nope")).rejects.toThrow(/Credential "Nope" does not exist/)
    })
  })
})

describe("http_request with a credential", () => {
  const credentials = (hosts: string[]) =>
    ({ get: async () => ({ id: "c", name: "Api", type: "bearer", values: { token: "tok_123456" }, allowed_hosts: hosts }) }) as any
  const run = (parameters: any, creds: any) =>
    (httpRequestNode.execute as any)({ parameters, credentials: creds, signal: undefined })

  afterEach(() => jest.restoreAllMocks())

  it("sends the login and refuses other hosts", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { headers: { "content-type": "application/json" } }))
    await run({ url: "https://1.1.1.1/x", credential: "Api" }, credentials(["1.1.1.1"]))
    const sent = fetchMock.mock.calls[0][1]!.headers as Headers
    expect(sent.get("authorization")).toBe("Bearer tok_123456")
    await expect(run({ url: "https://1.1.1.1/x", credential: "Api" }, credentials(["api.example.com"]))).rejects.toThrow(/may only be sent to api.example.com/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
