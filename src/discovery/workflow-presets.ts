import type { JsonSchema } from "./schema"

export type WorkflowPreset = {
  label?: string
  category?: string
  defaults?: Record<string, unknown>
  input?: JsonSchema
  inputProperties?: Record<string, JsonSchema>
  output?: JsonSchema
  definitions?: Record<string, JsonSchema>
  /** Restrict execution to specific automation IDs, including manual trials. */
  allowedAutomations?: string[]
  allowedTrialActors?: string[]
  requireApproval?: boolean
  disabled?: boolean
  /** Only enable for workflows whose side effects are safe to repeat. */
  retrySafe?: boolean
}
const presets = new Map<string, WorkflowPreset>()
for (const [category, actions] of Object.entries({
  Orders: {
    "create-orders": "Create order (draft by default)",
    "complete-order-workflow": "Complete order",
    "cancel-order": "Cancel order",
  },
  Fulfillment: {
    "create-order-fulfillment": "Create fulfillment",
    "create-order-shipment": "Create shipment",
    "mark-order-fulfillment-as-delivered-workflow": "Mark as delivered",
  },
  Payments: { "capture-payment-workflow": "Capture payment", "refund-payment-workflow": "Refund payment" },
  Customers: {
    "create-customers": "Create customers",
    "update-customers": "Update customers",
    "link-customers-to-customer-group": "Manage group members",
  },
  Marketing: { "create-promotions": "Create promotions" },
  Catalog: { "update-products": "Update products" },
  Inventory: {
    "update-inventory-levels-workflow": "Update inventory",
    "create-reservations-workflow": "Create reservations",
  },
  Returns: { "begin-return-order": "Start return" },
})) {
  for (const [id, label] of Object.entries(actions)) presets.set(id, { category, label })
}
// The draft orders API supplies this flag in addition to the published DTO.
presets.get("create-orders")!.inputProperties = { is_draft_order: { type: "boolean" } }
presets.get("create-orders")!.defaults = { is_draft_order: true, status: "draft" }
presets.get("create-promotions")!.defaults = {
  promotionsData: [
    {
      code: "=AUTO-{{ $execution.id }}",
      type: "standard",
      status: "draft",
      application_method: { type: "percentage", target_type: "items", allocation: "across", value: 10 },
    },
  ],
}
presets.get("create-customers")!.defaults = { customersData: [{ email: "={{ $json.email }}" }] }
presets.get("create-order-fulfillment")!.defaults = {
  order_id: "={{ $json.id }}",
  items: "={{ $json.items.map(item => ({ id: item.id, quantity: item.quantity })) }}",
}
presets.get("cancel-order")!.defaults = { order_id: "={{ $json.id }}" }

export function registerWorkflowPreset(id: string, preset: WorkflowPreset) {
  presets.set(id, { ...presets.get(id), ...preset })
}
export const workflowPreset = (id: string) => presets.get(id)

export function authorizeWorkflow(id: string, owner?: string, approved = false, preview = false) {
  const policy = presets.get(id)
  if (
    policy?.disabled ||
    (policy?.allowedAutomations && (!owner || !policy.allowedAutomations.includes(owner)))
  ) {
    throw new Error(`Workflow "${id}" is not permitted for this automation`)
  }
  if (!preview && policy?.requireApproval && !approved)
    throw new Error("Workflow requires a direct approved branch from Human approval")
}
