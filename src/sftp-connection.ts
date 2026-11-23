import { Client, type SFTPWrapper } from "ssh2"
import { MedusaError } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { checkValues, hostAllowed, SHA256_FINGERPRINT, type LoadedCredential } from "./credentials"
import { resolveAllowedHost } from "./nodes/builtin/http-request"

const CONNECT_TIMEOUT_MS = 15_000

/** `SHA256:<base64>` as the lowercase hex ssh2 reports a host key's digest in. */
export const fingerprintToHex = (fingerprint: string) =>
  Buffer.from(fingerprint.trim().slice("SHA256:".length), "base64").toString("hex")

export type SftpConnection = { sftp: SFTPWrapper; host: string; close: () => void }

/**
 * Opens an SFTP session for an `sftp` credential. The host name is resolved with the same rules as the HTTP
 * request node (no metadata endpoints, never this server), the connection goes to the address that was
 * checked, and the server must present the host key the credential names: without it nothing is sent, not
 * even a password.
 */
export async function connectSftp(
  credential: LoadedCredential, container: MedusaContainer | undefined, signal?: AbortSignal
): Promise<SftpConnection> {
  const { values } = credential
  if (credential.type !== "sftp") throw new MedusaError(MedusaError.Types.INVALID_DATA, "Select an SFTP server credential")
  const problems = checkValues("sftp", values)
  if (problems.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, problems.join("; "))
  if (!SHA256_FINGERPRINT.test(values.host_key_sha256.trim())) throw new MedusaError(MedusaError.Types.INVALID_DATA, "The host key fingerprint is not valid")
  const host = values.host.trim()
  const port = Number(values.port || 22)
  if (!hostAllowed(credential, host)) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `This SFTP server credential does not allow host ${host}`)
  const [address] = await resolveAllowedHost(host, port, container, "sftp")
  const expected = fingerprintToHex(values.host_key_sha256)

  const client = new Client()
  const close = () => client.end()
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "sftp: the run was cancelled"))
      if (signal?.aborted) return abort()
      signal?.addEventListener("abort", abort, { once: true })
      client.once("ready", () => { signal?.removeEventListener("abort", abort); resolve() })
      client.once("error", (error) => { signal?.removeEventListener("abort", abort); reject(error) })
      client.connect({
        host: address, port, username: values.username,
        ...(values.password ? { password: values.password } : {}),
        ...(values.private_key ? { privateKey: values.private_key, ...(values.passphrase ? { passphrase: values.passphrase } : {}) } : {}),
        hostHash: "sha256",
        // The digest of the key the server presents, checked before authentication, so credentials are never sent to an impostor.
        hostVerifier: (hash: string) => hash.toLowerCase() === expected,
        readyTimeout: CONNECT_TIMEOUT_MS,
        keepaliveInterval: 10_000,
      })
    })
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => client.sftp((error, session) => error ? reject(error) : resolve(session)))
    return { sftp, host, close }
  } catch (error) {
    client.end()
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `sftp: could not connect to ${host}:${port}: ${describeError(error)}`)
  }
}

/** The part of an ssh2 error that helps, without echoing anything the server could have sent back. */
export const describeError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  if (/handshake|host key|verif/i.test(message)) return "the server's host key does not match the fingerprint in the credential"
  if (/authentication/i.test(message)) return "authentication failed"
  return message.replace(/\s+/g, " ").slice(0, 200)
}
