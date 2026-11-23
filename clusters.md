# Cluster nodes

How cluster nodes work in medusa-plugin-automations, and ideas for more.

## What a cluster is

A **cluster root** (Inventory Sync, Price Sync, Product Import, the exports and AI Agent) owns a job. **Sub-nodes** attach to its ports
with dashed connections and each does one replaceable piece. They are not steps in the main flow:
the root calls them while it runs, and each sub-node is logged separately with a `parent_node_id`.

Relevant code:
- `src/nodes/builtin/inventory-sync.ts`: root and sub-node definitions
- `src/runner/attachments.ts`: validation (`validateAttachments`) and execution (`attachmentRunner`)
- `src/nodes/registry.ts`: `attachmentKind` (sub-node) and `attachmentPorts` (root)
- `src/admin/lib/layout.ts`: widens horizontal spacing so sub-nodes don't overlap

### Rules (`validateAttachments`)

- A sub-node attaches to exactly one port, and its `attachmentKind` must match the port's kind.
- Inventory Sync: Source takes exactly one node, Mapping exactly one, Validators one or more.
- Sub-nodes cannot have main-flow connections, and attachment links cannot form cycles.
- Retries, error handling and pinned data are set on the root only.
- Legacy graphs with literal source/mapping parameters still run; the editor converts them to
  nodes in the draft.

## How an Inventory Sync run works

1. Check parameters: operation is `preview` or `apply`; apply needs an Import ID; a preview token must be 64 hex chars.
2. **Source**: `runAttachments("source", input)` returns parsed rows (CSV Source or ERP JSON Source).
3. **Mapping**: `runAttachments("mapping", feedOutput)` (Warehouse Mapping) produces `sku`, `warehouse`, `quantity` with stock location IDs. Problems go to `rejected`.
4. **Validators**: each gets `{rows, row_numbers}`. Stock Quantity Limit checks the whole batch. Any issue goes to `rejected`.
5. **Preview**: `planInventorySync` compares proposed against current stock and outputs `changes` plus a `preview_token` on `preview`. Nothing is written.
   **Apply**: runs a workflow that sets absolute quantities through Medusa's batch inventory workflow, then follows `applied`.

| Port | When it fires |
|---|---|
| `preview` | Preview succeeded. Carries `changes` and `preview_token`. |
| `applied` | Apply succeeded. Carries `changes`, `changed`, `replayed`. |
| `rejected` | Source, mapping, validator or planning issues. Carries `issues`. |

### Apply safety

- **Idempotency**: transaction ID is a hash of `[automation.id, importId]`. Replaying the same import ID and snapshot returns the original changes with `replayed: true` and does not write again (outcome kept 7 days).
- **Conflicting reuse**: the same Import ID with different data or preview token is rejected.
- **Preview token**: if passed to Apply, apply fails when the data changed since review.
- Limit of 100 rows per run. Overlapping applies on multiple workers need a shared Locking Module provider.

## Ideas: new sub-nodes for Inventory Sync

These fit the existing ports with no root changes.

| Port | Node | What it does |
|---|---|---|
| Source | Medusa Query Source | Reads current stock or products via `query-data`. |
| Source | Google Sheets / S3 CSV Source | Pulls the feed from a file. |
| Source | ~~SFTP Source~~ | **Built** as `sftp_source`: CSV or JSON, newest file for a `*` name. |
| Source | Webhook-payload Source | For ERPs that push JSON. |
| Source | XLSX Source | Spreadsheet exports from warehouse teams. |
| Mapping | SKU Alias Mapping | Maps supplier SKUs or barcodes to Medusa SKUs. |
| Mapping | Quantity Transform | Unit conversion, case packs, safety buffer, reserved stock. |
| Validators | ~~Max Change % / Delta Limit~~ | **Built** as `inventory_delta_limit`. |
| Validators | Non-negative / Min Quantity | Simple floor check. |
| Validators | Allowed Locations | Restricts the sync to certain stock locations. |
| Validators | Duplicate / Stale Snapshot | Rejects a feed older than the last applied import. |
| Validators | ~~Row Count Sanity~~ | **Built** as `inventory_row_count`. |

The validators are the most valuable: Stock Quantity Limit only checks absolute values, but the
dangerous failures are a truncated feed or a 90% drop.

## Ideas: new cluster roots

Same source/mapping/validator pattern with a different write target:

