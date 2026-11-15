import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { MedusaContainer } from "@medusajs/framework/types"
import AutomationModuleService from "../modules/automation/service"
import { sendNotifications } from "../notify"
import { AUTOMATION_MODULE, NodeRun } from "../types"

export const APPROVAL_REMINDER_EVENT = "automation.approval.reminder"

const BATCH_SIZE = 500

/**
 * Reminds about approvals that nobody has decided by their `remind_at`. The approval is marked
 * as reminded first, so a reminder is raised once even if sending it fails (the failure is kept
 * on the approval as `reminder_error`). Each reminder raises the event `automation.approval.reminder`
 * and, when the node names recipients, sends an email through the notification module.
 * Returns how many were raised.
 */
export async function sendDueReminders(container: MedusaContainer, now = new Date()): Promise<number> {
  const service: AutomationModuleService = container.resolve(AUTOMATION_MODULE)
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  const waiting = await service.listAutomationRuns(
    { status: "waiting", reminder_at: { $lte: now } },
    { take: BATCH_SIZE, order: { reminder_at: "ASC" } }
  )
  let sent = 0

  for (const listed of waiting) {
    const due = (item: NodeRun) =>
      item.status === "waiting" &&
      item.pending?.kind === "approval" &&
      item.pending.remind_at &&
      !item.pending.reminded_at &&
      new Date(item.pending.remind_at).getTime() <= now.getTime()
    if (!((listed.node_runs as { items?: NodeRun[] } | null)?.items ?? []).some(due)) continue

    const claimed = await service.mutateRun(listed.id, (run) => {
      const items: NodeRun[] = [...(run.node_runs?.items ?? [])]
      const index = items.findIndex(due)
      if (run.status !== "waiting" || index < 0 || !run.reminder_at || new Date(run.reminder_at) > now) return { value: null }
      const approval = items[index]
      items[index] = { ...approval, pending: { ...approval.pending!, reminded_at: now.toISOString() } }
      return { value: { run, approval }, patch: { node_runs: { items }, reminder_at: null } }
    })
    if (!claimed) continue
    const { run, approval } = claimed
    const pending = approval.pending!
    sent++

    const automation = await service.retrieveAutomation(run.automation_id).catch(() => null)
    const data = {
      run_id: run.id,
      automation_id: run.automation_id,
      automation_name: automation?.name ?? run.automation_id,
      node_id: approval.node_id,
      title: pending.title,
      message: pending.message ?? null,
      expires_at: run.waiting_until ?? null,
    }

    try {
      await container.resolve(Modules.EVENT_BUS).emit({ name: APPROVAL_REMINDER_EVENT, data })
    } catch (error) {
      logger.error(`Automation run ${run.id}: could not raise ${APPROVAL_REMINDER_EVENT}: ${(error as Error).message}`)
    }

    if (pending.remind_to?.length) {
      try {
        await sendNotifications(container, {
          to: pending.remind_to,
          template: pending.remind_template,
          data,
          content: pending.remind_template
            ? undefined
            : {
                subject: `Reminder: ${pending.title}`,
                text: `${pending.message ? `${pending.message}\n\n` : ""}"${pending.title}" in ${data.automation_name} is waiting for a decision. Approve or reject it in the admin under Automations > Approvals.${
                  data.expires_at ? ` It times out ${new Date(data.expires_at).toUTCString()}.` : ""
                }`,
              },
          resource_id: run.id,
          label: "approval reminder",
        })
      } catch (error) {
        const message = (error as Error).message
        logger.error(`Automation run ${run.id}: ${message}`)
        await service.mutateRun(run.id, (current) => {
          const fresh: NodeRun[] = [...(current.node_runs?.items ?? [])]
          const at = fresh.findIndex((item) => item.node_id === approval.node_id && item.status === "waiting")
          if (at < 0) return { value: undefined }
          fresh[at] = { ...fresh[at], pending: { ...fresh[at].pending!, reminder_error: message } }
          return { value: undefined, patch: { node_runs: { items: fresh } } }
        })
      }
    }
  }

  return sent
}
