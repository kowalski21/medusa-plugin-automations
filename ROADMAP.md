# Roadmap

Features that are planned but not built. Nothing here is promised for a date.

## AI Agent (returning)

An AI Agent node was built and then taken out before the first release, so it could be reviewed and hardened. It is in the git history. The design to bring back:

- **AI Agent** root node: gives a task to a language model that can call attached tools, with a limit on model calls and on tokens.
- **Model sub-nodes:** Anthropic (Claude) and OpenAI-compatible (OpenAI, local servers).
- **Read-only tools:** Query Data Tool (only the entities and fields you list) and HTTP GET Tool (one base URL, no redirects, address guard).
- **Propose Workflow Tool and Apply Agent Actions:** the agent proposes a change, a Human approval node shows it, and only workflows on an allow-list run after approval.
- **Starter templates:** an AI second opinion on high-value orders, and a morning digest of yesterday's store.

Before it returns:

- Show the approver the full proposed input, or refuse proposals larger than the summary cap, so the approval text never hides detail.
- Treat a model reply cut off by its token limit in the middle of a tool call as `stopped`, and do not run the partial call.
- Give `stopped` runs a clear path for proposals already made, or drop them on purpose.
- Memory between runs and streaming.

## Flow editor

- Test unsaved changes (a test run uses the saved version).
- Cancel a running test.
- Edit nested catalog fields without JSON.

## Durable mode

- Nested and conditional durable loops, and parallel loop iterations.
- Pruning of old durable versions.

## Access control

- Per-permission access control on the admin routes, including who may use which credential.

## Other ideas

- Messaging nodes (Slack, Telegram, WhatsApp), an inbound email or form trigger, and Stripe or carrier nodes. Today these go through email or the generic HTTP node.
- Archiving a processed file.
- Running another automation as an agent tool.