- ~~**Price Sync**~~ **Built** (`price_sync`): Source, Price Mapping, Validators (Row Count, Price Delta Limit, Price Floor / Ceiling). Writes to an existing price list through `batchPriceListPricesWorkflow`. The list can be named by ID, or by title to be found or created on first apply. Base prices can be written instead of a list (`price_target: base_prices`) through the core `updatePriceSetsStep`, which deletes any base price missing from its input, so the plan sends every existing base price of the set with its ID.
- ~~**Product Import**~~ **Built** (`product_import`): Source, Product Mapping (one row per variant, options mapped from columns), Validators (Row Count, SKU Pattern). Creates new products as drafts by default, and with `if_exists: update` updates existing ones (title, description, variant titles, new variants; never removes variants). A new variant may use a new option value, which is added to that product only. Not yet built: setting prices or stock in the same import.
- ~~**Catalog Export**~~ **Built** (`catalog_export`): reads products, one row per variant, with a Format sub-node (CSV, JSON) and one or more Destination sub-nodes (File Module, S3, HTTP, SFTP). Its port kinds (`export-format`, `export-destination`) are generic, so **Order Export** reuses them. Not yet built: EDI, other exports, and stock or price-list columns.
- ~~**Order Export**~~ **Built** (`order_export`): one row per line item, filtered by created range (start included, end excluded) and status, with the customer email opt-in. Line and order totals with discounts, tax and shipping are Medusa's own, computed by the order module when an order-level total field is requested (asking only for `items.total` returns nothing). Paid and refunded amounts come from the order's summary (its payment transactions), also on the first row only.
- ~~**AI Agent**~~ **Built** (`ai_agent`): a Model port (Anthropic Model) and a Tools port (Query Data Tool, HTTP GET Tool). A tool node answers `{ action: "describe" }` with its description and input schema, and `{ action: "call", arguments }` with `{ text, is_error? }`, so any node of kind `agent-tool` can be added the same way. Tools that read run at once. A write is only a *proposal*: the Propose Workflow Tool records it, the root lists `proposed_actions`, a Human approval node parks the run, and Apply Agent Actions runs them after approval, only for workflows on its own list, each in its own transaction, with compensation if a later node fails. A mid-loop approval was rejected because a durable run can park only between nodes, not inside one. The Model port has two nodes, Anthropic and OpenAI-compatible (the conversation is kept in Anthropic's message shape and translated for the second). Not yet built: memory.

## Shared sync machinery (done)

`src/sync/index.ts` holds what every sync root shares, so Price Sync only supplies its own plan and write:

- `createSyncWorkflow({ name, lockKey, plan, staleMessage, writes })` builds the locked, idempotent plan-then-write workflow (`automation-<name>`, kept 7 days).
- `applySync(...)` runs it for an import ID: replays return the original result, and an ID reused with a different snapshot is rejected.
- `syncHash`, `isPreviewToken` and the `SyncBatch<Row>` type (`{ rows, row_numbers }`, what validators receive).
- A sub-node's `attachmentKind` can be a string or an array, so one reusable node (such as Row Count Sanity) can attach to several roots' ports. Port kinds stay namespaced per root (`inventory-validator`).

Conditions are `when(...).then(...)` blocks, and Medusa cannot nest one inside another: `when` keeps its state in a single global that the inner call overwrites and deletes, so the outer `.then` throws `Cannot read properties of undefined (reading 'steps')`. `writes` is therefore a list of `{ name, applies, run }` entries, and the factory gives each its own top-level `when`, one after another. Product Import uses four, one per core workflow it calls. A product's fields and variants are written through separate workflows on purpose: updating a product with a `variants` list replaces its variants, so one missing from the feed would be deleted.

## Framework work needed

- ~~Namespace port kinds~~ (already `inventory-*`; multi-kind sub-nodes now supported).
- ~~Reusable validators~~ (`SyncBatch` documents the input shape).
- ~~Extract the preview/apply machinery~~ (`src/sync`).

## Suggested order

1. ~~Delta Limit and Row Count Sanity validators~~ (done).
2. ~~Price Sync~~ (done; the shared `src/sync` module held up).
3. ~~Product Import~~ (done, create-only).
4. ~~Updating existing products~~ (done, for title, description and variants).
5. ~~Price Sync creating its list on first apply~~ (done, by title).
6. ~~Option-value support for product updates~~ (done: the core `updateProductOptionValuesOnProductStep` adds a value to one product without touching the shared option).
7. ~~Catalog Export~~ (done; read-only, so no sync workflow).
8. ~~Base-price writes~~ (done, as a target of Price Sync).
9. ~~Order Export~~ (done, reusing the formats and destinations).
10. ~~SFTP Destination~~ (done: a new `sftp` credential type pinned to the server's host key, using `ssh2`).
11. ~~SFTP Source~~ (done; read-only, accepted by all three sync roots).
12. ~~Order totals with discounts and tax~~ (done).
13. ~~Paid and refunded amounts in the order export~~ (done, from `summary.paid_total` and `summary.refunded_total`).
14. ~~AI Agent~~ (done: a tool-calling loop with a step limit and a token budget, over the same port framework. `runAttachments` gained `node_name` to call one sub-node and `silent` to skip the log).
15. ~~Second model provider~~ (done: `openai_model`, for OpenAI and compatible servers).
16. ~~Write tools behind an approval~~ (done: propose, approve, apply).
17. ~~Find Orders and Find Customers nodes; computed order totals in the agent's query tool~~ (done).
18. Next candidates: archiving a processed file, or memory for the agent.
