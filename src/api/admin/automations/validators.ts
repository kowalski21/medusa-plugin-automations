import { CREDENTIAL_TYPES } from "../../../credential-definitions"
import { z } from "@medusajs/framework/zod"

const AutomationNode = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.string().min(1),
  parameters: z.record(z.string(), z.unknown()).optional(),
  options: z
    .object({
      max_retries: z.number().int().min(0).max(10).optional(),
      retry_backoff: z.enum(["fixed", "exponential"]).optional(),
      retry_interval: z.number().int().min(1).max(3600).optional(),
      timeout_seconds: z.number().int().min(1).max(3600).optional(),
    })
    .optional(),
  on_error: z.enum(["stop", "continue", "branch"]).optional(),
  pinned: z
    .object({ output: z.unknown() })
    .refine((p) => JSON.stringify(p.output ?? null).length <= 100_000, "Pinned data is limited to 100 KB")
    .optional(),
})

const AutomationConnection = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  output: z.string().min(1).optional(),
})

const AutomationGraph = z.object({
  nodes: z.array(AutomationNode).max(200),
  connections: z.array(AutomationConnection).max(1000),
  attachments: z.array(z.object({
    source: z.string().min(1),
    target: z.string().min(1),
    port: z.string().min(1),
  })).max(200).optional(),
})

const TriggerConfig = z.discriminatedUnion("type", [
  z.object({
    id: z.string().min(1).max(64).optional(),
    type: z.literal("event"),
    event: z.string().min(1),
    filter: z.string().max(2000).nullish(),
  }),
  z.object({
    id: z.string().min(1).max(64).optional(),
    type: z.literal("cron"),
    cron: z.string().min(1),
    timezone: z.string().nullish(),
  }),
  z.object({
    id: z.string().min(1).max(64).optional(),
    type: z.literal("webhook"),
    respond: z.enum(["immediately", "from_node"]).optional(),
  }),
])

const TriggerType = z.enum(["manual", "event", "webhook", "cron"])
const ExecutionMode = z.enum(["simple", "durable"])

export type AdminCreateAutomationType = z.infer<typeof AdminCreateAutomation>
export const AdminCreateAutomation = z.object({
  name: z.string().min(1),
  description: z.string().nullish(),
  is_active: z.boolean().optional(),
  trigger_type: TriggerType.optional(),
  execution_mode: ExecutionMode.optional(),
  /** Every way the automation starts. The `trigger_*` fields below describe a single one. */
  triggers: z.array(TriggerConfig).max(12).optional(),
  trigger_event: z.string().min(1).nullish(),
  trigger_cron: z.string().min(1).nullish(),
  error_automation_id: z.string().min(1).nullish(),
  trigger_timezone: z.string().min(1).nullish(),
  graph: AutomationGraph.optional(),
  variables: z.record(z.string(), z.unknown()).nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
})

export type AdminUpdateAutomationType = z.infer<typeof AdminUpdateAutomation>
export const AdminUpdateAutomation = AdminCreateAutomation.partial()

export type AdminRunAutomationType = z.infer<typeof AdminRunAutomation>
export const AdminRunAutomation = z.object({
  /** Passed to the automation as the trigger data. */
  data: z.unknown().optional(),
})

export type AdminRunNodeType = z.infer<typeof AdminRunNode>
export const AdminRunNode = z.object({
  validate_only: z.boolean().optional(),
  /** For a node that is not saved yet. */
  type: z.string().min(1).optional(),
  /** Unsaved settings to try instead of the saved ones. */
  parameters: z.record(z.string(), z.unknown()).optional(),
  /** Overrides where the input would come from. */
  input: z.unknown().optional(),
})

export type AdminDecideApprovalType = z.infer<typeof AdminDecideApproval>
export const AdminDecideApproval = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().max(2000).nullish(),
})

export type AdminBulkRunsType = z.infer<typeof AdminBulkRuns>
export const AdminBulkRuns = z.object({
  action: z.enum(["cancel", "delete"]),
  ids: z.array(z.string().min(1)).min(1).max(200),
})

const CredentialTypeEnum = z.enum(CREDENTIAL_TYPES)

export type AdminCreateCredentialType = z.infer<typeof AdminCreateCredential>
export const AdminCreateCredential = z.object({
  name: z.string().min(1).max(64),
  type: CredentialTypeEnum,
  description: z.string().max(500).nullish(),
  allowed_hosts: z.array(z.string()).max(50).nullish(),
  values: z.record(z.string(), z.string()),
})

export type AdminUpdateCredentialType = z.infer<typeof AdminUpdateCredential>
export const AdminUpdateCredential = z.object({
  check_connection: z.object({ bucket: z.string().trim().min(1).max(255).regex(/^[a-zA-Z0-9._-]+$/).optional() }).optional(),
  name: z.string().min(1).max(64).optional(),
  description: z.string().max(500).nullish(),
  allowed_hosts: z.array(z.string()).max(50).nullish(),
  /** Fields to change. A field that is left out or empty keeps its value; for a custom credential `null` removes it. */
  values: z.record(z.string(), z.string().nullable()).optional(),
})
