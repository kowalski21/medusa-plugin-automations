/** Display APIs must not load or transfer private encrypted execution payloads. */
export const PUBLIC_RUN_FIELDS = [
  "id", "automation_id", "status", "error", "execution_mode", "version", "trigger", "node_runs",
  "waiting_until", "wait_step_id", "transaction_id", "created_at", "finished_at", "scope_id", "loop_id", "iteration",
] as const
