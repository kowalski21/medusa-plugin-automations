export type CredentialType = "bearer" | "basic" | "header" | "query" | "s3" | "sftp" | "custom"
export const CREDENTIAL_TYPES = ["bearer", "basic", "header", "query", "s3", "sftp", "custom"] as const

export const credentialReference = (id: string) => `id:${id}`
export const credentialIdFromReference = (reference: string) =>
  reference.startsWith("id:") ? reference.slice(3) : undefined

export const CREDENTIAL_DEFINITIONS: { value: CredentialType; label: string; help: string; fields: { name: string; label: string; secret: boolean; boolean?: boolean; multiline?: boolean; optional?: boolean; defaultValue?: string; help?: string }[] }[] = [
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
  { value: "sftp", label: "SFTP server", help: "Upload files to an SFTP server. The server's host key is checked against the fingerprint you give, so a server that cannot prove who it is is never sent a file.", fields: [
    { name: "host", label: "Host", secret: false },
    { name: "port", label: "Port", secret: false, optional: true, defaultValue: "22" },
    { name: "username", label: "User name", secret: false },
    { name: "password", label: "Password", secret: true, optional: true },
    { name: "private_key", label: "Private key", secret: true, multiline: true, optional: true, help: "OpenSSH or PEM text. Use this or a password." },
    { name: "passphrase", label: "Key passphrase", secret: true, optional: true },
    { name: "host_key_sha256", label: "Host key fingerprint", secret: false, help: "SHA256:... as printed by ssh-keygen -lf. Get it with: ssh-keyscan -t ed25519 host | ssh-keygen -lf -" },
  ] },
  { value: "custom", label: "Custom", help: "Your own fields, used in nodes as {{ $credentials.Name.field }}.", fields: [] },
]

export const credentialDefinition = (type: CredentialType) =>
  CREDENTIAL_DEFINITIONS.find((definition) => definition.value === type)!
