---
name: create-automation-node
description: Create a new node type for medusa-plugin-automations, either a built-in node inside this plugin or a custom node registered from a Medusa app. Use when asked to add, write or scaffold an automation node, an action or step for the flow editor, or to wrap an API or service as a node.
---

# Create an automation node

A node is one object passed to `registerNode`. The runner resolves expressions, calls `execute`, and passes `output` to the next node. The editor builds the node's form from its JSON Schema. There is no other registration.

First decide which of these two cases you are in. Ask only if the request does not make it clear.

| Case | Where the code goes | Registration |
| --- | --- | --- |
| **Built-in** (part of the plugin) | `src/nodes/builtin/<name>.ts` and `src/nodes/__tests__/<name>.spec.ts` | `registerNode(...)` in `src/nodes/index.ts` |
| **Custom** (in a Medusa app) | any module in the app, such as `src/automations/<name>.ts` | `registerNode(...)` imported from `medusa-plugin-automations/nodes`, in a file that every process loads (a loader, or the top of `medusa-config.ts`) |

## 1. Design the node before coding

Settle these, briefly, before you write anything:

- **type**: `snake_case`, unique, and permanent. Saved automations refer to it. Check `src/nodes/index.ts` or `listNodes()` for clashes.
- **What goes in and what comes out.** The next node sees `output` as `$json`. A node that does something to the data usually passes its input on and adds fields (`{ ...base, notification_id }`), as `send_sms` does, so the flow can carry on.
- **Outputs.** The default is `["main"]`. Use `outputs: ["true","false"]` and return `branch` for a decision. Use `outputsFrom` when the settings name the outputs (as `switch` does).
- **Side effects.** If the node sends, writes or spends something, give it a way to try it without the effect (a `preview_only` setting, as in `send_sms`) and a limit on how much one run can do.
- **Credentials.** A secret is never a plain parameter. See "Credentials" below.
- **Mode.** `durableOnly` or `simpleOnly` only when the node needs it. `suspend` parks a durable run. `compensate` undoes the effect in durable mode when a later node fails for good.

## 2. Write the definition

The type is `NodeDefinition<TParameters>` in `src/nodes/registry.ts`. Read it. It documents every field. The minimal shape:

```ts
import { MedusaError } from "@medusajs/framework/utils"
import type { NodeDefinition } from "../registry"   // custom: import { registerNode, type NodeDefinition } from "medusa-plugin-automations/nodes"

type Parameters = { url?: string; text?: string }

export const myNode: NodeDefinition<Parameters> = {
  type: "my_node",
  label: "My node",                       // palette and card title
  description: "What it does, what it outputs, and its limits. Written for the person building the flow.",
  parameters: {                           // JSON Schema; the editor form and save-time validation come from it
    type: "object",
    required: ["url"],
    properties: {
      url: { type: "string", title: "URL", description: "Shown under the field. Say what an expression can do here." },
      text: { type: "string", title: "Message", "x-textarea": true },
    },
  },
  check: ({ url }) => {                   // what a schema cannot say; return messages, [] when fine
    const problems: string[] = []
    if (!url) problems.push("parameters.url: set a URL")
    return problems
  },
  execute: async ({ parameters, input, container, credentials, signal, run_id, automation, trigger }) => {
    // parameters arrive with every expression already resolved
    return { output: { ...(input as object), done: true }, logs: ["what happened, for the run log"] }
  },
}
```

### Rules this codebase follows

- **Expressions.** Any string starting with `=` is an expression. It is resolved before `execute`, and schema validation always passes it. In `check`, **skip any value that `startsWith("=")`**, because it cannot be known until the run (see `isExpression` in `send-sms.ts`).
- **Validate twice.** `check` runs when the automation is saved. `execute` must validate again, because expressions only resolve at run time. Throw `new MedusaError(MedusaError.Types.INVALID_DATA, "my_node: <what is wrong>")`, with the node type as a prefix. Use `NOT_ALLOWED` for a missing capability.
- **Messages for people, not for developers.** Say what to change: `set the message, or a template: the node does not know what to send`. Turn provider and module errors into plain ones, such as "no notification provider is set up for the "sms" channel".
- **Output must be JSON-serialisable.** No class instances, buffers, functions or Dates. It is stored in the run log, and in durable mode in the workflow engine. Large outputs are truncated in the log.
- **Never output a secret.** In durable mode the engine keeps each step's output.
- **Respect `signal`** (aborted when a simple run is canceled) in anything that waits or loops.
- **Use the container, not globals.** `container.resolve("notification" | "query" | "logger" | ...)`. Medusa modules and `query.graph` are the normal way to read data. Do not touch the database directly.
- **Limits.** Cap anything that fans out (recipients, rows, bytes). State the cap in `description`, and enforce it in both `check` and `execute`.
- **Do not edit nodes you were not asked to touch.** The existing nodes in `src/nodes/builtin/` are the style guide: `send-sms.ts` (a full example with check, preview and limits), `if.ts` (branching), `s3-upload.ts` (credentials and operations), `query-data.ts` (entity and field pickers), `data.ts` (list helpers, `deferred` and `$item`).

