import { posix } from "node:path"
import { MedusaError } from "@medusajs/framework/utils"
import type { SFTPWrapper } from "ssh2"
import { connectSftp, describeError } from "../../sftp-connection"
import type { NodeDefinition } from "../registry"
import { EXPORT_DESTINATION_KIND } from "./catalog-export"
import { isObject } from "./list-helpers"

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `sftp_destination: ${message}`)
}

type SftpParameters = { credential?: string; directory?: string; filename?: string; overwrite?: boolean }

/** A remote path made of a directory and a file name, with no way out of the directory. */
export function remotePath(directory: string | undefined, filename: string) {
  const dir = (directory ?? "").trim()
  const name = filename.trim()
  if (!name || /[\\/\0]/.test(name) || name === "." || name === "..") return fail("the file name must be a plain name without slashes")
  if (/\0/.test(dir) || dir.split("/").includes("..")) return fail("the directory must not contain \"..\"")
  return dir ? posix.join(dir, name) : name
}

const call = <T>(run: (done: (error: Error | null | undefined, value?: T) => void) => void) =>
  new Promise<T>((resolve, reject) => run((error, value) => error ? reject(error) : resolve(value as T)))

const exists = (sftp: SFTPWrapper, path: string) =>
  new Promise<boolean>((resolve, reject) => sftp.stat(path, (error) => {
    if (!error) return resolve(true)
    // SFTP status code 2 is "no such file".
    return (error as { code?: number }).code === 2 ? resolve(false) : reject(error)
  }))

export const catalogSftpDestination: NodeDefinition<SftpParameters> = {
  type: "catalog_sftp_destination",
  label: "SFTP Destination",
  description: "Uploads the export to an SFTP server. The file is written under a temporary name and renamed when complete, so a reader never sees half a file.",
  attachmentKind: EXPORT_DESTINATION_KIND,
  parameters: {
    type: "object",
    required: ["credential"],
    properties: {
      credential: {
        type: "string",
        "x-credential": true,
        "x-credential-type": "sftp",
        description: "Select an SFTP server under Automations > More > Credentials. The server must present the host key fingerprint saved there.",
      },
      directory: { type: "string", title: "Directory", description: "An existing directory on the server, such as /incoming or exports. Empty uses the login directory. It is not created." },
      filename: { type: "string", title: "File name", description: "Defaults to the export's file name." },
      overwrite: { type: "boolean", default: true, "x-show-default": true, title: "Replace an existing file", description: "Off fails the run if the file is already there." },
    },
  },
  check: ({ credential, directory, filename }) => [
    ...(typeof credential === "string" && credential.trim() ? [] : ["parameters.credential is required"]),
    ...(typeof directory === "string" && !directory.startsWith("=") && directory.split("/").includes("..") ? ["parameters.directory must not contain .."] : []),
    ...(typeof filename === "string" && !filename.startsWith("=") && /[\\/\0]/.test(filename) ? ["parameters.filename must not contain slashes"] : []),
  ],
  execute: async ({ parameters, input, credentials, container, signal }) => {
    if (!credentials) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "sftp_destination: credentials are not available here")
    if (!parameters.credential?.trim()) return fail("credential is required")
    if (!isObject(input) || typeof input.content !== "string" || typeof input.filename !== "string") return fail("it needs the content of an export")
    const target = remotePath(parameters.directory, parameters.filename?.trim() || input.filename)
    const content = Buffer.from(input.content, "utf8")
    const overwrite = parameters.overwrite !== false

    const connection = await connectSftp(await credentials.get(parameters.credential.trim()), container, signal)
    const { sftp } = connection
    const partial = `${target}.part`
    try {
      if (!overwrite && await exists(sftp, target)) return fail(`${target} already exists on ${connection.host}`)
      await call<void>((done) => sftp.writeFile(partial, content, { mode: 0o644 }, done))
      if (overwrite && await exists(sftp, target)) await call<void>((done) => sftp.unlink(target, done))
      await call<void>((done) => sftp.rename(partial, target, done))
    } catch (error) {
      await call<void>((done) => sftp.unlink(partial, done)).catch(() => undefined)
      if (error instanceof MedusaError) throw error
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `sftp_destination: could not write ${target} on ${connection.host}: ${describeError(error)}`)
    } finally {
      connection.close()
    }
    return { output: { host: connection.host, path: target, size_bytes: content.length }, logs: [`Uploaded ${target} to ${connection.host}`] }
  },
}
