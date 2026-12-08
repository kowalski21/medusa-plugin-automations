import { ChevronLeft } from "@medusajs/icons"
import { withAutomationQueryClient } from "../../../components/query-provider"
import { Badge, Container, Heading, StatusBadge, Text } from "@medusajs/ui"
import { Link } from "react-router-dom"
import { ApprovalForm } from "../../../components/approval-form"
import { Countdown } from "../../../components/flow/countdown"
import { ErrorAlert } from "../../../components/flow/error-alert"
import { JsonView } from "../../../components/flow/json-view"
import { useApprovals } from "../../../lib/api"

/** Runs that wait for a person to approve or reject. */
const ApprovalsPage = () => {
  const { data, isLoading, error } = useApprovals()
  const approvals = data?.approvals ?? []

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-5">
        <Link to="/automations" className="text-ui-fg-subtle flex items-center gap-x-1" style={{ fontSize: 12, marginBottom: 12 }}>
          <ChevronLeft /> Automations
        </Link>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16 }}>
          <div>
            <Heading>Approvals</Heading>
            <Text size="small" className="text-ui-fg-subtle" style={{ marginTop: 4 }}>
              Review pending requests and record the decision with its context.
            </Text>
          </div>
          {approvals.length > 0 && <Badge color="orange">{approvals.length} waiting</Badge>}
        </div>
      </div>

      {isLoading ? (
        <Text size="small" className="text-ui-fg-subtle px-6 py-8">Loading approval requests…</Text>
      ) : error ? (
        <div className="px-6 py-4"><ErrorAlert>{(error as Error).message}</ErrorAlert></div>
      ) : approvals.length === 0 ? (
        <div className="px-6 py-12" style={{ textAlign: "center" }}>
          <div aria-hidden="true" style={{ fontSize: 28, marginBottom: 8 }}>✓</div>
          <Heading level="h2">You’re all caught up</Heading>
          <Text size="small" className="text-ui-fg-subtle" style={{ marginTop: 4 }}>There are no automation approvals waiting right now.</Text>
        </div>
      ) : (
        <div className="px-6 pb-6" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {approvals.map((approval) => (
            <article
              key={`${approval.run_id}:${approval.node_id}`}
              className="border border-ui-border-base bg-ui-bg-base"
              style={{ borderRadius: 12, overflow: "hidden", boxShadow: "0 2px 8px rgba(15, 23, 42, .04)" }}
            >
              <div style={{ padding: "18px 20px 16px", borderBottom: "1px solid var(--border-base, #e4e4e7)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
                  <div>
                    <Text size="xsmall" weight="plus" className="text-ui-fg-subtle" style={{ letterSpacing: ".08em", textTransform: "uppercase" }}>
                      Approval request
                    </Text>
                    <Heading level="h2" style={{ marginTop: 6 }}>{approval.title || "Approval required"}</Heading>
                    {approval.message && <Text size="small" className="text-ui-fg-subtle" style={{ marginTop: 5, whiteSpace: "pre-wrap" }}>{approval.message}</Text>}
                  </div>
                  <StatusBadge color="orange">Waiting for review</StatusBadge>
                </div>
                <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px 18px", marginTop: 16 }}>
                  <div>
                    <Text size="xsmall" className="text-ui-fg-muted">AUTOMATION</Text>
                    <div style={{ marginTop: 3 }}>
                      <Link to={`/automations/${approval.automation_id}?run=${approval.run_id}`} className="text-ui-fg-interactive" style={{ fontSize: 13, fontWeight: 500 }}>
                        {approval.automation_name}
                      </Link>
                    </div>
                  </div>
                  <div style={{ color: "var(--fg-muted, #a1a1aa)" }}>→</div>
                  <div>
                    <Text size="xsmall" className="text-ui-fg-muted">STEP</Text>
                    <div style={{ marginTop: 3 }}><Text size="small" weight="plus">{approval.node_name}</Text></div>
                  </div>
                  <div style={{ marginLeft: "auto", textAlign: "right" }}>
                    <Text size="xsmall" className="text-ui-fg-subtle">Asked {new Date(approval.requested_at).toLocaleString()}</Text>
                    {approval.expires_at && <Text size="xsmall" className="text-ui-fg-error" style={{ display: "block", marginTop: 3 }}><Countdown until={approval.expires_at} prefix="Times out in " /></Text>}
                  </div>
                </div>
              </div>

              <div style={{ padding: "16px 20px 12px" }}>
                <ApprovalForm
                  automationId={approval.automation_id}
                  runId={approval.run_id}
                  title={undefined}
                  message={undefined}
                  remindAt={approval.remind_at}
                  remindedAt={approval.reminded_at}
                  reminderError={approval.reminder_error}
                />
                <details style={{ marginTop: 14, borderTop: "1px solid var(--border-base, #e4e4e7)", paddingTop: 12 }}>
                  <summary className="cursor-pointer text-ui-fg-subtle" style={{ fontSize: 12, fontWeight: 500 }}>Run data</summary>
                  <div style={{ marginTop: 10 }}><JsonView value={approval.input} /></div>
                </details>
              </div>
            </article>
          ))}
        </div>
      )}
    </Container>
  )
}

export default withAutomationQueryClient(ApprovalsPage)
