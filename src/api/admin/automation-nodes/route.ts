import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { listNodes } from "../../../nodes"

/** The node types an automation can use, for the editor's palette. */
export const GET = async (
  _req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  res.json({
    node_types: listNodes().map((node) => ({
      type: node.type,
      label: node.label,
      description: node.description ?? null,
      outputs: node.outputs ?? ["main"],
      outputs_from: node.outputsFrom ?? null,
      parameters: node.parameters ?? null,
      attachment_kind: node.attachmentKind ?? null,
      attachment_ports: node.attachmentPorts ?? [],
      durable_only: Boolean(node.durableOnly),
      simple_only: Boolean(node.simpleOnly),
    })),
  })
}