### Form hints (`x-` keys in a property schema)

These are read by `src/admin/components/flow/schema-form.tsx`. Use only these, and check the file before relying on one:

| Key | Effect |
| --- | --- |
| `title`, `description`, `default`, `enum` | label, help text, default, a dropdown |
| `x-enum-labels` | `{ value: "Label" }` for the dropdown |
| `x-textarea` | a multi-line field |
| `x-show-default` | show the field even when it is optional and unset |
| `x-operations` / `x-show-for-operations` | a field belongs to some values of an `operation` enum; show only for them |
| `x-credential` (+ `x-credential-type`) | a picker over stored credentials of that type |
| `x-notification-channel: "send"` | a picker over the store's notification channels |
| `x-query-entity`, `x-query-fields` | pick a Medusa entity, then its fields |
| `x-sql` | an SQL editor |

### Credentials

Add a string parameter with `"x-credential": true` and an `x-credential-type` (`bearer`, `basic`, `header`, `query`, `s3`, `sftp`, `custom`; see `src/credential-definitions.ts`). In `execute`, take values from `credentials` (a `CredentialSession`), never from `parameters`. `credentials` is undefined outside a run, so refuse with a clear error. Whatever it hands out is redacted from the run log. A new kind of credential needs a new entry in `CREDENTIAL_DEFINITIONS`, which is a bigger change. Ask first.

### Other node shapes

- **Sub-nodes** (a model, a tool plugged into a port): `attachmentKind` and `attachmentPorts`. Read `ai-agent.ts` and `ai-agent-tools.ts`.
- **Loops, joins and state:** `joins`, `stateful`, `simpleOnly`. Read `loop.ts`, `merge.ts`.
- **Pausing:** `suspend` and `timeoutResult`, `durableOnly`. Read `wait.ts`, `approval.ts`.
- **Per-item expressions** (`$item`): list the parameter in `deferred` and call `evaluate(expression, { $item })` yourself.

## 3. Built-in only: wire the editor

1. `src/nodes/index.ts`: import and `registerNode(myNode)`.
2. `src/admin/components/flow/node-card.tsx`:
   - add the type to `kindOf` (this sets the card colour: `logic`, `data`, `network`, `time`; an unlisted type falls into `workflow`, grey);
   - add an icon in the icon function, from `@medusajs/icons` (the pattern is `if (type === "send_sms") return <Phone />`);
   - add a `case` in the one-line summary function, which shows the key setting on the card (keep it under 44 characters, as the neighbours do).
3. If the node changes what the README documents (the node list, limits, credentials), update `README.md`.
4. If it needs a new trigger or credential kind, stop and ask. That is a larger design.

A custom node needs none of this. It appears in the palette under "Core" with the default icon and colour.

## 4. Test

Built-in nodes get a unit spec at `src/nodes/__tests__/<name>.spec.ts`. Copy the shape of `send-sms.spec.ts`:

```ts
import "../index"
import { getNode } from "../registry"

const node = getNode("my_node")!
const run = (parameters: any, input: unknown = {}, container: any = fakeContainer) =>
  node.execute({ parameters, input, container, trigger: { type: "manual", data: {} },
    automation: { id: "a", name: "Test" }, run_id: "r1", credentials: { redact: <T,>(v: T) => v } } as any) as Promise<any>
```

Cover at least: the success path and the exact output, each limit and each refusal (assert on the message text), the preview or dry-run path (it must have no effect), `check` on missing, bad and expression values (`"={{ $json.x }}"` must give `[]`), and failures of what the container resolves. Fake the container with `resolve(key)`, and do not use a real database.

Run, in the plugin:

```bash
npm run typecheck
npx jest src/nodes/__tests__/<name>.spec.ts      # then: npm test
```

For a custom node in a Medusa app, test `execute` the same way, and run one real automation that uses it. Use **Run this node** in the editor, or `POST /admin/automations/:id/run`.

## 5. Check it in the editor

`GET /admin/automation-nodes` lists what the server registers. If the type is missing from it, the registration did not run in that process.

For a built-in node, **a type check and a unit test do not show the editor has it.** Follow `plugin-publish-needs-build`:

1. `npx medusa plugin:build`, then `npx medusa plugin:publish`, then `npx medusa plugin:add` in the app (`plugin:publish` does not rebuild the admin bundle).
2. Grep the app's copy of `.medusa/server/src/admin/index.mjs` for a string from the change.
3. Restart the backend (nodes register at load), hard-refresh the admin, add the node from the palette, fill the form, and use **Run this node**.

In your report, keep "unit tested" and "seen in the editor" apart. If you did not open the editor, say so. Do not call the UI working.

## Pitfalls

- A custom node registered only in the API process will fail in a worker. Register it everywhere automations run.
- Renaming `type` breaks saved automations. Add a new type, and keep the old one.
- A required field that is an expression passes the schema but may be empty at run time. Check again in `execute`.
- `description` is the documentation. Say the output fields, the limits and the failure cases in it.
