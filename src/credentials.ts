import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto"
import { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { AUTOMATION_MODULE } from "./types"
import { credentialDefinition, credentialIdFromReference, type CredentialType } from "./credential-definitions"

/**
 * Credentials keep secrets (API keys, passwords) out of the graph. A node refers to one by ID or name
 * (`credential` on the HTTP request node, `$credentials.Name.field` in an expression), so exports,
 * versions and run logs never contain the secret. The values are encrypted at rest and are never
 * sent back by the API.
 */

export { CREDENTIAL_TYPES } from "./credential-definitions"
export type { CredentialType } from "./credential-definitions"

export const MAX_CUSTOM_FIELDS = 20
export const MAX_VALUE_LENGTH = 8_000
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/
const FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

export type CredentialValues = Record<string, string>

// ---- encryption ---------------------------------------------------------------------------------

const VERSION = "v1"

/**
 * The 32-byte key: `AUTOMATIONS_ENCRYPTION_KEY` (64 hex characters, or any passphrase), else the app's
 * `JWT_SECRET`. Credentials cannot be saved or read without one of them.
 */
function keyFrom(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env.AUTOMATIONS_ENCRYPTION_KEY?.trim() || env.JWT_SECRET?.trim()
  if (!raw) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Credentials need an encryption key: set AUTOMATIONS_ENCRYPTION_KEY (a long random string, such as the output of `openssl rand -hex 32`) and restart"
    )
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex")
  // a passphrase is stretched; the salt is fixed so the same key always gives the same result
  return scryptSync(raw, "medusa-plugin-automations:credentials", 32)
}

/** Whether an encryption key is set, so credentials can be saved and used. */
export function encryptionReady(env?: NodeJS.ProcessEnv): boolean {
  try {
    keyFrom(env)
    return true
  } catch {
    return false
  }
}

export function encryptValues(values: CredentialValues, env?: NodeJS.ProcessEnv): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", keyFrom(env), iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()])
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":")
}

export function decryptValues(text: string, env?: NodeJS.ProcessEnv): CredentialValues {
  const [version, iv, tag, body] = String(text).split(":")
  if (version !== VERSION || !iv || !tag || !body) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The stored credential is not in a format this version understands")
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyFrom(env), Buffer.from(iv, "base64"))
    decipher.setAuthTag(Buffer.from(tag, "base64"))
    const plain = Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8")
    return JSON.parse(plain) as CredentialValues
  } catch (error) {
    if (error instanceof MedusaError) throw error
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "A stored credential could not be decrypted: the encryption key is not the one it was saved with"
    )
  }
}

// ---- validation ---------------------------------------------------------------------------------

