import AutomationModuleService from "../../../modules/automation/service"
import {
  CREDENTIAL_FIELDS,
  CredentialType,
  CredentialValues,
  PLAIN_FIELDS,
  credentialUsage,
  decryptValues,
} from "../../../credentials"

export type CredentialView = {
  id: string
  name: string
  type: CredentialType
  description: string | null
  allowed_hosts: string[]
  /** The fields it has. Secret ones are only reported as set; the name of a header or a user name is shown. */
  fields: { name: string; secret: boolean; value?: string }[]
  /** Set when the stored values cannot be read, such as after the encryption key changed. */
  unreadable?: string
  used_by: { id: string; name: string }[]
  created_at: string
  updated_at: string
}

/** A credential as the API shows it: never with a secret value. */
export function viewOf(row: any, usedBy: { id: string; name: string }[]): CredentialView {
  let fields: CredentialView["fields"] = []
  let unreadable: string | undefined
  try {
    const values = decryptValues(row.data)
    const names = row.type === "custom" ? Object.keys(values) : CREDENTIAL_FIELDS[row.type as Exclude<CredentialType, "custom">]
    fields = names
      .filter((name) => values[name] !== undefined)
      .map((name) => {
        const plain = row.type !== "custom" && PLAIN_FIELDS.has(name)
        return { name, secret: !plain, ...(plain ? { value: values[name] } : {}) }
      })
  } catch (error) {
    unreadable = (error as Error).message
  }
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    description: row.description ?? null,
    allowed_hosts: Array.isArray(row.allowed_hosts) ? row.allowed_hosts : [],
    fields,
    ...(unreadable ? { unreadable } : {}),
    used_by: usedBy,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export async function usageOf(service: AutomationModuleService) {
  const automations = await service.listAutomations({}, { select: ["id", "name", "graph"], take: 5000 })
  return credentialUsage(automations as any)
}

export const cleanHosts = (hosts: unknown): string[] =>
  Array.isArray(hosts) ? [...new Set(hosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean))] : []

export type { CredentialValues }
