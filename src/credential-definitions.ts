export type CredentialType = "bearer" | "basic" | "header" | "query" | "s3" | "custom"
export const CREDENTIAL_TYPES = ["bearer", "basic", "header", "query", "s3", "custom"] as const

export const credentialReference = (id: string) => `id:${id}`
export const credentialIdFromReference = (reference: string) =>
  reference.startsWith("id:") ? reference.slice(3) : undefined

export const CREDENTIAL_DEFINITIONS: { value: CredentialType; label: string; help: string; fields: { name: string; label: string; secret: boolean; boolean?: boolean; optional?: boolean; defaultValue?: string }[] }[] = [
  { value: "bearer", label: "Bearer token", help: "Sent as Authorization: Bearer <token>.", fields: [{ name: "token", label: "Token", secret: true }] },
  { value: "basic", label: "Basic auth", help: "A user name and password, sent as Authorization: Basic.", fields: [{ name: "username", label: "User name", secret: false }, { name: "password", label: "Password", secret: true }] },
  { value: "header", label: "Header", help: "One header, such as X-Api-Key.", fields: [{ name: "name", label: "Header name", secret: false }, { name: "value", label: "Value", secret: true }] },
  { value: "query", label: "Query parameter", help: "One parameter added to the URL, such as api_key.", fields: [{ name: "name", label: "Parameter name", secret: false }, { name: "value", label: "Value", secret: true }] },
  { value: "s3", label: "S3 account", help: "Connect to AWS S3 or an S3-compatible storage service.", fields: [
    { name: "endpoint", label: "S3 Endpoint", secret: false, optional: true },
    { name: "region", label: "Region", secret: false, optional: true, defaultValue: "us-east-1" },
    { name: "access_key_id", label: "Access Key ID", secret: false },
    { name: "secret_access_key", label: "Secret Access Key", secret: true },
    { name: "session_token", label: "Session token", secret: true, optional: true },
    { name: "force_path_style", label: "Force Path Style", secret: false, boolean: true, optional: true, defaultValue: "false" },
  ] },
  { value: "custom", label: "Custom", help: "Your own fields, used in nodes as {{ $credentials.Name.field }}.", fields: [] },
]

export const credentialDefinition = (type: CredentialType) =>
  CREDENTIAL_DEFINITIONS.find((definition) => definition.value === type)!
