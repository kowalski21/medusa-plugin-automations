import { ChevronLeft } from "@medusajs/icons"
import { Container, Heading, Text } from "@medusajs/ui"
import { Link } from "react-router-dom"
import { ApprovalForm } from "../../../components/approval-form"
import { Countdown } from "../../../components/flow/countdown"
import { JsonView } from "../../../components/flow/json-view"
import { useApprovals } from "../../../lib/api"

/** Runs that wait for a person to approve or reject. */
const ApprovalsPage = () => {
  const { data, isLoading, error } = useApprovals()
  const approvals = data?.approvals ?? []

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <div>
          <Link to="/automations" className="text-ui-fg-subtle flex items-center gap-x-1" style={{ fontSize: 12 }}>
            <ChevronLeft /> Automations
          </Link>
          <Heading>Approvals</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Runs waiting for someone to approve or reject them.
          </Text>
        </div>
      </div>

      {isLoading ? (
        <Text size="small" className="text-ui-fg-subtle px-6 py-4">Loading…</Text>
      ) : error ? (
        <Text size="small" className="text-ui-fg-error px-6 py-4">{(error as Error).message}</Text>
      ) : approvals.length === 0 ? (
        <Text size="small" className="text-ui-fg-subtle px-6 py-8">Nothing is waiting for approval.</Text>
      ) : (
        approvals.map((approval) => (
          <div key={`${approval.run_id}:${approval.node_id}`} className="flex flex-col gap-y-3 px-6 py-4">
            <div className="flex items-center justify-between gap-x-4">
              <Link to={`/automations/${approval.automation_id}?run=${approval.run_id}`} className="text-ui-fg-interactive" style={{ fontSize: 13 }}>
                {approval.automation_name} · {approval.node_name}
              </Link>
              <Text size="xsmall" className="text-ui-fg-subtle">
                asked {new Date(approval.requested_at).toLocaleString()}
                {approval.expires_at ? <> · <Countdown until={approval.expires_at} prefix="times out in " /></> : null}
              </Text>
            </div>
            <ApprovalForm
              automationId={approval.automation_id}
              runId={approval.run_id}
              title={approval.title}
              message={approval.message}
              remindAt={approval.remind_at}
              remindedAt={approval.reminded_at}
              reminderError={approval.reminder_error}
            />
            <details>
              <summary className="cursor-pointer text-ui-fg-subtle" style={{ fontSize: 12 }}>Data the run has</summary>
              <div style={{ marginTop: 6 }}><JsonView value={approval.input} /></div>
            </details>
          </div>
        ))
      )}
    </Container>
  )
}

export default ApprovalsPage
