# medusa-plugin-automations

**Automations for Medusa, built into the admin.** Turn the jobs every store ends up needing (stock feeds, price updates,
order exports, alerts, follow-up emails, AI-assisted reviews) into flows you build and change with clicks, instead of custom
workflows, scripts and redeploys.

A trigger starts a graph of nodes. Each node does one thing: find orders, check a condition, update prices, send a message,
ask a person to approve. Settings can use n8n-style expressions, such as
`=Order {{ $json.id }} is {{ $json.total > 10000 ? "large" : "small" }}`.

## Why use it

- **It knows commerce.** Over 75 built-in nodes, with dedicated ones for orders, customers, inventory, prices, product import
  and catalog or order export. They come with guard rails: price floors and ceilings, stock-swing limits, row-count checks,
  and review before anything is created.
- **It lives in your admin.** No extra server and no separate login. You build, test, version and watch runs on the same
  screens your team already uses, and every run keeps a per-node log.
- **A person stays in charge.** An AI agent can read your store but only proposes changes. Nothing runs until someone approves
  it. Outbound requests pass an address guard, saved credentials are encrypted and kept out of run logs, and file uploads are
  for signed-in admin users only.
- **It is not a black box.** Automations are plain data: export one to JSON, review it, duplicate it, restore an earlier
  version, or replay a run.

## What you can build

| Automation | Nodes it uses |
| --- | --- |
| Nightly supplier price feed, with a floor and ceiling and a limit on big changes | Price Sync, SFTP Source, Price Floor / Ceiling, Price Delta Limit |
| Warehouse stock feed every 15 minutes, refused if it looks wrong | Inventory Sync, SFTP Source, Row Count Sanity, Delta Limit |
| Upload a stock CSV or Excel file and apply it | Uploaded CSV or Excel, Inventory Sync |
| Yesterday's orders to finance every morning | Order Export, CSV Format, SFTP Destination |
| AI second opinion on high-value orders, with approval before any action | AI Agent, Query Data Tool, Human approval, Apply Agent Actions |
| Low-stock and out-of-stock alerts for purchasing, every morning, each list to its own address | Query data, Filter, Send email |
| Low-stock alert the moment stock drops, once per drop, rearmed when it recovers | Event trigger, Query data, Get / set metadata (inventory item), Send email |
| Ask for a review a week after delivery, once per customer, skipping canceled and returned orders | Event trigger, Wait, Query data, Get / set metadata, Send email |
| Welcome a customer to VIP when they pass a spend threshold | Event trigger, Find Customers, Find Orders, Get / set metadata, Send email |
| Save uploaded files to S3 with a unique name | Uploaded Files, Loop, S3 storage |
| Preview an order message or text before it goes out | Show notification, Send email or Send SMS with Show instead of sending |

Starter templates in the editor cover many of these. [`commerce-automations.md`](commerce-automations.md) lists 28 more
ideas that the current nodes can build, and [`clusters.md`](clusters.md) explains how the larger jobs (Inventory Sync, Price Sync,
Product Import, exports, AI Agent) are put together from replaceable parts.

## Quick start