/** What is wrong with a credential's values for its type, as messages. */
export function checkValues(type: CredentialType, values: Record<string, unknown>, { partial = false } = {}): string[] {
  const problems: string[] = []
  const entries = Object.entries(values)
  for (const [key, value] of entries) {
    if (typeof value !== "string") problems.push(`${key}: must be text`)
    else if (value.length > MAX_VALUE_LENGTH) problems.push(`${key}: is longer than ${MAX_VALUE_LENGTH} characters`)
  }

  if (type === "custom") {
    for (const [key] of entries) if (!FIELD_PATTERN.test(key)) problems.push(`${key}: field names use letters, digits and _, and do not start with a digit`)
    if (entries.length > MAX_CUSTOM_FIELDS) problems.push(`at most ${MAX_CUSTOM_FIELDS} fields`)
    if (!partial && !entries.length) problems.push("add at least one field")
    return problems
  }

  const fields = credentialDefinition(type).fields
  for (const [key] of entries) {
    const field = fields.find((entry) => entry.name === key)
    if (!field) problems.push(`${key}: ${type} credentials have ${fields.map((entry) => entry.name).join(" and ")}`)
    else if (field.boolean && !["true", "false"].includes(String(values[key]))) problems.push(`${key}: must be true or false`)
  }
  if (!partial) {
    for (const field of fields) if (!field.optional && !values[field.name]) problems.push(`${field.name}: is required`)
  }

  if (type === "s3") {
    if (values.endpoint) {
      try {
        const endpoint = new URL(String(values.endpoint))
        if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
          problems.push("endpoint: use an http or https URL without credentials, query, or fragment")
        }
      } catch {
        problems.push("endpoint: must be a valid URL")
      }
    }
  }

  if (type === "sftp") {
    if (values.host !== undefined && !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$|^[0-9a-fA-F:]+$/.test(String(values.host).trim())) {
      problems.push("host: use a host name or an IP address, without a scheme or a port")
    }
    if (values.port !== undefined && !(/^\d{1,5}$/.test(String(values.port)) && Number(values.port) >= 1 && Number(values.port) <= 65535)) {
      problems.push("port: must be a number from 1 to 65535")
    }
    if (values.host_key_sha256 !== undefined && !SHA256_FINGERPRINT.test(String(values.host_key_sha256).trim())) {
      problems.push("host_key_sha256: use the SHA256:... fingerprint printed by ssh-keygen -lf")
    }
    if (!partial && !values.password && !values.private_key) problems.push("password: set a password or a private key")
  }

  if ((type === "header" || type === "query") && typeof values.name === "string" && values.name && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(values.name)) {
    problems.push("name: is not a valid header or parameter name")
  }
  return problems
}

// ---- using a credential -------------------------------------------------------------------------

export type LoadedCredential = {
  id: string
  name: string
  type: CredentialType
  values: CredentialValues
  /** Where the HTTP request node may send it; empty or missing means anywhere. */
  allowed_hosts: string[]
}

/** What `ssh-keygen -lf` prints: SHA256, then the 32-byte digest in unpadded base64. */
export const SHA256_FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}=?$/

const HOST_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

/** What is wrong with a list of allowed hosts, as messages. */
export function checkHosts(hosts: unknown): string[] {
  if (hosts === undefined || hosts === null) return []
  if (!Array.isArray(hosts)) return ["allowed_hosts: must be a list"]
  if (hosts.length > 50) return ["allowed_hosts: at most 50"]
  return hosts.flatMap((host) =>
    typeof host === "string" && HOST_PATTERN.test(host.trim().toLowerCase()) ? [] : [`allowed_hosts: "${String(host)}" is not a host name (use api.example.com or *.example.com)`]
  )
}

/** Whether a host may receive the credential: any host when none are listed, else an exact or `*.` match. */
export function hostAllowed(credential: Pick<LoadedCredential, "allowed_hosts">, hostname: string): boolean {
  const hosts = credential.allowed_hosts ?? []
  if (!hosts.length) return true
  const host = hostname.toLowerCase()
  return hosts.some((entry) => {
    const pattern = entry.trim().toLowerCase()
    return pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1 : host === pattern
  })
}

