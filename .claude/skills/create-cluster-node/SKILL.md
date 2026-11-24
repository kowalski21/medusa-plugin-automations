---
name: create-cluster-node
description: Build a cluster node for medusa-plugin-automations, either a new cluster root (a node that owns a job and calls attached sub-nodes through ports, like Price Sync, Catalog Export or AI Agent) or a new sub-node for an existing root (a source, mapping, validator, format, destination, model or agent tool). Use when asked to add a sub-node, a validator, a source or destination, an agent tool, or a new sync, import or export root.
---

# Create a cluster node

Read `create-automation-node` first. Everything in it (definition shape, `check`, errors, expressions, tests) applies here. This skill adds only what is particular to clusters. `clusters.md` in the repo root is the design record. Update it when you finish.

## The model

- A **cluster root** owns a job and declares `attachmentPorts`. It calls its sub-nodes with `runAttachments(portId, input)` while it runs.
- A **sub-node** declares `attachmentKind` (a string, or an array so one node can serve several roots). It plugs into any port whose `kind` matches. It is not a step in the main flow: its connection is a dashed attachment link, and it is logged separately with `parent_node_id`.
- The **port kind is the contract.** It decides which sub-nodes can plug in, and it fixes the input and the output shapes between root and sub-node. Roots and sub-nodes that share a kind interchange.

Rules enforced when an automation is saved (`validateAttachments`, `src/runner/attachments.ts`), which your design must respect:

- A sub-node attaches to exactly one port, and its kind must match the port's.
- A port's `min` and `max` are enforced (`max` unset means any number).
- A sub-node cannot have main-flow connections. Attachment links cannot form cycles.
- Retries, `on_error` and pinned data are set on the root only. A sub-node cannot have them.
- A sub-node whose `attachmentKind` is set must be attached somewhere. A stray one is refused.

## Case A: a new sub-node for an existing root

This is the common case. First find the port contract.

1. Find the root and its ports: `grep -rn "attachmentPorts\|AttachmentPort\[\]" src/nodes/builtin`. Note the `kind` constant and what the root passes to `runAttachments` and reads back. Existing contracts:

| Root | Port (id → kind) | Sub-node receives | Sub-node returns |
| --- | --- | --- | --- |
| Inventory, Price, Product sync | `source`, `mapping`, `validators` | source: the root's input. mapping: the source's output. validators: a `SyncBatch` `{ rows, row_numbers, context? }` (`src/sync/index.ts`) | source: rows. mapping: `{ rows, row_numbers, ... }`, with the problems as rejected rows. validator: `{ issues: string[] }` |
| Catalog and Order Export | `format` → `export-format`, `destinations` → `export-destination` | format: `{ columns, rows }`. destination: `{ filename, content, mime_type, rows }` | format: `{ content, mime_type, extension }`. destination: its own report |
| AI Agent | `model` → `agent-model` (1), `tools` → `agent-tool` | tool: `{ action: "describe" }` or `{ action: "call", arguments }` | describe: its description and input schema. call: `{ text, is_error? }` |

   Sync roots have different kind strings per root (`inventory-validator`, `price-validator`, `product-validator`). A reusable validator lists several: `attachmentKind: [VALIDATOR_KIND, PRICE_VALIDATOR_KIND, PRODUCT_VALIDATOR_KIND]`, as `inventory_row_count` does.

2. **Read one existing sub-node of the same kind end to end** and copy its shape: `inventory_row_count` or `inventory_delta_limit` (validators), `catalog_csv_format` (format), `sftp_destination` (destination), `sftp_source` (source), `agent_query_tool` (tool), `anthropic_model` (model).
3. Write the node as in `create-automation-node`, with these differences:
   - Set `attachmentKind`. Do not set `outputs` unless the contract asks for it. Validators use the branch only to say `passed` or `rejected`.
   - **Read the input defensively.** The input comes from the root, not from a user. Use the root's own type guard or helper (`mappedBatch`, `formatInput`, `toolInput`) and refuse a wrong shape with a plain message ("CSV format needs the rows of an export").
   - **Return exactly the contract shape.** The root reads it without further checks.
   - A validator reports problems as `issues`, and never throws for bad data. Throw only for bad settings. A throw fails the whole root with `Attachment "<name>" failed: ...`.
   - A destination or a source that needs a secret takes it through `x-credential`, as in `create-automation-node`.
4. Register it in `src/nodes/index.ts`, with the same `kind` arrays as the contract. A custom sub-node in an app uses `registerNode` the same way.
5. Editor: usually nothing else. The root's attachment dropdown (`node-editor.tsx`) lists every registered node whose kind matches the port, and `palette.tsx` hides sub-nodes from the main palette on purpose. Add the `node-card.tsx` icon, kind colour and summary case if you want it styled (see `create-automation-node`).
6. Test the node alone (input in, output out), plus the shapes it must refuse. Then add one test that runs a real root with the new sub-node attached if the root has one (`src/nodes/__tests__/inventory-validators.spec.ts`, `price-sync.spec.ts`, `catalog-export.spec.ts`).

