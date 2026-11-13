import { Button, Text, Textarea, toast } from "@medusajs/ui"
import { useState } from "react"
import { useDecideApproval } from "../lib/api"
import { relativeTime } from "./run-status-dot"

type Props = {
  automationId: string
  runId: string
  title?: string
  message?: string | null
  /** The reminder, when the node has one. */
  remindAt?: string | null
  remindedAt?: string | null
  reminderError?: string | null
  onDecided?: () => void
}

/** The question a run asks, with a comment box and the Approve and Reject buttons. */
export function ApprovalForm({ automationId, runId, title, message, remindAt, remindedAt, reminderError, onDecided }: Props) {
  const [comment, setComment] = useState("")
  const decide = useDecideApproval()
  const send = (decision: "approved" | "rejected") =>
    decide.mutate(
      { automationId, runId, decision, comment },
      {
        onSuccess: () => {
          toast.success(decision === "approved" ? "Approved" : "Rejected")
          setComment("")
          onDecided?.()
        },
        onError: (error) => toast.error((error as Error).message),
      }
    )

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {title && <Text size="small" weight="plus">{title}</Text>}
      {message && <Text size="small" className="text-ui-fg-subtle" style={{ whiteSpace: "pre-wrap" }}>{message}</Text>}
      {remindedAt ? (
        <Text size="xsmall" className="text-ui-fg-subtle">
          Reminder sent {relativeTime(remindedAt)}
          {reminderError ? <span className="text-ui-fg-error"> · the email failed: {reminderError}</span> : null}
        </Text>
      ) : remindAt ? (
        <Text size="xsmall" className="text-ui-fg-subtle">Reminder {new Date(remindAt).toLocaleString()}</Text>
      ) : null}
      <Textarea
        rows={2}
        placeholder="Comment (optional)"
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      <div style={{ display: "flex", gap: 8 }}>
        <Button size="small" isLoading={decide.isPending && decide.variables?.decision === "approved"} disabled={decide.isPending} onClick={() => send("approved")}>
          Approve
        </Button>
        <Button size="small" variant="secondary" isLoading={decide.isPending && decide.variables?.decision === "rejected"} disabled={decide.isPending} onClick={() => send("rejected")}>
          Reject
        </Button>
      </div>
    </div>
  )
}