1. Add the plugin and run the migration: see [Install](#install).
2. Open `Automations` in the admin sidebar, create an automation and start from a template, or drag nodes onto the canvas.
3. Use `Test run` to run it now and read what each node received and produced, then switch it on.

## How it runs

Automations are stored as data and run in one of two modes (`execution_mode`):

- `simple` (default): one workflow, `run-automation`, interprets whichever graph
  it is asked to run. Nothing is registered per automation.
- `durable`: every version of the graph is compiled into its own workflow
  (`automation-<id>-v<version>`) with one step per node, so a run can retry, wait, time out and roll back.
  See [Durable mode](#durable-mode).

Each execution is stored in the workflow engine for seven days, and the full
per-node log is kept on the `automation_run` record.

## Status

Early software: try it on a staging store first, and read [Not built yet](#not-built-yet) for the known gaps. It has not
yet been published to a registry.

The expression engine, graph runner and address guard are unit tested. An integration suite boots the plugin as a Medusa app on
Postgres with the Redis event bus and workflow engine and exercises create, validate, run, failure recording, event triggers,
webhooks, file uploads and the address guard. The plugin has been installed from a packed tarball into a separate app and checked
with two server processes sharing one Postgres and Redis, including killing one mid-run.

## Admin

`Automations` in the admin sidebar lists automations; clicking a name opens its
flow: the graph laid out left to right, one card per node (the one-line summary
of its settings, `undoable` for workflows that can be rolled back, retry and
timeout options). A run chosen at the top is drawn over the graph: nodes are
coloured by result, the connections the run followed are highlighted, nodes it
never reached are dimmed, and clicking a node shows its settings and, for the
run, its input, output, timing and error. Active runs refresh every 2 seconds.

### Test runs and the run log

`Test run` runs the saved version now with trigger data typed in (filled from
the latest run), whether or not the automation is active; it does what a real
run does, so workflows and HTTP calls are real. The new run is selected and
drawn on the graph, and in durable mode it refreshes while the run is going. A
run log under the graph has one line per node that ran, in order, with status,
time, the branch taken and a preview of its output or error; a `log` node's
printed text is shown in full under its line. Clicking a line selects that node. Test runs are ordinary runs and appear in the run list.

### Version history

Every change to the graph (or to the execution mode) saves a version.
`History` lists them newest first with what changed from the one before
(`+1 node, 2 changed, −1 connection`, and the names). Choosing a version draws
its graph read-only; `Restore this version` saves it again as a new version
through the normal update, so it is validated like any edit and, in durable
mode, compiled on every process first. Runs already started keep the version
they started on. Choosing a run drawn from an older version shows that
version's graph, so the overlay lines up; a run is only drawn over the graph it
ran on. Simple runs record their version too, from this release on: older ones
have none and are drawn on the current graph.

API: `GET /admin/automations/:id/versions` and
`GET /admin/automations/:id/versions/:version`.

### Workflow catalog

`Workflow catalog` (button on the automations list) lists every registered
workflow with its category, source, whether its input type is known, and a
switch for showing it in the palette. A workflow's page edits what is stored as
its override: the name, category and description, whether it is in the palette,
and its input and output schemas. Each schema has a `Fields` tab (add and
remove fields, mark them required, write descriptions, shown for the top-level
object), a `JSON` tab for anything deeper, and a `Form preview` of what a node's
settings form will look like. `Back to what was discovered` undoes a schema
edit and `Reset everything` removes the override. Edits are checked by the
server when saved (see "Editing the catalog"); nodes already in saved
automations are not re-checked until their automation is saved again.

### Editing

`Edit` opens the graph for editing. A palette on the left lists the built-in
nodes and every workflow (grouped by category, with search); drag one onto the
canvas or click it to add it. Drag from a node's right dot to another node to
connect them (an `if` node has a `true` and a `false` dot), select a node or
connection and press Backspace to delete it (or hover a connection and press
its ×). The panel on the right edits a
node's name and its settings. `Save` sends the graph to the normal
update endpoint; if the server refuses it, each problem is shown on the node
it names (general ones above the canvas) and nothing is lost.

Notes:

- Settings are a form built from a JSON Schema: a workflow node's schema is
  the workflow's input (as edited in the catalog), a built-in node's is its
  `parameters` schema (custom nodes can declare one too). Required fields are
  always shown, optional ones are added from `Add field`, and `fx` turns any
  single value into an expression. A `JSON` tab edits the raw settings, and is
  what a node without a schema gets. In durable mode the panel also has the
  retry and timeout options.
- Expression fields suggest as you type inside `{{ }}`: the fields of the
  previous node's output (`$json.`), the trigger (`$trigger.`), variables
  (`$vars.`), other nodes (`$('` then a name), and methods for the value's
  type; Ctrl+Space opens the list. Field names come from the selected run
  when the node ran in it, otherwise from what can be known: a workflow's
  output type, a `set` node's fields, an `if` or `wait` node passing its input
  through. Under the field, syntax errors show as you type, and when the
  previous node's data comes from a run, so does the value the expression
  gives (evaluated in the browser with the same interpreter as the server).
- Node positions are saved in the automation's `metadata.layout`. Moving nodes
  does not create a new version; changing nodes or connections does. Nodes
  with no saved position are laid out automatically.
- The server judges what it can: unknown types, missing triggers, durable-only
  nodes in simple mode, and every node's settings against its schema (unknown
  fields, missing required ones, wrong types; expressions always pass).
  Nodes without a schema are not checked.
- Leaving the page, closing the tab or pressing Cancel with unsaved edits asks
  first.
- Editing hides the run overlay.

### Editing tools

- **Undo and redo** (Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z or Ctrl/Cmd+Y, or the buttons on the canvas): up to 100 steps in
  one editing session. Typing in a field and dragging count as one step each.
- **Multi-select**: Shift+drag a box, or Ctrl/Cmd+click to add to the selection; Ctrl/Cmd+A selects everything.
  Selected items move and delete together.
- **Copy, cut, paste and duplicate** (Ctrl/Cmd+C, X, V and D). The copy goes on the system clipboard as JSON, so
  you can paste into another automation, even in another browser tab. The trigger is never copied. Pasted nodes get
  new ids and names ("Fetch 2"), and the connections between the pasted nodes are kept. Expressions that name a
  node (`$('Fetch')`) still name the original, so check them.
- **Minimap** in the corner of the canvas, in both viewing and editing.
- **Sticky notes**: *Add note* puts a free text box on the canvas, with a colour and a resizable size. Notes are
  saved with the automation's metadata (`metadata.notes`) and are not part of the graph: runs, versions and
  validation never see them, and saving only notes does not create a new version.

### Code node

The **Code** node runs a JavaScript body in an isolated V8 runtime. It has two modes:

- **Run once with all items**: `input` is the incoming value and `items` is an array (an incoming array as-is,
  or a one-element array for a non-array input). Return the value for the next node.
- **Run once for each item**: the code runs once per item, `input` is that item, and `items` is the full array.
  The node outputs an array of the returned values.

For example, to add a field to each incoming item:

```js
return { ...input, processed: true }
```

The code node has no access to Node.js APIs, the Medusa container, credentials, or the network. Each invocation
has a 32 MB isolate heap, a one second execution limit, and 1 MB input and output limits. Code must return
JSON-serialisable data; asynchronous code is not supported. Only give automation editing access to people you
trust to write JavaScript.

### Inventory Sync cluster

Add **Inventory Sync** from the palette. Select its root and use the **Source**, **Mapping** and
**Validators** menus to add individual nodes. Dashed connections bind their capabilities to the
root, and each sub-node has its own settings and result in the run log.

- **Source** takes one **CSV Source** or **ERP JSON Source**. CSV text needs a header row and can be
  pasted or passed from the previous node. The ERP node reads JSON over GET, supports a saved HTTP
  credential, and can read an array at a path such as `items`. **SFTP Source** (below) reads the same
  feeds from a file on an SFTP server.
- **Mapping** takes one **Warehouse Mapping**. It defaults to `sku`, `warehouse` and `quantity`.
  Set a single Medusa stock location ID or map external warehouse codes to stock location IDs.
- **Validators** accepts multiple nodes. **Stock Quantity Limit** checks the complete mapped batch
  and reports violations with the original row number. **Row Count Sanity** rejects a feed with fewer
  than a minimum (default 1) or more than an optional maximum of rows, which catches an empty or truncated
  export. **Delta Limit** rejects the batch when any row changes the current stocked quantity by more than
  a percentage. Small absolute changes can be exempted, and levels at 0 or not yet created are not checked.
  The root still rejects duplicate targets,
  unknown SKUs or locations, and invalid quantities. The root's **Create missing inventory levels**
  option allows creating levels for existing inventory items.

Existing saved graphs still run. Opening a legacy graph with literal Source and Mapping settings
in the editor converts those settings to separate nodes in the draft, including its quantity limit.

Start with **Preview**. Its `preview` output lists the previous and proposed stocked quantity and
the planned action for each SKU and location. **Apply** sets absolute stocked quantities through
Medusa's batch inventory workflow and follows `applied`. Pass the preview's `preview_token` to Apply
when the imported data must match the reviewed plan. Each run accepts up to 100 rows.

Use a stable **Import ID** such as the ERP's snapshot ID for Apply. Medusa retains the outcome for
seven days. Within an automation, replaying the same import ID and snapshot in that window sets
`replayed: true` and returns the original changes without repeating the write. Use a new ID for a
new snapshot or after correcting a recorded failure. Apply commits the import independently, so
a later automation step failing leaves the import applied. Deployments that apply overlapping
imports on multiple workers need a shared Medusa Locking Module provider to serialize them.

### SFTP Source

**SFTP Source** is a Source for Inventory Sync, Price Sync and Product Import: it reads the feed file
a supplier or ERP drops on an SFTP server. It uses an **SFTP server** credential (see Credentials), whose
saved host key fingerprint the server must present before any login is sent.

- **File path** names the file, such as `/outgoing/stock.csv`. A `*` in the **file name** (not the
  directory), such as `outgoing/stock-*.csv`, picks the **most recently modified** matching file, for
  dated drops. A missing file or no match fails the run.
- **Format** is CSV (with a header row and an optional **delimiter**) or JSON (with an optional
  **JSON rows path** such as `items`). CSV rows are read as text columns and JSON rows by path, exactly
  as the CSV and ERP sources do, so the existing mapping nodes work unchanged.
- The file is **only read**: it is never moved, renamed or deleted, so a preview and the apply that
  follows read the same file. The preview token still rejects an apply if the file changed in between.
  Moving a processed file to an archive folder is not built.
- The limits are the CSV Source's: 1 MB and up to 100 rows. A larger file is rejected, not truncated.
  The output carries `file.path` and `file.size_bytes`, so a run shows which file was read.

### Price Sync cluster

Add **Price Sync** from the palette to preview or apply a price feed to an existing **price list**.
It works like Inventory Sync: select its root and use the **Source**, **Mapping** and **Validators**
menus to add nodes. Name the list one of two ways:

- **Price list ID** writes into an existing list.
- **Price list title** finds the single list with that title and writes into it, or **creates it on
  the first apply** if there is none, with the feed's prices. Later imports find the same list, so
  one automation can keep a list up to date from the first run. Medusa does not keep titles unique,
  so two lists with the same title reject the import: use the ID then. **New price list status**
  (`draft` by default, so the list does not apply to the storefront until you activate it) and
  **New price list description** apply to a list created this way.

Set exactly one of the two, or set **Write prices to** to **Base prices** (see below). A preview of a list that does not exist yet shows `price_list: "create"`
and every price as a `create`, and Price Delta Limit compares with base prices because the list
has none. The applied output reports the list's `price_list_id`.

**Base prices.** Set **Write prices to** to *Base prices* to update the variants' own prices instead
of a list's, with no list ID or title. These prices are live on the storefront as soon as the apply
finishes, and unlike a list they cannot be undone by deleting or deactivating anything, so put
**Price Delta Limit** (which then compares with the current base price) and **Price Floor /
Ceiling** on it and preview first. A row is matched by SKU, currency and quantity range: it
updates that base price or adds one. Base prices the feed does not mention are kept, as are base
prices with price rules (a row never replaces one; it adds a plain price beside it). A variant
without a price set is rejected. The preview shows `price_list: "base_prices"`.

- **Source** takes one **CSV Source**, **ERP JSON Source** or **SFTP Source**, the same nodes Inventory Sync uses.
- **Mapping** takes one **Price Mapping**. It reads `sku`, `amount` and the currency. Set one
  **Currency code** for every row, or read it from a feed column and optionally map feed codes to
  Medusa currency codes. **Amount unit** is `major` (19.99) or `minor` (1999). Minor amounts are
  converted using the currency's decimal places, and an amount with too many decimals is rejected.
  Optional minimum and maximum quantity columns create quantity tiers.
- **Validators** accepts several nodes: **Row Count Sanity** (shared with Inventory Sync),
  **Price Delta Limit** and **Price Floor / Ceiling**. Price Delta Limit rejects a price that moves
  by more than a percentage, compared with the price in the list or, when the list has none, the
  variant's base price. Small changes can be exempted. Prices with nothing to compare against are
  not checked.

A row targets one price: SKU, currency and quantity range. The root rejects duplicate targets,
unknown or ambiguous SKUs, unknown currencies, a missing price list, and a list that holds several
prices for the same target. Prices that have price rules are never matched or changed.

**Preview** lists each price's previous and proposed amount, the percentage change and the action
(`create`, `update` or `unchanged`). **Apply** writes through Medusa's batch price list workflow and
follows `applied`; nothing outside the price list changes, so deactivating or deleting the list
restores the previous prices. Creating a list and writing its prices happen in one step. Import ID, preview token and replay behave as in Inventory Sync. Each
run accepts up to 100 rows.

### Product Import cluster

Add **Product Import** from the palette to create new products from a feed, and optionally update
existing ones. It uses the same Source, Mapping and Validators menus as the other sync clusters.

- **Source** takes one **CSV Source**, **ERP JSON Source** or **SFTP Source**.
- **Mapping** takes one **Product Mapping**. One feed row is one variant, and rows that share a
  handle become the variants of one product. Map the handle, title, SKU and, optionally, a
  description and a variant title. **Options** maps each option name to a feed column, such as
  `Size` to `size`. Leave it empty for products without options: they get a `Default` option and the
  SKU as the variant title. **Blank option value** says what an empty option cell means: reject the
  row (the default), or that the product has no such option, which a feed with shared option
  columns for different products needs. Handles must be lowercase letters and numbers separated by hyphens.
  All rows of a product must agree on its title, description and option names, and no two variants
  may share option values or a SKU.
- **Validators** accepts several nodes: **Row Count Sanity** (shared) and **SKU Pattern**, which
  rejects SKUs that do not fully match a regular expression.

The root sets **New product status** (`draft` by default, so nothing reaches the storefront until
you publish it), an optional **Shipping profile ID** and **Sales channel ID**, and **When a product
already exists**: reject the whole import (the default), skip that product, or update it. A SKU
already used by a variant of another product always rejects the import.

**Update** matches products by handle and variants by SKU. It changes a product's title and, when
the feed has a non-empty description, its description; renames existing variants when the feed's
variant title differs; and adds variants with new SKUs. Variants the feed does not mention are left
alone, and it never removes variants. It does not change option values, status, prices, stock or
anything else. The feed's option names must match the product's, and an existing variant's option
values cannot change. A new variant may use an option value the product does not have yet: the
option gains that value for this product only, which the preview shows as `new_option_values`.
Products in the same feed that do not exist yet are still created. Variants manage inventory, so each
variant gets an inventory item you can stock with Inventory Sync. Prices are not set: use Price
Sync once the products exist.

**Preview** lists each product with its variant SKUs and the action: `create`, `update` (with the
field changes and what happens to each variant row) or `unchanged` (a skipped product, or an update
that would change nothing). **Apply** creates the products through Medusa's create products
workflow and follows `applied`. Import ID, preview token and replay behave as in Inventory Sync.
Each run accepts up to 100 variant rows.

### Catalog Export cluster

Add **Catalog Export** from the palette to write the catalog to a file and send it somewhere. It
is a cluster like the sync nodes, but it reads Medusa instead of writing to it, so it has no preview
or apply. Select its root and use the **Format** and **Destinations** menus.

- The root reads products a page at a time and writes **one row per variant**: `handle`, `title`,
  `description`, `status`, `sku`, `variant_title`, then one column per option name (a product without
  variants gets one row with blank variant fields). **Product status** limits the export to one
  status. **Price currencies** (such as `usd, eur`) adds a `price_<code>` column with each variant's
  base price in that currency: only the unconditional price counts, not price list, quantity-tier or
  rule prices. **File name** takes no extension; the format adds it. It defaults to
  `catalog-export` and the time.
- **Format** takes exactly one node. **CSV Format** has a delimiter, a header row and **Protect
  against spreadsheet formulas** (on by default), which starts a text cell that begins with `=`,
  `+`, `-` or `@` with an apostrophe so a spreadsheet does not run it; turn it off for a machine
  reader that needs the exact text. **JSON Format** writes an array of objects.
- **Destinations** takes one or more nodes, and each gets the same file: **File Module Destination**
  (Medusa's File Module provider, private by default), **S3 Destination** (an S3 credential, bucket
  and an optional key, or a folder ending in `/`) and **HTTP Destination** (a PUT or POST with the
  file as the body and the format's content type) and **SFTP Destination** (see below). The first
  three reuse the Upload file, S3 and HTTP request nodes, so those nodes' limits and protections apply.

**SFTP Destination** uploads the file to an SFTP server with an **SFTP server** credential. It
takes an optional **Directory** (which must already exist on the server and cannot contain `..`),
an optional **File name** (a plain name, defaulting to the export's) and **Replace an existing
file** (on by default; off fails the run if the file is there). The file is written as
`<name>.part` and renamed when complete, so a reader never sees half a file, and a failed upload
removes the partial file. The server is never sent a login until it has proved its identity: the
credential stores the server's **host key fingerprint** and the connection is refused if the server
presents a different key. Get it with `ssh-keyscan -t ed25519 sftp.example.com | ssh-keygen -lf -`
(it prints `SHA256:...`). The host is checked like the HTTP request node's: metadata addresses and
this server are refused, and the credential's allowed hosts apply.

The root has two outputs: `exported` (with `filename`, `products`, `rows`, `bytes` and each
destination's result) and `rejected`. It is **rejected, never cut short**, if the catalog has more
variants than **Maximum rows** (10,000 by default, up to 50,000) or the file is over 10 MB, and
nothing is sent. A destination that fails fails the run, so use the node's retry settings.

The rows use the same column names Product Mapping reads by default, so an export can be imported
again: map each option column under **Options** and set **Blank option value** to *The product has
no such option*, because an export of mixed products leaves an option column blank for products
that do not have it.

### Order Export

**Order Export** is the second export root. It uses the same **Format** (CSV, JSON) and
**Destinations** (File Module, S3, HTTP, SFTP) nodes as Catalog Export, so a flow can swap one root for
the other. It writes **one row per line item**, oldest order first, in the currency's major unit
rounded to its decimals:

- Order and item: `order_id`, `display_id`, `created_at`, `status`, `currency_code`, `sku`,
  `item_title`, `quantity`, `unit_price`.
- Line amounts, as Medusa computes them: `line_subtotal` (unit price times quantity), `line_discount`
  (the discount before tax), `line_tax` and `line_total`, which is subtotal minus discount plus tax.
- Order amounts: `order_shipping` (before tax), `order_discount`, `order_tax`, `order_total`, `order_paid` and
  `order_refunded`. They
  are on the **first row of each order only** and blank on its other rows, so adding up a column never
  counts an order twice. `order_total` is the lines plus shipping, with tax included. `order_paid` and
  `order_refunded` are the order's payment and refund transactions added up (Medusa's summary totals), so an order
  paid in part shows less than its total, and one with no payment shows 0.

- **Created since** (included) and **Created before** (not included) take a date such as `2026-11-01`
  or a timestamp, so back-to-back exports never repeat or skip an order. **Order status** narrows
  it further.
- **Include customer email** is off by default, because the file leaves Medusa and an email address is
  personal data. It adds an `email` column.
- The totals are Medusa's own, the ones the admin shows, so they follow your tax and discount setup. Medusa's
  `discount_total` includes tax on the discount, so the export uses the amount before tax to keep
  `line_total` = subtotal - discount + tax.
- As with Catalog Export, it is **rejected, never cut short**, if there are more rows than **Maximum
  rows** (10,000 by default, up to 50,000) or the file is over 10 MB, and nothing is sent. Narrow the
  dates to export a busy period in parts.

### AI Agent cluster

**AI Agent** gives a task to a language model that can call the tools attached to it, then outputs the answer.
Like the other clusters, the root owns the job and sub-nodes plug into its ports with dashed connections:

- **Model** (exactly one): **Anthropic Model** calls Claude through the Messages API. Its credential is a
  **Header** credential named `x-api-key` that holds your API key, and it is only ever sent to `api.anthropic.com`
  (list that under the credential's allowed hosts). The default model is `claude-sonnet-5-5`.
  **OpenAI-compatible Model** calls the Chat Completions API of OpenAI or of any service or local server that speaks
  it: set the **Base URL** (OpenAI's by default, without `/chat/completions`), the **Model** name, and optionally a
  credential (usually Bearer). The key is sent only to the base URL's host, and only if the credential allows it. The
  HTTP request node's rules apply to the host. Tool calls and results are translated both ways, so the same agent and
  tools work with either model. If a server rejects `max_completion_tokens`, turn on **Send max_tokens**.
- **Tools** (none or more): each tool node is one thing the agent may do. It is told to the model under the
  tool node's name, so give each its own name.
  - **Query Data Tool** reads records with Medusa's Query, only from the **entities** and **fields** you list. A name
    ending in `.*` allows everything below it (`items.*` includes `items.variant.title`). For `order`, the
    amounts are computed by Medusa (discounts and tax included), in the currency's major unit and rounded, without the
    `raw_*` copies Medusa keeps. Medusa computes item totals only when an order-level total is asked for, so the tool always asks
    for it and leaves out what the agent did not request. A field or a filter on a
    field outside the list is refused and the model is told why, so it cannot probe data it may not read. Rows are
    capped per call (20 by default, up to 100).
  - **HTTP GET Tool** reads from one web service. The agent chooses a path and query below the **base URL** you set,
    never another host. Only GET is sent, redirects are not followed, and the HTTP request node's rules apply, so
    this server and cloud metadata addresses are refused. An optional credential is sent only to hosts it allows.

  - **Propose Workflow Tool** is how an agent *changes* things, and it never does it itself. You give it a
    **workflow id** and an **input schema** (JSON Schema, `type: object` with `properties`). When the agent calls it, the
    arguments are checked against the schema and recorded as a **proposal**; the workflow is not run. A proposal that
    does not fit the schema, or has a value starting with `=`, is refused and the model is told why.

The agent is told the task (**Task**, which can be an expression such as `{{ $trigger.data.question }}`) and
optional standing **Instructions**. It then calls the model, runs the tools the model asks for, and gives the
results back until the model answers. A tool that fails or is refused is reported to the model as an error, and the
agent carries on. Output `completed` carries `{ status, text, steps, tool_calls, usage }`. Output `stopped` carries
the same plus a `reason`, and follows when the agent used all its **model calls** (8 by default, up to 25), used up its
**token budget** (50,000 input and output tokens by default, up to 500,000), or the model ended without an answer
(cut off by its token limit, say). `text` is then whatever the model had written.

- **Changes need a person.** The agent's output always has `proposed_actions` (up to 10) and `proposal_summary`, a
  numbered text for a person to read. To act on them, follow the agent's `completed` output with a **Human approval**
  node (its message can be `{{ $json.proposal_summary }}`), and its `approved` output with **Apply Agent Actions**.
  That node runs the proposals only when the input says they were approved, and only the workflows in its **Workflows
  it may run** list, whatever the agent proposed. If any proposal names another workflow, it is refused before the first
  one runs. It needs durable mode, as the approval does.
  - Each action runs in its own transaction, one after another. If one fails, the node stops and follows `failed`
    (with `applied`, `failed` and `skipped` in its output) instead of raising an error, because a retry would run the
    actions already done a second time.
  - If a node after it fails for good, the actions are undone with each workflow's own compensation, newest first.
  - A rejected or timed-out approval runs nothing. The workflows themselves decide what an action can do, so give the
    schema only the fields the task needs.
- **Tools that only read.** Query Data and HTTP GET cannot change anything. Give the agent's `text` to later nodes as data: it is
  the model's words, and a record or web page it read may have tried to steer it. The agent is told to treat tool
  results as data and not instructions, which lowers the risk, not to zero.
- **What leaves your server.** Whatever the tools read, and the task, goes to the model provider. List only the fields
  the task needs, and leave out personal data such as emails and addresses.
- **The run log shows every step.** Each model call and each tool call is logged under the agent, with its input and
  output, so you can see what the agent asked for and what it was given. This includes the data the tools read.
- **Cost.** Every step sends the whole conversation again, so the token budget is the real limit on cost. An agent
  stopped by it still used what it spent.
- Not built yet: memory between runs and streaming. A model node
  for another provider only has to accept the same input (`system`, `messages`, `tools`, in the shape of Anthropic's
  Messages API) and return `{ content, stop_reason, usage }`.

### File nodes: uploads, Excel, PDF and Convert to File

An admin user can start an automation with files. In the editor's **Test run**, a **Files to upload** picker appears when the
automation has an **Uploaded File**, **Uploaded Files**, **Uploaded CSV or Excel** or **Uploaded PDF** node. The same thing is
`POST /admin/automations/<id>/upload`, a multipart form with the files in a field named `file` (up to 10 files, 10 MB each and
50 MB together) and any other text fields, for a signed-in admin user only. The files are written to the File Module (private)
as exact bytes, and the run starts with
`$trigger.data = { file, files, fields }`: `files` lists them as `{ id, filename, mime_type, size_bytes }`, `file` is the first, and
`fields` are the form's text fields. An automation with no receiving node refuses an upload, and if the run cannot start the files
are removed again.

- **Uploaded File** takes any file: allowed extensions, a size limit, and the text when it is UTF-8 text.
- **Uploaded Files** lists the files without reading them (`files`, `count`), and can require types or a minimum count. To
  handle each one, **Loop over items** over `{{ $json.files }}` and give the node inside the loop `file: ={{ $json }}`.
  A node that is given a file must be given one uploaded to this run, whatever its source; its details are the ones recorded at
  upload.
- **Uploaded CSV or Excel** reads a CSV (comma, semicolon or tab) or an `.xlsx` workbook into `rows`, `columns` and `count`,
  and refuses a file that lacks a required column or has no rows. For Excel, choose a `sheet` by name or position (the first
  visible sheet by default); `sheets` lists them. A date comes as Excel's serial number, a formula as the value Excel last
  saved, and an entirely empty column is left out. An old `.xls` file is refused: save it as `.xlsx` or CSV. A workbook that
  expands past 50 MB is refused. Its `text` goes to a **CSV Source** of Inventory Sync, Price Sync or Product Import:
  `text: ={{ $('Uploaded CSV').json.text }}`. The "Upload a stock CSV" template wires that up.
- **Uploaded PDF** reads the text of up to 200 pages (`pages`, `text`, `page_count`). A scanned PDF has no text to read and
  comes out with `has_text: false`: there is no OCR. A password-protected or damaged PDF is refused, and so is one that takes more
  than 30 seconds.
- **PDF Generator** (`pdf_generator`) writes A4 or Letter invoices, receipts, packing slips and reports using LibPDF.
  Set `title` and optionally `issuer`, `reference`, `text`, `total` and `notes`. Supply the formatted final total from the order.
  For a table, set `items` to `={{ $json.items }}` and `columns` to e.g. `[{"field":"title","label":"Item"},{"field":"quantity","label":"Qty","align":"right"}]`.
  Headers repeat across pages. The node returns `{ file, pages }` with a private File Module ID by default.
  Set `access` to `public` to request a URL. Limits are six columns, 3,000 rows, 100 pages and 10 MB.
  Each row must fit on a page. Text must be supported by the embedded DejaVu Sans fonts.
- **Convert to File** turns data into a file: a list into **CSV** or **Excel**, any data into **JSON**, or text into a text
  file. Name the `columns` when their order matters (data stored in the database comes back with its fields shortest name first).
  CSV text starting with `=`, `+`, `-` or `@` gets a leading quote unless you turn that off, and in Excel it is always stored as
  text. The file is kept in the File Module (private or public); its `id` goes to the next node, and the text formats also come
  out as `text`. Excel files are always kept.
- **Keep the file** (on by default, on the Uploaded nodes) leaves the upload in the File Module. Turn it off and the node deletes
  the file once it has read it. A file the node refuses stays, so a bad upload can be looked at.
- **Trying an upload node:** in a node's **Test data** panel, **Choose file** and **Run with this file** run that node on its own
  with the files you chose, as if the run had started with them. They are removed again afterwards and nothing is recorded in the
  run history. (`POST /admin/automations/<id>/nodes/<nodeId>/upload`, multipart, with the form's unsaved settings as `parameters`.)
- Only a run an admin user starts by hand carries files. A webhook, schedule or event cannot name a stored file, and these
  nodes refuse such a run.
- There is no new trigger type: an upload is a manual run with files. A public, token-based upload URL is not offered.

### PostgreSQL query node

The **PostgreSQL query** node uses Medusa's existing Knex connection from the application container. Write SQL
in `Query` and use `?` placeholders for values in the ordered `Bindings` array, for example:

```sql
select id, email from customer where email = ?
```

Set the binding to an expression such as `={{ $json.email }}`. The output is `{ rows, row_count, returned_rows,
truncated, command }`; `max_rows` limits rows passed to later nodes (default 1,000, maximum 10,000), and
`timeout_ms` cancels a query that exceeds its timeout (default 30 seconds, maximum 60 seconds). SQL runs with
the permissions of the Medusa database connection, so automation authors should be trusted with those database
permissions. Use bindings for values rather than concatenating them into the SQL text.

### PostgreSQL backup and file upload nodes

The **PostgreSQL backup** node runs `pg_dump` against the database URL configured in Medusa and creates a
custom-format dump (`.dump`) in a private temporary directory on the application host. `pg_dump` must be
installed and available on `PATH` (or set `pg_dump_path`). The node has configurable timeout and maximum
artifact size limits. Its output includes `file_path`, `filename`, `mime_type` and `size_bytes`.

Connect it to **Upload file** to stream that artifact through Medusa's configured File Module provider (Local,
S3 or a custom provider). The upload node can also upload small inline `content` (UTF-8 or base64). Successful
uploads of backup artifacts remove the local temporary file. Both nodes are simple-mode only: the temporary
path is host-local and cannot be passed safely between durable workers or separate application servers. The
database backup contains the whole database, so restrict who can edit or run this automation and who can read
the destination file.

### S3 storage node

The **S3 storage** node uses **Upload** by default and streams an incoming PostgreSQL backup artifact to AWS S3 or a compatible
service such as Cloudflare R2 or MinIO. It uses multipart uploads for large files. Set the bucket and, if
needed, the object key; by default the incoming filename is used as the key, so uploading the same key replaces
the existing object. After a successful upload, the local backup artifact is removed. Small inline UTF-8 or
base64 content is also supported (up to 10 MB).

- **List** returns one page of objects, with optional prefix and page size. Pass
  `next_continuation_token` to another List call for the next page.
- **Get metadata** returns the object's size, content type, ETag, last modified time,
  version ID, and user metadata without downloading its body.
- **Download** streams the object to a private local file and returns `file_path`, `filename`,
  and object metadata. The default limit is 1024 MiB. Pass the result to a file upload node
  on the same host. The temporary artifact cleanup removes old files when a later backup
  or download allocates an artifact directory.

Create an **S3 account** under *Automations → More → Credentials*. Enter its optional endpoint (blank for AWS
S3), region, access key ID, secret access key, and path-style setting; select that saved account in the node.
The optional `allowed_hosts` restriction on the credential applies to its endpoint. For Cloudflare R2 set the
region to `auto`. Custom endpoints accept HTTP to support private MinIO installations; use HTTPS for endpoints
across an untrusted network. This node is simple-mode only because backup artifacts are local to one host. The
**Back up PostgreSQL to S3-compatible storage** template connects the backup and upload nodes.

### Compression node

Compress or decompress managed files in a simple automation. Use **Gzip** with
one file or **ZIP** to bundle up to 100 files. ZIP extraction returns a `files`
array of managed artifacts. A ZIP with one regular file also exposes its file
path directly for the next node. For larger bundles, pass `files` to **Split Out**.
The byte limit applies to the total input and expanded output (1 GiB by default).

Example: **S3 storage (Download) → Compression (Decompress) → Extract From File**.

### Extract From File node

Connect **S3 storage → Download** to **Extract From File** in a simple automation.
The node reads the incoming managed file (up to 10 MiB of UTF-8), detects CSV or JSON
from its filename or content type, and passes the parsed data to the next node.
Choose a format explicitly if your source has no usable filename or content type.
CSV has a header row by default and returns an array of objects. Turn off headers
to get arrays of cells, or set a custom delimiter. CSV extraction is capped at
250,000 cells. JSON returns its parsed value.

### Duplicate, export, import and templates

- **Duplicate** (on the automation page) creates an inactive copy named "… (copy)", keeping its failure handler.
- **Export** downloads `<name>.automation.json`:

  ```json
  { "format": "medusa-automation", "version": 1, "name": "…", "trigger_type": "event",
    "trigger_event": "order.placed", "execution_mode": "simple", "variables": {},
    "graph": { "nodes": [], "connections": [] }, "layout": {}, "notes": [] }
  ```

  It has no id, webhook token, active state or failure handler: those belong to one install.
- **Import** (on the list) reads such a file and creates a new, inactive automation. The server validates it like
  any other, so a file that uses a node this install does not have is refused with the reason.
- **Templates** (on the list) are ready-made files made of built-in nodes only, created inactive, each with a note
  on the canvas that says what to change. They live in `src/admin/lib/templates.ts`.
  Besides the small starters there are twelve **showcase automations** (`src/admin/lib/showcase-templates.ts`), each a
  real-world use of the cluster nodes: a nightly supplier price feed and a 15-minute warehouse stock feed (SFTP into
  Price Sync and Inventory Sync, with guard rails), supplier products reviewed by a person before they are created,
  a daily finance export to SFTP and S3, a marketplace product feed, a VIP tier on lifetime spend, a post-purchase
  follow-up, a review request timed from delivery, an AI second opinion on high-value orders with a person in charge, an AI
  morning digest, a daily low-stock and out-of-stock alert, and a once-per-drop low-stock alert. Credentials, addresses and thresholds in them are placeholders that the note on each canvas lists.

## Install

```ts
// medusa-config.ts
module.exports = defineConfig({
  plugins: [{ resolve: "medusa-plugin-automations", options: {} }],
  modules: [
    // event triggers and durable executions need the Redis modules
    {
      resolve: "@medusajs/medusa/event-bus-redis",
      options: { redisUrl: process.env.REDIS_URL },
    },
    {
      resolve: "@medusajs/medusa/workflow-engine-redis",
      options: { redis: { redisUrl: process.env.REDIS_URL } },
    },
  ],
})
```

Then run `npx medusa db:migrate`.

## An automation

```json
{
  "name": "Flag large orders",
  "trigger_type": "event",
  "trigger_event": "order.placed",
  "is_active": true,
  "variables": { "threshold": 10000 },
  "graph": {
    "nodes": [
      { "id": "t", "name": "Trigger", "type": "trigger" },
      {
        "id": "check",
        "name": "Is large",
        "type": "if",
        "parameters": { "condition": "={{ $json.total > $vars.threshold }}" }
      },
      {
        "id": "notify",
        "name": "Notify",
        "type": "http_request",
        "parameters": {
          "method": "POST",
          "url": "https://example.com/hooks/orders",
          "body": { "order_id": "={{ $('Trigger').json.id }}" }
        }
      }
    ],
    "connections": [
      { "source": "t", "target": "check" },
      { "source": "check", "target": "notify", "output": "true" }
    ]
  }
}
```

A graph has exactly one `trigger` node. Nodes run one at a time; a connection
delivers the source node's output to its target as `$json`. The first failing
node fails the run. A run stops after 200 node executions.

## API

| Route | Purpose |
|---|---|
| `GET /admin/automations` | List (`limit`, `offset`, `q`, `trigger_type` (manual, event, webhook, cron), `status` = `active`/`inactive`, `in_progress=true`), each with `running_runs` and `waiting_runs` |
| `GET /admin/automation-runs` | Runs of every automation, newest first (`limit`, `offset`, `status` = running/waiting/success/failed/canceled, `from`, `to` as ISO dates or times, `automation_id`, `q` matching the automation's name, the run id or the error). Each run has `automation_name`; the node log is left out |
| `GET /admin/automations/:id/runs/:run_id` | One run with its node log |
| `POST /admin/automations/:id/runs/:run_id/cancel` | Stop a run that is running or waiting (400 if it already finished). See Stopping a run |
| `POST /admin/automation-runs/bulk` | `{ action: "cancel" \| "delete", ids }` (at most 200): stops the runs that are in flight, or deletes the finished ones. Answers `{ done, skipped }` |
| `POST /admin/automations` | Create |
| `GET /admin/automations/:id` | Retrieve |
| `POST /admin/automations/:id` | Update |
| `DELETE /admin/automations/:id` | Delete |
| `POST /admin/automations/:id/run` | Run now with `{ "data": ... }` |
| `POST /admin/automations/:id/nodes/:node_id/run` | Run one node alone, for real, with no run record. Body (all optional): `parameters` (unsaved settings to try), `type` (for a node not saved yet), `input`. Returns `node_run`, `input_source` and `from_run_id` |
| `GET /admin/automations/:id/runs` | Run history with the per-node log |
| `GET /admin/automation-credentials` | The stored credentials with the automations that use each, never their secrets. See Credentials |
| `POST /admin/automation-credentials` | Add one: `{ name, type, values, allowed_hosts?, description? }` |
| `POST /admin/automation-credentials/:id` | Change it. A value that is left out or empty keeps what is stored; for a custom credential `null` removes a field |
| `DELETE /admin/automation-credentials/:id` | Delete it. Refused while automations use it, unless `?force=true` |
| `GET /admin/automation-nodes` | Available node types |
| `GET /admin/automation-workflows` | Workflows found in the app (`q`, `source`, `category`) |
| `GET /admin/automation-workflows/:id` | One workflow with its input and output as JSON Schema |
| `POST /admin/automation-workflows/:id` | Edit how a workflow is shown and its input schema |
| `DELETE /admin/automation-workflows/:id` | Go back to what was discovered |
| `POST /hooks/automations/:token` | Public webhook trigger |

The webhook URL contains the automation's `webhook_token`, which is its only
credential. It works only while the automation is active and its trigger type
is `webhook`.

## Triggers

- `manual`: only through the run route.
- `event`: any event on the Medusa event bus, matched by name. Activation can
  take up to 15 seconds to be noticed. Each automation is limited to 60
  event-triggered runs per minute per process, which stops an automation that
  causes its own trigger event from looping forever.
- `webhook`: the public route above. The trigger data is `{ body, query }`.
- `cron`: a five-field schedule (`trigger_cron`, e.g. `0 9 * * 1-5`) read in an
  IANA time zone (`trigger_timezone`, default UTC). The trigger data is
  `{ scheduled_for, cron, timezone }`. Only active automations are scheduled;
  `next_run_at` holds the next time and is null otherwise. A job checks once a
  minute, so firing is accurate to the minute, and the next time is saved before
  a run starts, so a run never fires twice. A tick missed while the server was
  down runs late if it is within `AUTOMATIONS_CRON_GRACE_MINUTES` (default 60),
  otherwise it is skipped. Six-field (seconds) schedules are not accepted.
  `GET /admin/automations/cron-preview?cron=&timezone=` validates a schedule and
  returns its next five times. Run `medusa db:migrate` after upgrading: the
  automation table gains `trigger_cron`, `trigger_timezone` and `next_run_at`.

### Several triggers on one automation

An automation can start in several ways at once, such as on an event and on a
schedule. `triggers` is the list, set with `POST /admin/automations` or
`POST /admin/automations/:id`:

```json
{ "triggers": [
  { "type": "event", "event": "order.placed", "filter": "$json.total > 100" },
  { "type": "cron", "cron": "0 9 * * 1-5", "timezone": "Europe/Berlin" },
  { "type": "webhook" }
] }
```

- Types are `event`, `cron` and `webhook`. Up to 12 triggers, and one webhook
  (an automation has one webhook URL). Running it by hand always works and is
  not a trigger: an empty list means manual only.
- Each trigger has an `id`, made for you when left out. A run says which trigger
  started it in `trigger.trigger_id`.
- Each schedule has its own `next_run_at` in the list; the automation's
  `next_run_at` is the earliest. A schedule that is not edited keeps its time
  when you save other changes.
- The `trigger_type`, `trigger_event`, `trigger_cron` and `trigger_timezone`
  fields still work. On a request they describe a single trigger and replace the
  list (an event filter already on a lone event trigger is kept). On a response
  they show the first trigger, which is also what the list filter `trigger_type`
  matches. An event that matches several event triggers of one automation starts
  it once, on the first whose filter passes.
- Run `medusa db:migrate`: the table gains `triggers`, filled from the old
  columns.

### Event filters

An event trigger can have a `filter`: an expression that decides whether the
event starts a run. `$json` is the event's data, `$trigger.name` its name, and
`$vars` is not available. `$json.total > 100`, `{{ $json.total > 100 }}` and
`={{ $json.total > 100 }}` are the same. A false result ignores the event: no
run is made and nothing is logged. A filter that fails to evaluate (it reads a
field that is not there in a way that throws) starts nothing and logs a
warning. The syntax is checked when you save. In the admin, **Try the filter on
sample data** evaluates it with the same interpreter the server uses.

### The test webhook URL

A webhook trigger has two URLs: `POST /hooks/automations/<token>` runs the
automation (active only), and `POST /hooks/automations-test/<token>`, which does
nothing until you listen for a call:

- `POST /admin/automations/:id/webhook-test` starts listening for two minutes
  (and forgets an earlier capture), `GET` says whether it is listening and returns
  the captured call, and `DELETE` stops it.
- The first call to the test URL is **captured, not run**: `{ body, query,
  received_at }` (headers are not kept), and the URL goes quiet again. It works
  whether or not the automation is active. A call that arrives while nothing is
  listening gets a 404.
- In the admin (Trigger, Webhook) the payload appears as soon as it arrives. **Use
  as sample data** saves it as the automation's sample trigger data
  (`metadata.trigger_sample`): the Test run box and the expression suggestions use
  it until a real run exists. **Run with this** starts a test run with it.
- Listening is kept in the cache module, so with several servers a shared cache
  (Redis) is needed for the call to find the listener.

### Run retention

Runs pile up, so a nightly job (03:17) deletes finished runs (`success` or
`failed`) that started more than 30 days ago, with their node logs. Runs that
are `running` or `waiting` are never deleted. Set `AUTOMATIONS_RUN_RETENTION_DAYS`
to change the period (a whole number of days), or to `0` or `off` to keep runs
forever. One pass deletes at most 50,000 runs, so a large backlog is cleared over
a few nights. Deleted runs cannot be brought back. The runs page shows the period.

### Stopping a run

A run that is running or waiting can be stopped: **Stop run** in the editor, **Stop** on a row of
the Runs page (or tick several rows and use **Stop N** / **Delete N**), or `POST
/admin/automations/:id/runs/:run_id/cancel`. The run gets the status `canceled` (the Runs page has a
filter for it), keeps its log up to that point and is never resumed. **Nothing is rolled back**: what
its nodes already did stays done, and the failure-handler automation does not start, because a stop is
not a failure.

- **Simple runs** stop where they are. The executor looks for a stop request once a second, cuts off
  the HTTP request a node is waiting on and starts no other node. A node that is in the middle of
  something else (a database write, a workflow) finishes it first, then the run stops. The node that
  was interrupted shows as canceled in the log.
- **Durable runs** stop at the next step: steps that have not started skip themselves. A run that is
  parked on a Wait or a Human approval is stopped at once, and its approval leaves the Approvals page.
- A run that waits for another with **Run automation** stops that one too, within a second.
- A webhook caller that was waiting for an answer gets 409 `{ run_id, status: "canceled" }`.
- Canceled runs are deleted by retention like other finished runs.
- Run `medusa db:migrate` after upgrading: the allowed run statuses gain `canceled`.

### Retrying a failed run

`POST /admin/automations/:id/runs/:run_id/retry` continues a failed run from the
node that failed. It makes a new run (`trigger.retry_of` is the failed run's id).
The nodes that had succeeded are copied into it, marked `reused`, and are not run
again, so a charge or an email made before the failure is not repeated. The new
run uses the graph version the failed run used, not the current one. Only
simple-mode runs that stopped at a failed node can be retried: a durable run is
rolled back when it fails, so it has to be run again from the start. A retry can
itself fail and be retried. In the admin it is the **Retry from failed node**
button.

### Running one automation from another

Use **Run Automation** to call a saved graph. **Run Workflow** calls a Medusa
workflow by ID. An automation can contain both.

1. Open the child in the editor and select its trigger. Under **Reuse in
   other automations**, choose **Reusable library**. Optionally supply
   input and output schemas, or restrict calls to named parent IDs. Save
   changes. The list's **Reusable library** filter shows opted-in entries.
   Existing graphs stay callable outside the library. **Private** refuses
   new calls, including calls pinned to old versions.
2. Finish a result branch with **Return Data**. Leave the value unset for
   pass-through or map output fields. With explicit returns, exactly one
   return must execute. Sibling branches still finish. An output schema
   requires a return node. Graphs without one keep their last successful
   output behavior.
3. Add **Run Automation** to the parent. Review the child connections
   and choose latest or pin a saved graph version. Only the graph and
   its schemas are pinned. Permissions, variables and execution mode
   come from the current automation. Inactive children can still be called.
4. In **Inputs**, map fields or use incoming data. **Output** provides
   copyable expressions. In **Test**, validate the resolved payload without
   dispatch, or explicitly run the child against the store.
5. In the run log, expand **Child runs** to open individual runs. The child
   log links back to its parent. The child's trigger shows saved callers
   under **Called by**. Dynamic expression targets are resolved at run time.

The child receives the mapped input as trigger data. Its trigger also
contains the parent automation, run and node IDs and the chain of callers.
Static cycles are refused on save. Runtime checks stop recursive calls and
limit the chain to five automations. Input constraints apply to calls from
other automations. Each item in a batch is checked before dispatch.

With **Wait for completion** on, the node waits up to 300 seconds by
default and propagates failure to the parent's error handling. Turning it
off returns the new run ID immediately. A per-item call always waits and
returns results in input order. Set concurrency between one and five.
A durable retry reuses the child run for the same parent run, node and item
index. Parent rollback does not undo independent child side effects.

#### Repeatable dispatch demo

The [dispatch briefing](examples/dispatch-briefing.json) calls the
[order snapshot](examples/live-order-snapshot.json) with a limit of five.
The snapshot uses Medusa's `get-orders-list` workflow. If no orders exist
it returns three labeled examples. No orders are created or updated.
Run the parent without input and open **Shift briefing**. To use the files
on another store, import the child first and replace the parent's
`automation_id` and `version` with that store's child ID and saved version,
or omit the version to follow the latest graph.

## Built-in nodes

Keys are shared across runs and versions of one automation, separately for each node type.
Use a prefix when two nodes need independent keys, for example `=invoice:{{ $json.id }}`.
Claims and storage writes persist even if a later step fails. Keep external actions idempotent.
Durations are whole seconds from 1 through 7,776,000 (90 days). Omit the optional
TTL for permanent state. Expired entries become unavailable immediately and are cleared daily.

Debounce and Wait for Event require durable mode. Timed branches resume on the next
wait sweep. Events match only while the run is parked and before its deadline.
A single event can resume several waiting runs. Use the field and expected value
together to correlate by order or customer. A match uses exact equality on one
top-level field. The downstream node can read `$json.event.data` and `$json.input`.

| Type | Parameters | Output |
|---|---|---|
| `trigger` | none | the trigger data |
| `run_once` | `key`, optional `ttl_seconds` | Input on `first` or `duplicate` |
| `rate_limit` | `key`, `limit` (1–10,000), `seconds` | Input on `allowed` or `limited`. A fixed window starts with the first accepted run |
| `persistent_storage` | `key`, `operation` (get, set, delete), `value` for set, optional `ttl_seconds` | Encrypted JSON storage. Returns `{ input, found, value }` with the previous value on delete |
| `debounce` | `key`, `seconds` | Input on `latest` after a quiet period. Earlier runs follow `superseded` at their deadlines |
| `wait_for_event` | `event`, `seconds`, optional `field` and `expected` | `{ input, event }` on `matched`, original input on `timeout` |
| `set` | `values`, `keep_input` | `values`, optionally merged over the input |
| `if` | `condition` | the input, on output `true` or `false` |
| `http_request` | `url`, `method`, `headers`, `query`, `body`, `timeout_ms`, `fail_on_error_status` | `{ status, headers, body }` |
| `order_lookup` | `order_id`, `display_id`, `customer_email`, `customer_id`, `status`, `since`, `until`, `limit` (default 20, up to 100) | `{ count, matching, order, orders }`, newest first, on output `found` or `not_found`. Each order has `id`, `display_id`, `status`, `currency_code`, `created_at`, `email`, `customer_id`, `items` (`sku`, `title`, `quantity`, `unit_price`, `subtotal`, `discount`, `tax`, `total`) and `totals` (`shipping`, `discount`, `tax`, `total`, `paid`, `refunded`). The totals are Medusa's own, in the currency's major unit and rounded to its decimals. Discount and shipping are before tax. A filter you set whose expression has no value (an email missing from the trigger, say) **fails the node**; it is never dropped, which would return someone else's orders |
| `customer_lookup` | `customer_id`, `email`, `include_order_summary`, `limit` (default 20, up to 100; 50 with the summary) | `{ count, matching, customer, customers }` on `found` or `not_found`. A customer has `id`, `email`, names, `phone`, `company_name`, `has_account`, `created_at` and `groups`. With `include_order_summary`, `order_summary`: `orders`, `first_order_at`, `last_order_at` and `by_currency` (`orders`, `total_spent`) for orders that are not canceled and were placed while signed in. Currencies are never added together, and a customer with more than 2,000 orders gets `{ complete: false }` instead of a partial total |
| `run_workflow` | `workflow_id`, `input` | the workflow's result |
| `run_automation` | `automation_id`, optional `version`, `input`, `wait`, `timeout_seconds`, `for_each`, `items`, `concurrency` | child result or a background run reference |
| `return_data` | optional `value` | explicit result of this automation |
| `log` | `label`, `data` | the input, unchanged; prints `data` (default: the input) to the server log and shows it in the run log, cut at 10,000 characters |
| `switch` | `value`, `cases` (`[{ name, equals }]`) | the input, unchanged; follows the output named by the first case whose `equals` is deeply and strictly equal to `value` (`100` is not `"100"`), or `default`. Each case is an output of the node, so the editor draws one connection point per case. Saving is refused for a wire from a case that no longer exists, a repeated or empty name, or the name `default` |
| `stop` | `fail`, `message` | the input, unchanged, with no outputs: it ends its path as a success and logs `message`. With `fail` on it fails the run with `message` instead (in durable mode earlier steps are then compensated). Saving is refused for `fail` without a message |
| `query` | `entity`, `fields`, `filters`, `order`, `limit` (1-1000, default 50), `offset` | `{ data, count }` read with Medusa's Query, for example `entity: "customer"`. It reads with the permissions of the server, so anyone who can edit automations can read any entity |
| `emit_event` | `name`, `data` | the input, unchanged; raises a Medusa event with `data` (default: the input). Refuses to emit the event the run started on; a loop through two automations is not detected. In durable mode a retried step emits again |
| `metadata` | `operation` (`get`/`set`), `entity` (`customer`/`order`/`product`), `id`, `values` | `{ id, entity, metadata }`. `set` merges `values` into the stored metadata through the entity's update workflow (so its events fire); a key set to `null` or empty text is removed. In durable mode a later failure restores the previous metadata |
| `filter` | `condition` (an expression, evaluated per item with `$item` and `$index`), `keep` (`matching` or `not_matching`), `items` | the list of the items kept. The list is `items` or the node's input, which must be an array |
| `sort` | `by` (a path such as `customer.email`, or an expression with `$item`; empty sorts the items themselves), `order` (`asc`/`desc`), `items` | a sorted copy. Numbers sort by size, text by text, missing values come last, equal items keep their order |
| `limit` | `count`, `skip`, `from` (`start`/`end`), `items` | the first or last `count` items after skipping `skip` |
| `summarize` | Optional `group_by` array of field paths, `operations` as in Aggregate, optional `items` | List of report rows with each grouping path as a literal column name. Omit groups for a single summary row. Use distinct output names |
| `validate_data` | `rules` array of `{ field, kind, required?, min?, max? }`, optional `items` | Both branches return `{ valid, invalid }`. Any rejected record selects `invalid` with zero-based index, original item and errors. Fields are required by default. Kinds include any, string, number, integer, boolean, email, array and object. Numeric bounds are inclusive and accept numeric text without changing it |
| `rename_fields` | `mappings` array of `{ from, to }`, optional `items` | Applies simultaneous top-level renames to a record or list. Preserves unmapped fields, skips missing sources and rejects overwrites |
| `aggregate` | `group_by` (path), `operations` (`[{ op, field, as }]`, op is `count`, `sum`, `avg`, `min`, `max`, `first`, `last`, `list` or `unique`), `items` | one object, or without `group_by` the object of the whole list; with `group_by` a list of `{ key, ...operations }`. Without operations it counts. `sum` and `avg` ignore values that are not numbers |
| `split_out` | `field` (path to a list inside the input), `include` (paths of the parent to copy onto every item) | the list, so the next node can work on the items |
| `remove_duplicates` | `fields` (paths that make two items the same; empty compares the whole item), `keep` (`first`/`last`), `items` | the list without repeats, in its original order |
| `compare_datasets` | `a` (default: the input list), `b`, `key` (field that identifies an item), `fields` (what to compare; empty compares whole items) | `{ only_a, only_b, same, different }`, where `different` is `[{ key, a, b }]`. Saving is not refused for repeated keys, but the run fails on one, so remove duplicates first |
| `date_time` | `operation` (`add`, `subtract`, `diff`, `start_of`, `end_of`, `format`), `value` (default: now), `other`, `amount`, `unit`, `format` (`iso`, `date`, `time`, `datetime`, `unix`, `unix_ms`), `timezone`, `as` | an ISO text, a number (`diff`, `unix`), or text for `format`. Dates without a zone are read as UTC; months are calendar months (31 Jan + 1 month is 28/29 Feb); weeks start on Monday. With `as` the result is put in that field of the input object |
| `crypto` | `operation` (`hash`, `hmac`, `verify_hmac`, `uuid`, `random`, `base64_encode`, `base64_decode`), `value` (default: the input), `algorithm` (`sha256`, `sha512`, `sha1`, `md5`), `secret`, `signature`, `encoding` (`hex`/`base64`), `length`, `as` | the digest, signature, id or token; `verify_hmac` gives `true` or `false` using a constant-time comparison and ignores a prefix such as `sha256=`. Keep secrets in credentials and read them with `$credentials`. `uuid` and `random` give a new value each time a step runs, so a retried durable step differs |
| `csv` | `operation` (`parse`/`stringify`), `text`, `items`, `delimiter`, `header` (default true), `columns` | parse: a list of objects (or of lists without `header`); every value is text, up to 10 MB and 100,000 rows. stringify: CSV text with `\r\n` line ends |
| `no_op` | none | the input, unchanged |
| `loop` | `items`, `batch_size` (1-1000, default 1) | outputs `loop` (the current item or batch) and `done` (the list of what the loop body made). Return wires in simple mode; an explicit Loop end in durable mode. See Loops |
| `loop_end` | none | finishes one durable loop iteration with its input as the result |
| `merge` | `mode` (`append`, `merge_objects`, `by_position`, `by_field`), `field`, `join` (`inner`, `left`, `outer`) | waits for every node that connects to it, then combines what they delivered. See Merge |
| `send_notification` | `channel`, `to`, `subject`, `text`, `html`, `template`, `data`, `provider_data`, `from`, `receiver_id`, `preview_only` | Uses the `automation-send-notification` workflow and Medusa’s `sendNotificationsStep`. Choose a configured channel or use an expression. Enter up to 100 recipients. For the shared Admin feed, choose `feed`, leave To blank and set the title and message. Enable **Show instead of sending** to preview without calling the provider. Live runs return the input with `channel`, `notification_id` and `notification_ids`. Retries can send again. |
| `send_email` | `to` (address, comma list or array), `template`, `data`, `subject`/`html`/`text`, `from`, `channel` (default `email`; the editor offers the channels that have a notification provider, named after it) | the input with `notification_id` added; sends through Medusa's notification module, one notification per address. It needs a notification provider for the channel in `medusa-config` and fails with a message that says so if there is none. A durable retry sends again. With `preview_only` on it sends nothing: it shows the message (to, subject, body or its text, and a template with its data) as a box in the server log, adds `notification` and `previewed: true` to the output, and `notification_id` stays `null` |
| `show_notification` | `to` (an address, a number, a name, or a list), `channel` (default `email`, only a label; the editor offers the channels that have a provider, and the usual ones marked as preview only), `subject`, `body`, `data` (shown under the message) | the input with `notification` added: `{ id, channel, to, subject, body, shown_at }`. Sends nothing and needs no provider: the message is printed as a box in the server log and kept in the run, with saved secrets removed and the text cut at 10,000 characters. Use it to build and try an automation before it has recipients; swap in Send email when it reads right |
| `send_sms` | `to` (a number, comma list or array), `text` or `template` (+ `data`), `from`, `country_code`, `channel` (default `sms`; the editor offers the channels that have a notification provider), `preview_only` | the input with `notification_id` (and `notification_ids` for several numbers) and `sms` added: `{ recipients, encoding, characters, segments }`. Sends one text per number through Medusa's notification module on the `sms` channel, so it needs an sms provider in `medusa-config` and fails with a message that says so if there is none. Numbers lose spaces, dashes, dots and brackets, `00` becomes `+`, and with `country_code` a number with one leading zero becomes international (`0241234567` and `233` give `+233241234567`); without it local numbers are sent as written. A number listed twice gets one text, and a list is capped at 100. `sms` counts the message as GSM-7 (160 characters, then 153 per part; `[ ] { } \ ^ ~ | €` count twice) or UCS-2 (70, then 67) when it has other characters. With `preview_only` it sends nothing: the message and its length are shown as a box in the server log and the output has `previewed: true`. A durable retry sends again |
| `respond_to_webhook` | `status` (200-599, default 200), `body` (default: the input), `headers` | `{ status, headers, body }`; see Answering a webhook |
| `approval` | `title`, `message`, `timeout` and `timeout_unit` (`minutes`, `hours` (default) or `days`; default 7 days, 1 minute to 90 days), `reminder_after` and `reminder_unit`, `reminder_to`, `reminder_template` | durable mode only; the input with `approval` added, on output `approved`, `rejected` or `timed_out`. See Human approval |

`http_request` can call other services on the machine and in its network
(`localhost`, private ranges), as well as the internet. It refuses:

- **This server itself**: its own port on any address of this machine (`PORT`,
  default 9000), and any name it is known by: the admin backend URL,
  `MEDUSA_BACKEND_URL`, and the comma list in `AUTOMATIONS_SELF_URLS` (set it
  if the server is also reached through a proxy or another port). Otherwise an
  automation could call the admin and store APIs with the server's own power.
  A different DNS name that points at this server cannot be recognised.
- **Link-local addresses** (`169.254.0.0/16`, `fe80::/10`), which include cloud
  metadata endpoints such as `169.254.169.254`.

It does not follow redirects and reads at most 1 MB. The hostname is checked
before the request is made, so DNS that changes in between can defeat the
check: use an egress firewall if untrusted people can edit automations. Because
private addresses are reachable, anyone who can edit automations can reach
every service the server can, such as a database admin page or an internal API.

In durable mode `run_workflow` requests cancellation of completed nested
workflows in reverse order when a later node fails permanently. Only steps
with compensation handlers can undo their work. Emitted events remain
delivered. Engine-only workflows and simple mode have no downstream rollback.

Treat automation editing as a privileged operation. Workflow policies can
limit which automations dispatch a workflow and require human approval.
See [Run Workflow editor](#run-workflow-editor) for details.

### When a node fails

By default a failing node fails the run. A node's `on_error` setting changes
that, in simple and durable mode alike ("If this node fails" in the editor):

| `on_error` | What happens |
|---|---|
| `stop` (default) | the run fails |
| `continue` | the run goes on from the node's normal output, and the next node receives `{ error: { message, node } }` instead of data |
| `branch` | the node gets an extra `error` output; a failure follows it with `{ error: { message, node } }`, and success follows the normal output |

The node still shows as failed in the run log, but the run can succeed. In
durable mode `on_error` applies once the node's retries are used up, and the
earlier attempts are logged as before; a step timeout is not caught and still
fails the run. A node that carries on has nothing to undo, so it is not
compensated if a later node fails. `trigger`, `loop` and `loop_end` cannot use
it. Use `{{ $json.error.message }}` downstream, or an If node on `$json.error`
after `continue`.

### Lists, loops and merging

The data nodes (`filter`, `sort`, `limit`, `aggregate`, `split_out`, `remove_duplicates`, `compare_datasets`) take a list
from their `items` setting, or from the input when `items` is empty, and fail
with a clear message when what they get is not a list. At most 100,000 items
pass through one node. `filter` and `sort` evaluate their expression once per
item with `$item` and `$index` (plus the usual `$json`, `$('Node')`).

**Simple-mode loops** (`loop`). Connect the loop body to the `loop`
output and connect the last node of the body back to the Loop node. Each pass
gives the body one item (or `batch_size` items as a list). When the list is
used up the node continues through `done` with the list of the outputs the body
made, in order. Notes:

- Every node of the body has to be able to get back to the Loop node, and only
  one node may connect back to it (join parallel paths with Merge first). Saving
  is refused otherwise. A branch that is left unwired on a node that has another
  way back is not detected: that path ends the run without the `done` output.
- A run stops with a failure after 1000 node executions
  (`AUTOMATIONS_MAX_NODE_EXECUTIONS`), which also ends a loop that cannot end.
  Each loop that starts raises this default by its items times the size of its
  body, up to 100,000 executions. A limit passed explicitly is not raised.
- A run that contains a loop or a merge cannot be retried from the failed
  node, because they keep state. Run it again instead.
- Durable mode uses an explicit **Loop end** boundary on the same canvas; see
  [Durable loops on the canvas](#durable-loops-on-the-canvas). You can also put a
  repeated section in a second automation and use `run_automation` with **Run once for each item**
  (`for_each` and `items`, at most 1000 items, `concurrency` 1-5): it runs the
  other automation per item, stops at the first failure and gives the list of
  the results. A durable parent retry reuses the child runs already reserved
  for its items.

**Merge** (`merge`). The node waits for what every connected node delivered, in
the order of the connections, then runs once with:

- `append`: all the lists (or values) joined into one list.
- `merge_objects`: the objects merged, a later one winning.
- `by_position`: the first items together, then the second items, and so on.
- `by_field`: lists joined on `field`, as `inner` (only matches), `left` (all of
  the first list) or `outer` (everything).

A branch that was not taken (the other side of an `if`) does not hold the merge
up: when the rest of the run is over the node runs with what it has. In durable
mode the merge runs when every branch that can reach it has finished.

### Answering a webhook

A webhook trigger has an **Answer to the caller** setting (`respond` in the
trigger: `immediately`, the default, or `from_node`). With `from_node` the call
waits for the first `respond_to_webhook` node that succeeds and answers with its
`status`, `headers` and `body` (a text body is sent as text, anything else as
JSON). `Set-Cookie`, `Content-Length` and the other headers that change the
connection are dropped. The automation goes on after the node. If the run
fails first the caller gets 500 with `{ run_id, status, error }`; if it ends
without a respond node, `{ run_id, status }`; a durable run that has not
answered after 30 seconds gets 202 with `{ run_id, status }`. The test webhook
URL and the Test run button answer as before and do not wait.

### Human approval

The `approval` node (durable mode only) parks the run until someone decides in
the admin, at no cost while it waits. Open **Automations → Approvals** (or the
node of the run) to see the title and message and press **Approve** or
**Reject** with an optional comment. The run continues through the matching
output with the input plus `approval: { decision, approved, comment, decided_by,
decided_at }` (`decided_by` is the admin user's id). When nobody decides within
`timeout_hours` it continues through `timed_out` with `decision: "timed_out"`.
Use `title` and `message` with expressions (`=Refund {{ $json.order }}`) to say
what is being approved.

**Time limit.** `timeout` with `timeout_unit` sets how long a person has, counted from when the run
reaches the node: `timeout: 2, timeout_unit: "days"`, or `90` with `minutes`. Without them it is 7
days. Anything under 1 minute or over 90 days is refused (the maintenance job runs once a minute, so a
timeout can fire up to a minute late). Both can be expressions. The old `timeout_hours` still works
for automations saved before units existed; `timeout` wins when both are set. A run that is already
waiting keeps the limit it started with.

**Reminder.** `reminder_after` with `reminder_unit` raises a reminder part-way, if nobody has decided
by then. It has to be shorter than the timeout. When it is due, once:

- the approval shows "Reminder sent …" on the Approvals page and in the node's panel;
- the event `automation.approval.reminder` is raised with `{ run_id, automation_id, automation_name,
  node_id, title, message, expires_at }`, so another automation can react to it (message a channel, ping
  a manager);
- if `reminder_to` is set (an address, a comma list or a list), an email goes to each address through
  the notification module. With `reminder_template` the template is filled with the same data;
  without it a plain message is sent. If the email cannot be sent (no provider for the channel) the
  reminder still counts as sent and the Approvals page shows why.

A reminder is checked once a minute, like timeouts, so it can be up to a minute late. With several
server processes it is claimed before it is sent, but two processes that check in the same second could
both send it.

- `GET /admin/automation-approvals` lists what is waiting.
- `POST /admin/automations/:id/runs/:runId/approval` with `{ decision:
  "approved" | "rejected", comment }` decides. It answers 400 if the run is not
  waiting for an approval any more (already decided, or timed out).

### Credentials

Logins for other services are stored once and encrypted. Select, create, or edit an account from
a node, or manage accounts under **Automations > More > Credentials**. New selections store the
account ID. Existing name references still resolve. When importing into another instance, select
a local account if the original ID is unavailable.

You need an encryption key on the server: set `AUTOMATIONS_ENCRYPTION_KEY` (a long random string,
such as `openssl rand -hex 32`); without it `JWT_SECRET` is used. Values are encrypted with
AES-256-GCM. **If the key is lost or changed, the stored credentials cannot be read** and must be
entered again. Run `medusa db:migrate` once to create the table.

| Type | Fields | What it does |
|---|---|---|
| Bearer token | `token` | `Authorization: Bearer <token>` |
| Basic auth | `username`, `password` | `Authorization: Basic ...` |
| Header | `name`, `value` | one header |
| Query parameter | `name`, `value` | one URL parameter |
| S3 account | endpoint, region, access keys, addressing options | S3 upload and connection checks |
| SFTP server | host, port, user name, password or private key (and its passphrase), host key fingerprint | SFTP Source and SFTP Destination |
| Custom | your own fields | only through `$credentials` |

- **HTTP request** has a `credential` setting: pick the account and its login is added to the request.
- **Any node** can read the fields in an expression: `={{ $credentials.Stripe.token }}` or
  `={{ $credentials["My key"].value }}`. A node loads only the credentials its settings name.
- **Sent only to these hosts.** Each credential can list hosts (`api.stripe.com`, `*.example.com`).
  The `credential` setting of HTTP request refuses any other host. A credential without hosts can
  go anywhere, and the page says so.
- **Redaction.** Every secret a run loaded is replaced by `[credential]` in the node input, output,
  logs and errors that are recorded for the run, so an API that echoes the token back does not leak it.
- A credential referenced by name cannot be renamed. A credential in use cannot be deleted without
  `force`. If an account is unavailable, select a replacement in the node.

What this does not do: anyone who can edit automations can use any credential (there are no
per-credential permissions yet), and an expression such as `$credentials.X.token` in a URL or body
can send the secret anywhere, since only the `credential` setting is held to the allowed hosts. The
`log` node prints to the server log as it is. Pinned outputs are stored as typed. In durable mode the
workflow engine keeps each step's output, so do not output a secret from a node.

### Custom nodes

```ts
import { registerNode } from "medusa-plugin-automations/nodes"

registerNode<{ channel: string; text: string }>({
  type: "slack_message",
  label: "Slack message",
  // optional: gives the editor a form and checks settings when saving
  parameters: {
    type: "object",
    required: ["channel", "text"],
    properties: { channel: { type: "string" }, text: { type: "string" } },
  },
  execute: async ({ parameters, container }) => {
    // parameters arrive with expressions already resolved
    return { output: { sent: true } }
  },
  // durable mode only: undo the effect if a later node fails for good
  compensate: async ({ output, container }) => {},
})
```

Register custom nodes in every process that runs automations (for example from
`medusa-config.ts`), so a worker can run them too. A node with `suspend` (like
`wait`) parks a durable run until the returned `resume_at`; set `durableOnly`
to refuse it in `simple` mode. A node can also define `check(parameters)`, which
returns messages for problems a JSON Schema cannot express (the `wait` node uses
it to require `seconds` or `until`); saving is refused while it returns any.

### Trying a node and pinning data

In the node editor, **Run this node** runs one node alone with its current
(even unsaved) settings. Its input is, in order: the input you gave through the
API, the pinned output of the node before it, else what the node received in the
newest run that reached it, else an empty object. `$('Name')` reads come from
pinned samples first, then that run. The effects are real (an HTTP node sends
its request), nothing is written to the run history, and nodes that pause a run
(`wait`) cannot be tried this way.

**Pin** saves a sample output on the node (`node.pinned = { output }`, up to
100 KB, from a result, the last run or typed in). A pinned node is not executed
in a *manual* run (the Test run button and `POST .../run`): its sample is passed
on and the run log marks it `pinned`. Scheduled, event, webhook and
automation-started runs, and durable runs, ignore pins and run the node.
Editor suggestions use the sample. Nodes with several outputs (`if`, `switch`)
cannot be pinned.

## Workflow discovery

Every workflow registered in the application is listed by
`GET /admin/automation-workflows` with its steps, which steps can be undone
(`can_rollback`) and the modules it needs. Medusa's registry does not keep a
workflow's input and output types, so those are read from TypeScript:

- `@medusajs/core-flows` (and any package named in the `workflow_packages`
  plugin option) is read from its `.d.ts` files. Ids come from the loaded
  package, the summary and field descriptions from the doc comments.
- Workflows in the app's `src/workflows` are read from source. The id is the
  first argument of `createWorkflow`, literal or a constant.
- The result is cached in `.medusa/automations/workflows.json` and rebuilt in
  the background at start-up when core-flows or `src/workflows` changed
  (about 2 seconds, 330+ workflows). The plugin option `discover_workflows: false`
  turns this off.
- In production there is usually no `typescript` package. Run
  `npx medusa-automations discover` in the app during the build to create the
  file, then it is only read. A workflow without types is still listed and can
  be run; its `typed` field is false and its schema is empty.

### Workflow nodes

Each discovered workflow is also a node type, `workflow:<workflow id>`. Its
`parameters` are the workflow's input and its output is the workflow's result:

```json
{ "id": "c", "name": "Create customer", "type": "workflow:create-customers",
  "parameters": { "customersData": [{ "email": "={{ $json.email }}" }] } }
```

- When an automation is saved, the parameters are checked against the
  workflow's input type: missing required fields, wrong types and unknown field
  names (typos) are rejected with their path, for example
  `parameters.customersData[0].email: expected null or string`. Expressions
  (`"=..."`) are accepted anywhere because they only have a value at run time.
  A workflow without discovered types is only checked for existing.
- A workflow that is not registered is rejected as an unknown node type.
- Both workflow node types check resolved inputs before dispatch. Changing
  a schema can affect existing automations. Test saved graphs after updates.
- Durable cancellation depends on the workflow's compensation handlers.
- `GET /admin/automation-workflows` gives each entry's `node_type`.

`GET /admin/automation-workflows/:id` returns `input` and `output` as JSON
Schema, with named types under `definitions` (`$ref: "#/definitions/Name"`).
Field `description`s come from the TSDoc comments.

### Run Workflow editor

Use **Workflow** to search the live catalog by source or category, browse
presets and star frequent actions. Favorites and recent IDs stay in this
browser. The editor holds drafts while switching workflows in the open form.
Only the current configuration is saved with the automation.

**Inputs** supports fixed fields, expressions, previous outputs, record
selectors and array mappings. Record selectors use the signed-in admin's
existing access to resource lists. Filter the current page or page through
results. Country choices come from configured regions. Review all defaults
before running. The fulfillment preset maps the full quantities on the source
order. Adjust them for partial fulfillment.

**Output** shows schema samples, pinned output or the selected run. Select
a field expression to copy it. To return a smaller result, enter a dot path
and a new name. For example, this node creates customers from previous data
and returns the first customer's ID.

```json
{
  "id": "customer",
  "name": "Create customer",
  "type": "run_workflow",
  "parameters": {
    "workflow_id": "create-customers",
    "input": { "customersData": [{ "email": "={{ $json.email }}" }] },
    "output_fields": { "customer_id": "0.id" }
  }
}
```

**Test → Validate only** posts to
`/admin/automations/:id/nodes/:nodeId/validate`. It resolves expressions,
redacts credential values and checks the input when a schema exists. It
does not dispatch the workflow or test business rules inside its steps.
Use a sample record, custom JSON, pinned upstream data or a previous input.
**Execute workflow** runs immediately against the store after confirmation.
Single-node trials cannot satisfy a human approval or a durable key.

**Settings** includes the following controls.

- `each` takes an array of complete workflow inputs, checks all of them
  first and runs sequentially. The result is an array. Simple mode may
  leave earlier changes in place after a later error.
- `require_approval` requires a durable direct connection from the
  `approved` port of Human approval. A value in the input cannot grant approval.
- Durable runs claim each run and node before dispatch and cache encrypted
  results and compensation data in automation state. An optional non-empty
  `idempotency_key` also blocks later runs of this automation and node with
  the same key. Keys persist with the automation, even after cancellation.
  For an uncertain outcome, check the transaction and affected records before
  starting another run. A new run without a custom key is a new operation.
- The engine honors node timeout, retry count, interval and error routing.
  With `options.retry_backoff` set to `exponential`, the interval doubles
  from the second retry. Extra delay is capped at 30 seconds and bounded
  by the attempt timeout. Retry safety is controlled on the server.
- Durable cancellation only undoes steps that support compensation in
  nested workflows. Check the node logs for cancellation failures and
  workflows executed without nested compensation.

#### Registering workflow presets and policies

Register presets on every API and worker process before loading automations.
The following example requires approval and limits a refund workflow to
one automation. Replace the placeholder with the actual automation ID.

```ts
import { registerWorkflowPreset } from "medusa-plugin-automations/nodes"

registerWorkflowPreset("refund-payment-workflow", {
  label: "Refund payment",
  category: "Payments",
  allowedAutomations: ["auto_replace_me"],
  allowedTrialActors: [],
  requireApproval: true,
})
```

A preset can specify `input`, `output`, `definitions`, `inputProperties` and
`defaults`. A field can use `"x-resource": "order_id"` to request the order
picker. Keep defaults free of secrets because the catalog returns them.
Admin schema overrides take precedence. Only registered workflows appear.

`disabled` blocks execution. `allowedAutomations` limits owners and
`allowedTrialActors` limits live single-node workflow trials by admin ID.
Omitted lists impose no additional restrictions. Keep normal admin route
permissions in place. Only set `retrySafe: true` for operations that can
safely repeat after an error. A worker crash leaving a pending claim still
blocks redispatch.

### Editing the catalog

Discovery is the starting point; an admin can change it per workflow without
touching code. `POST /admin/automation-workflows/:id` takes any of:

| Field | Effect |
|---|---|
| `label`, `description`, `category` | How the workflow appears in the palette |
| `hidden` | Leaves it out of the list (`include_hidden=true` shows it). It can still be used by id, so this is not an access control |
| `input`, `output` | A JSON Schema that **replaces** the discovered one. Start from `discovered.input` in the GET response |
| `definitions` | Named types the schemas refer to with `$ref`, on top of the discovered ones |

Fields you leave out are kept; `null` clears one; `DELETE` removes the whole
override. The response is the same as GET: the effective values, plus
`discovered` (what was found) and `override` (what was changed).

An edited schema may use `type`, `properties`, `required`, `items`, `anyOf`,
`enum`, `const`, `$ref`, `additionalProperties`, `minItems` and `format`, plus
`description`, `title`, `default` and `x-*` keys for the editor. A mistake, such
as a misspelt keyword, a `$ref` to a type that does not exist or a `required`
field that is not in `properties`, is refused when it is saved.

The edited schema is what automations are checked against when they are saved,
so it can be stricter than discovery (limit a field to a list of values, require
a field) or looser (a workflow whose real type is wider than its declaration).
Automations that were already saved keep running when a schema is edited:
input is not checked again at run time.

Overrides are stored in the `automation_workflow_override` table and each
process keeps a copy. A change is seen at once by the process that made it and
within 30 seconds by the others.

## Expressions

A parameter value is an expression when it is a string starting with `=`.
`{{ }}` blocks are evaluated; a value that is exactly one block keeps its type,
anything else becomes a string.

| Name | Value |
|---|---|
| `$json` | the node's input |
| `$('Node name').json` | the latest output of an earlier node |
| `$trigger` | `{ type, name, data }` |
| `$vars` | the automation's `variables` |
| `$workflow` | `{ id, name }` of the automation |
| `$execution` | `{ id }` of the run |
| `$now`, `$today` | ISO timestamp and ISO date |
| `Math`, `JSON`, `Object`, `Array.isArray`, `Number`, `String`, `Boolean`, `parseInt`, `parseFloat`, `isNaN`, `$if`, `$ifEmpty` | helpers |

The language is a subset of JavaScript expressions: literals, property access,
optional chaining, arithmetic, comparison, logical operators, ternaries,
template literals, array and object literals, spread, and arrow functions with
an expression body. Methods are limited to the lists in
`src/expression/methods.ts`, which include the usual string and array methods
plus helpers such as `first`, `last`, `sum`, `pluck`, `isEmpty`, `toTitleCase`
and `extractDomain`.

There are no statements, assignment, `new`, `this`, regular expressions or
loops. Expressions are parsed and evaluated by an interpreter in this package;
the text is never compiled to JavaScript, so there is no sandbox to escape.
Only own properties of plain data are readable, `__proto__`, `constructor` and
`prototype` are always refused, and each evaluation has limits on steps, call
depth, string length and array length.

## Durable mode

Set `"execution_mode": "durable"` when creating or updating an automation.

What you get over `simple`: per-node retries and timeouts, rollback of finished
nodes when a later node fails, a `wait` node that pauses for up to 90 days, and
recovery when a process dies mid-run, because the workflow engine keeps each
step's state.

```json
{ "id": "charge", "name": "Charge", "type": "http_request",
  "parameters": { "url": "https://api.example.com/charge", "method": "POST" },
  "options": { "max_retries": 3, "retry_interval": 5, "timeout_seconds": 30 } }
```

- `max_retries` is the number of extra attempts after the first failure (0-10),
  `retry_interval` the seconds between attempts and `timeout_seconds` the time
  an attempt may take.
- A node can define `compensate` (see custom nodes). It is called, last node
  first, for completed nodes when the run fails.
- The `wait` node (`seconds` or `until`) parks the run with status `waiting`.
  The `automation-resume-waits` job resumes it once due, checking every 10 seconds.

How it differs from `simple`:

- The graph must be acyclic and node ids may only contain letters, digits `_`
  and `-`. Nodes the trigger cannot reach never run.
- Use an explicit Merge node when connecting several sources to one node.
  Saving ambiguous fan-in is rejected in both modes; simple-mode loop back edges
  remain supported. Existing saved graphs retain their original runtime behavior.
- `$('Name')` can read ancestors of the current node only.
- The run may still be `running` or `waiting` when the API returns; poll
  `GET /admin/automations/:id/runs`.
- A run keeps the version it started on. Every change to the graph or the mode
  saves a new immutable version (`automation_version`); new runs use it and
  runs in flight finish on their own version.

### Durable loops on the canvas

A durable **Loop over items** runs a bounded body sequentially. Draw:

```text
Trigger → Loop over items ── loop → Body nodes → Loop end
                         └─ done → Continue with ordered results
```

Set `items` to a list expression such as `={{ $json.orders }}`. The default batch
size is 1; a larger `batch_size` passes an array to each body execution. The
`done` output contains one result per item or batch, in input order. An empty
list completes with `[]` and creates no body runs.

Every body path must reach exactly one **Loop end**. Connect all outputs of a
conditional node, including approval rejection and timeout outputs. Use Merge
when several sources join. Connections cannot enter or escape the body midway.
Simple-mode loops retain their existing return-wire syntax; Loop end is durable
mode only. Nested durable loops and conditional repetition are reserved for a
later release.

The parent parks while each item runs as an isolated child execution, with its
own node retries, waits, approvals and log. The item list and graph version are
frozen when the loop starts, so edits affect new parent runs. Inside the body,
`$json` is the current item or batch, `$('Trigger').json` is that same input, and
`$loop.index`, `$loop.total`, `$loop.parent_run_id`, and `$loop.node_id` describe
the iteration. Indexes start at zero; total counts batches when batching is used.
An expression in the body that reads `$('Name')` for a node outside the body
(other than the trigger) is rejected when the automation is saved, because that
node does not exist inside an iteration. Pass the needed values in each item
instead, for example with a Set node before the loop.

Configure retries and timeouts on body nodes. If a body run exhausts its retries,
the parent fails and no further item starts. Completed iterations are retained;
the body's normal Medusa compensation behavior applies within a failing child.
Canceling the parent cancels the active child and stops scheduling new items.
A crashed process resumes from persisted controller and child-run records, using
stable identities to avoid repeating completed iterations. Worker recovery checks
run every 10 seconds; child completion also persists a notification for its
controller and advances it immediately, so the next item starts without waiting
for the next check. The parent does not poll or occupy a worker while parked.

The run log shows completed/total iterations and expandable links to every child
run, including its approval and retry history. Child logs link back to the parent.
Complete results are encrypted separately from redacted/truncated display logs.
Loops allow up to 1,000 items, with a 10 MB limit for item data and collected results.
The migration `Migration20261118090000` adds the controller table and private
execution fields; apply application migrations before running this version.

### Running more than one process

The workflow engine hands retries and resumed steps to whichever worker is
free, and a worker that does not know the workflow fails the job permanently.
So every server and worker process must have every live version compiled:

- At boot each process compiles the active version of every durable automation
  and the version of every run still in flight, before workflow workers start.
- When a durable version is saved, the saving process publishes it over Redis,
  every live process compiles it and acknowledges, and only then does the
  automation switch to it. If a process does not acknowledge within 5 seconds
  the update fails and the automation keeps its previous version. The reserved
  version stays immutable and is never reused, so version numbers may have gaps.
- Processes are discovered through heartbeat keys in Redis (`REDIS_URL`, or the
  module option `redis_url`). Without Redis there is only one process to ask.
- A scheduled job closes durable runs that made no progress for 60 minutes
  (`AUTOMATIONS_STUCK_MINUTES`). Old versions stay registered in memory until
  the process restarts.

### Recovery and child runs

Apply the plugin migrations before starting the updated application. Wait checkpoints
and accepted resume decisions are encrypted using `AUTOMATIONS_ENCRYPTION_KEY`,
falling back to `JWT_SECRET` or the application's configured JWT secret. Keep this
key stable across processes and restarts. Complete checkpoint values are kept
separately from the truncated, redacted run log.

Approval and timeout decisions are accepted atomically for one waiting step. Once
accepted, the decision is persisted even if the workflow engine is unavailable;
the resume job retries delivery after a short lease expires. The API reports
acceptance, rather than requiring the resumed workflow to finish. Older waits
without checkpoints can continue only when their logged input is complete;
otherwise cancel them and start a new run.

Durable Run automation nodes reuse a child run for each parent run, node, and
item index across retries. Run creation is persisted before dispatch; the resume
job also retries interrupted dispatches using the same workflow transaction id.
Child timeouts include execution of simple children and cancel the child when
expired. Fire-and-forget calls return only after child creation is persisted.
External side effects inside a node still need the downstream service's own
idempotency support if a process crashes during that node.

Deletion is blocked while an automation has running or waiting runs. Finish or
cancel those runs before deleting it. Pending engine commands also need to finish
delivery. Completed child runs remain available while their parent is in flight,
so retention cannot remove the identities needed by a parent retry.
Approval reminders use an indexed due time
and an atomic claim, so unrelated waits cannot hide reminders beyond a batch.
Reminders retain at-most-once attempt semantics: provider errors are recorded
rather than automatically resending a possibly delivered email.

## Not built yet

- Nested and conditional durable loops; parallel durable loop iterations
- Pruning of old durable versions
- In the flow editor: testing unsaved changes (a test run uses the saved
  version), cancelling a running test, and editing nested fields in the
  catalog without JSON
- Per-permission access control on the admin routes, including who may use which credential

## Development

```bash
npm test            # unit tests
npm run test:integration # needs Postgres and Redis, see below
npm run typecheck
npm run build
npm run dev         # rebuild on change and push to apps that ran plugin:add
npm run db:generate # needs DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME
```

### Running the plugin locally

You develop the plugin in this directory and run it inside a Medusa app. Medusa's
yalc workflow links the two, so a rebuild here shows up in the app without
publishing to npm.

**What you need:** Node 22 or newer, Postgres, and Redis (event triggers and durable
runs use the Redis modules). The app must use the same `@medusajs/*` version as this
plugin's peer dependencies (`2.22.6` at the time of writing); a mismatch gives
duplicate copies of the framework and odd failures.

**1. Set up the plugin** (once, in this directory)

```bash
npm install
npm install --save-dev yalc   # only if the next step says it cannot find yalc
npx medusa plugin:publish     # builds the plugin and puts it in the local yalc store
```

**2. Add it to a Medusa app** (once, in the app's directory)

```bash
npx medusa plugin:add medusa-plugin-automations
```

Then register it in the app's `medusa-config.ts`, as in [Install](#install): the
plugin entry plus the Redis event bus and workflow engine modules. A minimal `.env`
for the app:

```bash
DATABASE_URL=postgres://user:password@localhost:5432/my-app
REDIS_URL=redis://localhost:6379
STORE_CORS=http://localhost:8000
ADMIN_CORS=http://localhost:5173,http://localhost:9000
AUTH_CORS=http://localhost:5173,http://localhost:9000
JWT_SECRET=supersecret
COOKIE_SECRET=supersecret
```

Create the plugin's tables and an admin user, once:

```bash
npx medusa db:migrate
npx medusa user -e admin@example.com -p supersecret
```

**3. Run both** (two terminals)

```bash
# in this directory: rebuilds on every change and pushes it to the app
npm run dev

# in the app
npx medusa develop
```

Open the admin at <http://localhost:9000/app> and look for **Automations** in the
sidebar.

**While you work**

- Changes to the admin (`src/admin`) are picked up by the app's dev server. If a
  republished build looks stale, exclude the plugin's admin entry from Vite's
  dependency prebundle in the app's `medusa-config.ts`:

  ```ts
  admin: {
    vite: () => ({ optimizeDeps: { exclude: ["medusa-plugin-automations/admin"] } }),
  },
  ```

- Changes to server code (nodes, routes, the runner) need the app to load the new
  build. If a change does not appear, restart `medusa develop`.
- After changing a data model in `src/modules/automation/models`, generate a
  migration here and apply it in the app:

  ```bash
  DB_HOST=localhost DB_PORT=5432 DB_USERNAME=user DB_PASSWORD=password DB_NAME=my-app npm run db:generate
  # then, in the app
  npx medusa db:migrate
  ```

- Run `npm test` (unit tests) and `npm run typecheck` before committing. The
  integration tests need their own Postgres and Redis; see below.

**Trying a node of your own.** Register it from the app, for example at the top of
`medusa-config.ts` or in a loader, with `registerNode` from
`medusa-plugin-automations/nodes`; see [Custom nodes](#custom-nodes).

If the plugin gains a dependency after the app added it (for example
`@xyflow/react` for the admin), npm may keep the old lockfile entry and not
install it, and the whole admin then fails to compile with `Failed to resolve
import`. Install the package in the app (`npm install <package>`); a normal
registry install of the plugin brings it in by itself.

### Integration tests

`npm run test:integration` boots this directory as a Medusa app using
`medusa-config.ts`. It needs a Postgres server and a Redis server. Defaults are
set in `integration-tests/setup.js` and can be overridden with environment
variables: `DB_HOST` (must be `localhost`, because the Medusa test runner only
disables SSL for that host name), `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD` and
`REDIS_URL`. The runner creates and drops its own databases.
