import { z } from "@medusajs/framework/zod"

const Schema = z.record(z.string(), z.unknown())

/**
 * A change to how a workflow appears and what its input is expected to be.
 * A field that is left out stays as it is; `null` removes the override.
 */
export const AdminUpdateWorkflowOverride = z
  .object({
    label: z.string().trim().min(1).max(120).nullable().optional(),
    description: z.string().max(4000).nullable().optional(),
    category: z.string().trim().min(1).max(60).nullable().optional(),
    hidden: z.boolean().optional(),
    input: Schema.nullable().optional(),
    output: Schema.nullable().optional(),
    definitions: z.record(z.string(), Schema).nullable().optional(),
  })
  .strict()

export type AdminUpdateWorkflowOverrideType = z.infer<typeof AdminUpdateWorkflowOverride>