/** What a credential adds to an HTTP request. `custom` credentials have no fixed shape, so they add nothing. */
export function authFor(credential: Pick<LoadedCredential, "type" | "values" | "name">): { headers: Record<string, string>; query: Record<string, string> } {
  const { type, values } = credential
  switch (type) {
    case "bearer":
      return { headers: { authorization: `Bearer ${values.token}` }, query: {} }
    case "basic":
      return { headers: { authorization: `Basic ${Buffer.from(`${values.username}:${values.password}`).toString("base64")}` }, query: {} }
    case "header":
      return { headers: { [String(values.name).toLowerCase()]: values.value }, query: {} }
    case "query":
      return { headers: {}, query: { [values.name]: values.value } }
    default:
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Credential "${credential.name}" is a custom credential, which has no fixed use. Read its fields with $credentials["${credential.name}"].field instead`
      )
  }
}

/** The names a node's settings read with `$credentials.Name`, `$credentials["Name"]` or `$credentials['Name']`. */
export function credentialRefs(value: unknown): string[] {
  let text: string
  try {
    text = JSON.stringify(value) ?? ""
  } catch {
    return []
  }
  const found = new Set<string>()
  // inside JSON the quotes of `["Name"]` are escaped as \"
  const pattern = /\$credentials(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*\\?["']([^"'\\\]]+)\\?["']\s*\])/g
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) found.add(match[1] ?? match[2])
  return [...found]
}

/**
 * The credentials one run uses. Each is read and decrypted the first time it is asked for. The
 * session remembers every secret it handed out, so `redact` can take them out of what is written to
 * the run log, whichever node used them.
 */
export class CredentialSession {
  private cache = new Map<string, LoadedCredential>()
  private secrets = new Set<string>()

  constructor(private readonly container: MedusaContainer) {}

  async get(name: string): Promise<LoadedCredential> {
    const hit = this.cache.get(name)
    if (hit) return hit
    const service: any = this.container.resolve(AUTOMATION_MODULE)
    const id = credentialIdFromReference(name)
    const [row] = await service.listAutomationCredentials(id === undefined ? { name } : { id }, { take: 1 })
    if (!row) throw new MedusaError(MedusaError.Types.NOT_FOUND, `Credential "${name}" does not exist. Add it under Automations > More > Credentials`)
    const credential: LoadedCredential = {
      id: row.id,
      name: row.name,
      type: row.type,
      values: decryptValues(row.data),
      allowed_hosts: Array.isArray(row.allowed_hosts) ? row.allowed_hosts : [],
    }
    this.cache.set(name, credential)
    for (const value of Object.values(credential.values)) if (value.length >= 4) this.secrets.add(value)
    // the same value in the form an Authorization header carries it in
    for (const header of Object.values(authForSafe(credential).headers)) this.secrets.add(header)
    return credential
  }

  /** `$credentials` for expressions: the fields of every credential these settings name. */
  async forSettings(settings: unknown): Promise<Record<string, CredentialValues>> {
    const out: Record<string, CredentialValues> = {}
    for (const name of credentialRefs(settings)) out[name] = (await this.get(name)).values
    return out
  }

  /** Private encrypted checkpoints carry redactions into isolated durable steps. */
  checkpointSecrets(): string[] { return [...this.secrets] }
  restoreSecrets(values: string[]): void { for (const value of values) this.secrets.add(value) }

  /** Replaces every secret handed out so far, wherever it appears in the value. Returns a copy. */
  redact = <T>(value: T): T => {
    if (!this.secrets.size) return value
    // longest first, so a secret that contains another is replaced whole
    const secrets = [...this.secrets].sort((a, b) => b.length - a.length)
    const clean = (v: unknown): unknown => {
      if (typeof v === "string") {
        let out = v
        for (const secret of secrets) if (out.includes(secret)) out = out.split(secret).join(REDACTED)
        return out
      }
      if (Array.isArray(v)) return v.map(clean)
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]))
      return v
    }
    return clean(value) as T
  }
}

export const REDACTED = "[credential]"

function authForSafe(credential: LoadedCredential): { headers: Record<string, string> } {
  try {
    return authFor(credential)
  } catch {
    return { headers: {} }
  }
}

/** The credentials the automations use, by name, with the automations that use them. */
export function credentialUsage(automations: { id: string; name: string; graph: unknown }[]): Map<string, { id: string; name: string }[]> {
  const usage = new Map<string, { id: string; name: string }[]>()
  const note = (name: string, automation: { id: string; name: string }) => {
    const list = usage.get(name) ?? []
    if (!list.some((a) => a.id === automation.id)) list.push({ id: automation.id, name: automation.name })
    usage.set(name, list)
  }
  for (const automation of automations) {
    const nodes = ((automation.graph as { nodes?: { parameters?: Record<string, unknown> }[] } | null)?.nodes ?? [])
    for (const node of nodes) {
      const parameters = node.parameters ?? {}
      for (const name of credentialRefs(parameters)) note(name, automation)
      if (typeof parameters.credential === "string" && parameters.credential && !parameters.credential.startsWith("=")) note(parameters.credential, automation)
    }
  }
  return usage
}
