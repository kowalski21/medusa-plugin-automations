import "../index"
import { getNode } from "../registry"
import { uniqueKey } from "../builtin/s3-upload"

const uploads: any[] = []
jest.mock("@aws-sdk/lib-storage", () => ({
  Upload: class {
    constructor(public options: any) { uploads.push(options) }
    done() { return Promise.resolve({ ETag: '"etag"', VersionId: undefined }) }
    abort() { return Promise.resolve() }
  },
}))

const credential = { name: "S3", type: "s3", allowed_hosts: ["127.0.0.1"], values: { endpoint: "http://127.0.0.1:9", region: "us-east-1", access_key_id: "k", secret_access_key: "s", force_path_style: "true" } }
const credentials = { get: async () => credential } as any
const record = { id: "file_1", filename: "report.pdf", mime_type: "application/pdf", size_bytes: 5 }

/** A File Module that keeps files in memory. */
function files(initial: Record<string, Buffer> = { file_1: Buffer.from("%PDF-") }) {
  const stored = new Map(Object.entries(initial))
  const module = { getAsBuffer: async (id: string) => { if (!stored.has(id)) throw new Error("gone"); return stored.get(id)! }, deleteFiles: async (ids: string[]) => ids.forEach((id) => stored.delete(id)) }
  return Object.assign({ resolve: () => module } as any, { stored })
}
const run = (parameters: Record<string, unknown>, input: unknown, container = files(), trigger: any = { type: "manual", data: { file: record, files: [record] } }) =>
  (getNode("s3_upload")!.execute({ parameters: { credential: "S3", bucket: "b", ...parameters }, input, trigger, credentials, container, automation: { id: "a", name: "A" } } as any) as Promise<any>).then((r) => ({ ...r, container }))

beforeEach(() => { uploads.length = 0 })

describe("s3_upload with an uploaded file", () => {
  it("sends the file that came from an Uploaded File node, under its own name and type, and leaves it in the File Module", async () => {
    const { output, container } = await run({}, { file: { ...record, kept: true }, text: "x" })
    expect(uploads[0].params).toMatchObject({ Bucket: "b", Key: "report.pdf", ContentType: "application/pdf" })
    expect(Buffer.compare(uploads[0].params.Body, Buffer.from("%PDF-"))).toBe(0)
    expect(output).toMatchObject({ bucket: "b", key: "report.pdf", size_bytes: 5, file: { id: "file_1", kept: true } })
    expect(container.stored.has("file_1")).toBe(true)
  })

  it("takes a key and content type given here, and a file named in the setting", async () => {
    await run({ key: "in/2026/report.pdf", content_type: "application/x-custom", file: record }, {})
    expect(uploads[0].params).toMatchObject({ Key: "in/2026/report.pdf", ContentType: "application/x-custom" })
    await run({ file: "file_1" }, {})
    expect(uploads[1].params.Key).toBe("report.pdf")
  })

  it("removes the file from the File Module only once it is in the bucket, when asked", async () => {
    const { output, container } = await run({ remove_after_upload: true }, { file: record })
    expect(output.file.kept).toBe(false)
    expect(container.stored.has("file_1")).toBe(false)
  })

  it("keeps the file when the upload fails, so it can be tried again", async () => {
    const lib = require("@aws-sdk/lib-storage")
    const original = lib.Upload.prototype.done
    lib.Upload.prototype.done = () => Promise.reject(new Error("bucket is down"))
    const container = files()
    await expect(run({ remove_after_upload: true }, { file: record }, container)).rejects.toThrow("bucket is down")
    lib.Upload.prototype.done = original
    expect(container.stored.has("file_1")).toBe(true)
  })

  it("will not send a stored file that was not uploaded to this run, nor from a webhook", async () => {
    const container = files({ file_1: Buffer.from("a"), file_9: Buffer.from("SECRET") })
    await expect(run({ file: { id: "file_9", filename: "x" } }, {}, container)).rejects.toThrow("not one of the files uploaded to this run")
    await expect(run({}, { file: { id: "file_9", filename: "x" } }, container)).rejects.toThrow("not one of the files uploaded to this run")
    await expect(run({}, { file: record }, container, { type: "webhook", data: { file: record } })).rejects.toThrow("only comes with a run an admin user starts")
    expect(uploads).toHaveLength(0)
  })

  it("still prefers inline content and a temporary file from an earlier node over an uploaded file", async () => {
    await run({ content: "hello", key: "a.txt" }, { file: record })
    expect(uploads[0].params.Body.toString()).toBe("hello")
    await expect(run({}, { file: record, file_path: "/not/managed/file" })).rejects.toThrow("file_path must point to a managed automation artifact")
  })

  it("says what is missing when there is nothing to send", async () => {
    await expect(run({}, {})).rejects.toThrow("provide content, an uploaded file")
  })

  it("can add a random suffix so files with the same name never overwrite each other", async () => {
    const first = (await run({ unique_key: true }, { file: record })).output.key as string
    const second = (await run({ unique_key: true }, { file: record })).output.key as string
    expect(first).toMatch(/^report-[0-9a-f]{8}\.pdf$/)
    expect(second).toMatch(/^report-[0-9a-f]{8}\.pdf$/)
    expect(second).not.toBe(first)
    expect(uploads.map((u) => u.params.Key)).toEqual([first, second])
    // off by default
    expect((await run({}, { file: record })).output.key).toBe("report.pdf")
  })
})

describe("uniqueKey", () => {
  it("goes before the extension, and after the name when there is none", () => {
    expect(uniqueKey("report.pdf", "ab")).toBe("report-ab.pdf")
    expect(uniqueKey("in/2026.11/report.final.pdf", "ab")).toBe("in/2026.11/report.final-ab.pdf")
    expect(uniqueKey("in/2026.11/README", "ab")).toBe("in/2026.11/README-ab")
    expect(uniqueKey(".env", "ab")).toBe(".env-ab")
    expect(uniqueKey("a.", "ab")).toBe("a.-ab")
    expect(uniqueKey("café-ünï.csv", "ab")).toBe("café-ünï-ab.csv")
  })
})