## Case B: a new cluster root

Do this only when the job has several replaceable parts. A single-purpose node should be a plain node.

1. **Design the ports** before the root. Per port: `{ id, label, kind, min, max? }`. Make each `kind` a **new namespaced constant** (`mything-source`), exported from your module, unless you are deliberately reusing a generic kind (the exports reuse `export-format` and `export-destination`; AI roots reuse `agent-model` and `agent-tool`). Write down the input and output type of every port, and export them as TypeScript types.
2. **Define the root:**

```ts
export const myRootPorts: AttachmentPort[] = [
  { id: "source", label: "Source", kind: MY_SOURCE_KIND, min: 1, max: 1 },
  { id: "validators", label: "Validators", kind: MY_VALIDATOR_KIND, min: 0 },
]

export const myRootNode: NodeDefinition<MyParameters> = {
  type: "my_root",
  label: "My root",
  description: "...",
  outputs: ["preview", "applied", "rejected"],   // name the outcomes; never let a bad feed throw
  attachmentPorts: myRootPorts,
  parameters: { /* the root's own settings only; the parts are sub-nodes, not settings */ },
  execute: async (args) => {
    const { runAttachments, signal } = args
    if (!runAttachments) return invalid("attach a source")      // not attached (or run outside a graph)
    const [feed] = await runAttachments("source", args.input)
    const validations = await runAttachments("validators", batch)
    signal?.throwIfAborted()
    ...
    return { branch: "rejected", output: { status: "rejected", issues }, logs: [...] }
  },
}
```

   - `runAttachments(port, input)` runs **every** sub-node on that port in connection order and returns `{ node_name, output }[]`. Pass `{ node_name }` to call one, and `{ silent: true }` to leave the call out of the run log (used for a "describe" lookup).
   - **Bad data is a branch, not an exception.** Source, mapping, validator and planning problems all go to `rejected` with `issues`. Throw only for misuse (bad settings, nothing attached).
   - `runAttachments` is undefined when nothing is attached to the node. Always guard.
3. **Writing to Medusa: preview, then apply.** If the root changes data, copy the sync pattern, and do not invent a new one:
   - `operation: "preview" | "apply"`. Preview writes nothing and returns `changes` and a `preview_token` (`syncHash(changes)`). Apply needs an Import ID, takes the optional token, and fails if the data has changed since review.
   - Build the write with `createSyncWorkflow({ name, lockKey, plan, staleMessage, writes })` and run it with `applySync(...)` (`src/sync/index.ts`). That gives locking, idempotency (a replayed Import ID returns the original result with `replayed: true`), and conflicting-reuse refusal.
   - **Do not nest `when`.** Medusa cannot nest `when(...).then(...)`. List each core workflow as its own `writes` entry. Write fields and variants through separate workflows so one cannot delete the other's data.
   - Set a row limit (100 per apply for the sync roots) and state it in `description`.
4. **Read-only roots** (exports, agents) need no sync workflow. Cap what they produce (rows, bytes, steps, tokens) and reject rather than truncate.
5. **Register** the root and a first set of its sub-nodes in `src/nodes/index.ts`. A root with no sub-node of its port kind cannot be used.
6. **Editor.** Add the root's type to `kindOf`, add an icon and a summary in `node-card.tsx`. The attachment ports render from `attachmentPorts` automatically. If a port should be filled with defaults when the node is added, follow `inventory-sync-graph.ts` and `showcase-templates.ts`. Ask first, because this touches the editor.
7. **Template (optional).** A template with the root and its sub-nodes lives in `src/admin/lib/showcase-templates.ts`. Add a spec like `showcase-templates.spec.ts`.
8. **Document.** Update `clusters.md` (ports table, the run steps, an "ideas" row marked built) and the README's node list.

## Test checklist for a root

- Nothing attached → clear error. A wrong-kind sub-node → `validateAttachments` message (`src/runner/__tests__/attachment-kinds.spec.ts`).
- Each outcome branch, with the output shape asserted.
- Validators: one that rejects, one that passes, and several together (their issues are combined and prefixed with the node name).
- Preview writes nothing. Apply with the same Import ID twice writes once (`replayed: true`). Apply with a stale preview token is rejected.
- Cancellation: `signal` aborted between steps stops the run.

## Verification

Run `npm run typecheck` and `npx jest <your spec>`, then `npm test`. A cluster is only real once it has been seen in the editor: follow the build, publish, add, grep, restart steps in `create-automation-node`, add the root, attach each sub-node from its port dropdown, save, and run it. State in your report what you saw in the editor and what you only tested.

## Pitfalls

- Reusing a port kind by accident makes unrelated sub-nodes plug into your root. Namespace new kinds.
- Putting retries or `on_error` on a sub-node: the save is refused. Set them on the root.
- A sub-node that throws on bad data instead of reporting `issues` takes down the whole root run.
- Changing the shape a port passes is a breaking change for every sub-node of that kind, built-in and custom. Add a new kind instead.
- Sub-nodes are registered by type like any node: the type is permanent.
