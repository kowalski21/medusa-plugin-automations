import "../index"
import { checkValues } from "../../credentials"
import { getNode } from "../registry"
import { remotePath } from "../builtin/sftp-destination"
import { startSftpServer } from "../../../integration-tests/helpers/sftp-server"

jest.setTimeout(30_000)

type Server = Awaited<ReturnType<typeof startSftpServer>>
const credentialFor = (server: Server, values: Record<string, string> = {}) => ({
  get: async () => ({ id: "c", name: "sftp", type: "sftp", allowed_hosts: [], values: {
    host: "127.0.0.1", port: String(server.port), username: "u", password: "secret", host_key_sha256: server.fingerprint, ...values,
  } }),
}) as any
const input = { filename: "catalog.csv", content: "a,b\r\n1,2\r\n", mime_type: "text/csv", rows: 1 }
const upload = (server: Server, parameters: Record<string, unknown> = {}, values: Record<string, string> = {}, data: unknown = input) =>
  getNode("catalog_sftp_destination")!.execute({
    parameters: { credential: "sftp", ...parameters }, input: data, credentials: credentialFor(server, values), container: {},
    trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" },
  } as any) as Promise<{ output: any }>

describe("catalog_sftp_destination", () => {
  let server: Server
  beforeEach(async () => { server = await startSftpServer() })
  afterEach(async () => { await server.close() })

  it("writes the file under a temporary name and renames it when complete", async () => {
    const { output } = await upload(server, { directory: "exports" })
    expect(output).toEqual({ host: "127.0.0.1", path: "exports/catalog.csv", size_bytes: 10 })
    expect([...server.files.keys()]).toEqual(["exports/catalog.csv"])
    expect(server.files.get("exports/catalog.csv")!.toString()).toBe(input.content)
  })
  it("replaces an existing file by default and keeps it when replacing is turned off", async () => {
    server.files.set("catalog.csv", Buffer.from("old"))
    await upload(server)
    expect(server.files.get("catalog.csv")!.toString()).toBe(input.content)
    server.files.set("catalog.csv", Buffer.from("keep me"))
    await expect(upload(server, { overwrite: false })).rejects.toThrow("already exists")
    expect(server.files.get("catalog.csv")!.toString()).toBe("keep me")
    expect([...server.files.keys()]).toEqual(["catalog.csv"])
  })
  it("uses a file name from the settings and leaves no temporary file when the rename fails", async () => {
    await upload(server, { filename: "weekly.csv" })
    expect([...server.files.keys()]).toEqual(["weekly.csv"])
    const failing = await startSftpServer({ failRename: true })
    try {
      await expect(upload(failing)).rejects.toThrow("could not write catalog.csv")
      expect([...failing.files.keys()]).toEqual([])
    } finally { await failing.close() }
  })
  it("sends nothing, not even the password, to a server whose host key is not the saved one", async () => {
    const other = await startSftpServer()
    try {
      await expect(upload(server, {}, { host_key_sha256: other.fingerprint })).rejects.toThrow("host key does not match")
      expect(server.state.authAttempts).toBe(0)
      expect(server.files.size).toBe(0)
    } finally { await other.close() }
  })
  it("reports a wrong password without echoing it", async () => {
    const error = await upload(server, {}, { password: "wrong-password" }).catch((e) => e)
    expect(error.message).toContain("authentication failed")
    expect(error.message).not.toContain("wrong-password")
  })
  it("will not reach a metadata address or a host the credential does not allow", async () => {
    await expect(upload(server, {}, { host: "169.254.169.254" })).rejects.toThrow("not allowed")
    const restricted = { get: async () => ({ ...(await credentialFor(server).get()), allowed_hosts: ["sftp.example.com"] }) }
    await expect(getNode("catalog_sftp_destination")!.execute({
      parameters: { credential: "sftp" }, input, credentials: restricted, container: {}, trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" },
    } as any)).rejects.toThrow("does not allow host")
    expect(server.state.connections).toBe(0)
  })
  it("needs an export and an SFTP credential", async () => {
    await expect(upload(server, {}, {}, { rows: 1 })).rejects.toThrow("content of an export")
    await expect(upload(server, {}, {}, input).then(() => undefined)).resolves.toBeUndefined()
    const wrongType = { get: async () => ({ id: "c", name: "s3", type: "s3", allowed_hosts: [], values: {} }) } as any
    await expect(getNode("catalog_sftp_destination")!.execute({
      parameters: { credential: "s3" }, input, credentials: wrongType, container: {}, trigger: { type: "manual", data: null }, automation: { id: "a", name: "A" },
    } as any)).rejects.toThrow("Select an SFTP server credential")
  })
  it("validates its settings", () => {
    const check = getNode("catalog_sftp_destination")!.check!
    expect(check({} as any)).toEqual(["parameters.credential is required"])
    expect(check({ credential: "c", directory: "a/../b", filename: "x/y" } as any)).toHaveLength(2)
    expect(check({ credential: "c", directory: "/incoming" } as any)).toEqual([])
  })
})

describe("remotePath", () => {
  it("joins a directory and a plain file name and refuses to leave the directory", () => {
    expect(remotePath("", "a.csv")).toBe("a.csv")
    expect(remotePath("/incoming/", "a.csv")).toBe("/incoming/a.csv")
    expect(() => remotePath("../etc", "a.csv")).toThrow("..")
    expect(() => remotePath("ok", "../a.csv")).toThrow("plain name")
    expect(() => remotePath("ok", "..")).toThrow("plain name")
  })
})

describe("sftp credential values", () => {
  const { password: _password, ...withoutLogin } = { host: "sftp.example.com", username: "u", password: "p", host_key_sha256: "SHA256:" + "A".repeat(43) }
  const good = { ...withoutLogin, password: "p" }
  it("accepts a password or a key, and the fingerprint format ssh-keygen prints", () => {
    expect(checkValues("sftp", good)).toEqual([])
    expect(checkValues("sftp", { ...withoutLogin, private_key: "-----BEGIN-----" })).toEqual([])
  })
  it("rejects a missing login, a bad port, host and fingerprint", () => {
    expect(checkValues("sftp", withoutLogin)).toContain("password: set a password or a private key")
    expect(checkValues("sftp", { ...good, port: "70000" })).toEqual(["port: must be a number from 1 to 65535"])
    expect(checkValues("sftp", { ...good, host: "sftp://example.com:22" })[0]).toContain("host:")
    expect(checkValues("sftp", { ...good, host_key_sha256: "MD5:aa:bb" })[0]).toContain("host_key_sha256")
    expect(checkValues("sftp", { host: "h", username: "u", password: "p" })).toContain("host_key_sha256: is required")
  })
})
