import { FILE_FORMAT } from "./automation-file"
import { NOTE_PREFIX } from "./notes"
import type { Template } from "./templates"

/**
 * Ten real-world automations, built from the cluster nodes (Price Sync, Inventory Sync, Product Import, the exports, AI Agent)
 * and the everyday nodes (lookups, wait, approval, email, metadata, filters). Each one is created inactive, and a note on the
 * canvas says what to change: the credentials, addresses and thresholds are placeholders.
 */
const trigger = { id: "trigger", name: "Trigger", type: "trigger" }
const node = (id: string, name: string, type: string, parameters?: Record<string, unknown>) => ({ id, name, type, ...(parameters ? { parameters } : {}) })
const note = (n: number, x: number, y: number, text: string, color: "yellow" | "blue" = "yellow") =>
  ({ id: `${NOTE_PREFIX}show${n}`, x, y, w: 280, h: 120, text, color }) as const
const col = 210
/** A canvas position by column and row. Sub-nodes sit in the rows below the node they belong to. */
const at = (column: number, row = 0) => ({ x: column * col, y: row * 150 })
const layoutOf = (places: Record<string, [number, number]>) => Object.fromEntries(Object.entries(places).map(([id, [c, r]]) => [id, at(c, r)]))

const alert = (id: string, name: string, to: string, subject: string, text: string) =>
  node(id, name, "send_email", { to, subject, text })

export const SHOWCASE: Template[] = [
  {
    id: "nightly-supplier-prices",
    title: "Nightly supplier price feed, with guard rails",
    summary: "Reads the supplier's price file from SFTP every night and updates a price list, but refuses a feed that moves prices too far, and emails you why.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Nightly supplier price feed",
      description: "Price Sync with an SFTP source. A truncated file, a price that jumps by more than 30%, or one outside the allowed range is rejected as a whole, and nothing is written.",
      trigger_type: "cron", trigger_cron: "0 3 * * *", trigger_timezone: "UTC", execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          node("sync", "Price Sync", "price_sync", { operation: "apply", price_list_title: "Supplier prices", price_list_status: "draft", import_id: "={{ $execution.id }}" }),
          node("source", "Supplier SFTP file", "sftp_source", { credential: "Supplier SFTP", path: "prices/prices-*.csv", format: "csv" }),
          node("mapping", "Price columns", "price_mapping", { currency_code: "usd", amount_unit: "major" }),
          node("rows", "Row count check", "inventory_row_count", { minimum: 1, maximum: 100 }),
          node("delta", "Price jump limit", "price_delta_limit", { max_change_percent: 30, ignore_change_up_to: 0.5 }),
          node("bounds", "Price range", "price_bounds", { minimum: 0.01, maximum: 10000 }),
          node("done", "Prices updated", "log", { label: "Prices applied" }),
          alert("alert", "Tell the buyer", "buyer@example.com", "The supplier price feed was rejected", "={{ JSON.stringify($json.issues) }}"),
        ],
        connections: [
          { source: "trigger", target: "sync" },
          { source: "sync", target: "done", output: "applied" },
          { source: "sync", target: "alert", output: "rejected" },
        ],
        attachments: [
          { source: "source", target: "sync", port: "source" }, { source: "mapping", target: "sync", port: "mapping" },
          { source: "rows", target: "sync", port: "validators" }, { source: "delta", target: "sync", port: "validators" }, { source: "bounds", target: "sync", port: "validators" },
        ],
      },
      layout: layoutOf({ trigger: [0, 0], sync: [1, 0], done: [2, -1], alert: [2, 1], source: [0, 2], mapping: [1, 2], rows: [2, 2], delta: [3, 2], bounds: [4, 2] }),
      notes: [note(1, 0, 450, "Create an SFTP credential named “Supplier SFTP” (Automations → Credentials) and set the file path. The new price list is a draft: change “price_list_status” to active when you trust the feed.", "blue")],
    },
  },
  {
    id: "stock-feed-every-15-minutes",
    title: "Warehouse stock feed every 15 minutes",
    summary: "Reads the warehouse's stock file from SFTP and sets quantities in Medusa, but refuses an empty file or a 50% swing.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Warehouse stock feed",
      description: "Inventory Sync with an SFTP source. Each run has its own import ID, so a retried run never applies twice.",
      trigger_type: "cron", trigger_cron: "*/15 * * * *", trigger_timezone: "UTC", execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          node("sync", "Inventory Sync", "inventory_sync", { operation: "apply", import_id: "={{ $execution.id }}" }),
          node("source", "Warehouse SFTP file", "sftp_source", { credential: "Warehouse SFTP", path: "stock/stock-*.csv", format: "csv" }),
          node("mapping", "Warehouse columns", "inventory_warehouse_mapping", { stock_location_id: "sloc_replace_me" }),
          node("rows", "Row count check", "inventory_row_count", { minimum: 1, maximum: 100 }),
          node("delta", "Stock swing limit", "inventory_delta_limit", { max_change_percent: 50, ignore_change_up_to: 5 }),
          node("done", "Stock updated", "log", { label: "Stock applied" }),
          alert("alert", "Tell operations", "ops@example.com", "The warehouse stock feed was rejected", "={{ JSON.stringify($json.issues) }}"),
        ],
        connections: [
          { source: "trigger", target: "sync" },
          { source: "sync", target: "done", output: "applied" },
          { source: "sync", target: "alert", output: "rejected" },
        ],
        attachments: [
          { source: "source", target: "sync", port: "source" }, { source: "mapping", target: "sync", port: "mapping" },
          { source: "rows", target: "sync", port: "validators" }, { source: "delta", target: "sync", port: "validators" },
        ],
      },
      layout: layoutOf({ trigger: [0, 0], sync: [1, 0], done: [2, -1], alert: [2, 1], source: [0, 2], mapping: [1, 2], rows: [2, 2], delta: [3, 2] }),
      notes: [note(1, 0, 450, "Set your SFTP credential and file path, and the id of the stock location the file is for (a value starting with sloc_).", "blue")],
    },
  },
  {
    id: "supplier-products-with-approval",
    title: "New supplier products, reviewed before they are created",
    summary: "Previews a supplier's product file every Monday, waits for a person to approve the changes, then applies them. If the file changed since the review, nothing is written.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Supplier products with approval",
      description: "Product Import in two steps: a preview, a Human approval, then the apply, which carries the preview's token so it refuses a file that has changed since.",
      trigger_type: "cron", trigger_cron: "0 8 * * 1", trigger_timezone: "UTC", execution_mode: "durable",
      graph: {
        nodes: [
          trigger,
          node("preview", "Preview products", "product_import", { operation: "preview", status: "draft", if_exists: "update" }),
          node("p_source", "Preview: SFTP file", "sftp_source", { credential: "Supplier SFTP", path: "products/products-*.csv", format: "csv" }),
          node("p_mapping", "Preview: product columns", "product_mapping", { description_field: "description", variant_title_field: "variant_title", options: { Size: "size" } }),
          node("p_rows", "Preview: row count", "inventory_row_count", { minimum: 1, maximum: 100 }),
          node("approval", "Review the changes", "approval", {
            title: "Review supplier product changes",
            message: "={{ $json.changes.length + ' product change(s) are waiting. Open the run to see each one.' }}",
            timeout: 3, timeout_unit: "days", reminder_after: 1, reminder_unit: "days", reminder_to: "catalog@example.com",
          }),
          node("apply", "Apply products", "product_import", {
            operation: "apply", status: "draft", if_exists: "update", import_id: "={{ $execution.id }}", preview_token: "={{ $('Preview products').json.preview_token }}",
          }),
          node("a_source", "Apply: SFTP file", "sftp_source", { credential: "Supplier SFTP", path: "products/products-*.csv", format: "csv" }),
          node("a_mapping", "Apply: product columns", "product_mapping", { description_field: "description", variant_title_field: "variant_title", options: { Size: "size" } }),
          node("a_rows", "Apply: row count", "inventory_row_count", { minimum: 1, maximum: 100 }),
          node("done", "Products created", "log", { label: "Products applied" }),
          node("declined", "Not approved", "log", { label: "The product changes were rejected" }),
          node("timed_out", "Nobody decided", "log", { label: "Nobody reviewed the product changes in time" }),
          alert("alert", "Tell the catalog team", "catalog@example.com", "A supplier product file was rejected", "={{ JSON.stringify($json.issues) }}"),
          alert("alert_apply", "Tell the catalog team: changed", "catalog@example.com", "Approved product changes were not applied", "={{ 'The file may have changed since the review. ' + JSON.stringify($json.issues) }}"),
        ],
        connections: [
          { source: "trigger", target: "preview" },
          { source: "preview", target: "approval", output: "preview" },
          { source: "preview", target: "alert", output: "rejected" },
          { source: "approval", target: "apply", output: "approved" },
          { source: "approval", target: "declined", output: "rejected" },
          { source: "approval", target: "timed_out", output: "timed_out" },
          { source: "apply", target: "done", output: "applied" },
          { source: "apply", target: "alert_apply", output: "rejected" },
        ],
        attachments: [
          { source: "p_source", target: "preview", port: "source" }, { source: "p_mapping", target: "preview", port: "mapping" }, { source: "p_rows", target: "preview", port: "validators" },
          { source: "a_source", target: "apply", port: "source" }, { source: "a_mapping", target: "apply", port: "mapping" }, { source: "a_rows", target: "apply", port: "validators" },
        ],
      },
      layout: layoutOf({
        trigger: [0, 0], preview: [1, 0], approval: [2, 0], apply: [3, 0], done: [4, -1], declined: [3, 1], timed_out: [3, 2], alert: [1, 1], alert_apply: [4, 1],
        p_source: [0, 3], p_mapping: [1, 3], p_rows: [2, 3], a_source: [3, 3], a_mapping: [4, 3], a_rows: [5, 3],
      }),
      notes: [note(1, 0, 450, "The preview and the apply read the same SFTP file. Products are created as drafts. Change “if_exists” to reject to only ever create new products. Set the credential, path and mapping columns.", "blue")],
    },
  },
  {
    id: "daily-finance-export",
    title: "Yesterday's orders to finance, every morning",
    summary: "Exports the previous day's orders with discounts, tax, shipping and payments as a CSV, and drops it on the finance team's SFTP and in an S3 archive.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Daily finance export",
      description: "Order Export for yesterday (the start is included and the end is not, so no order is skipped or repeated), one CSV sent to two destinations.",
      trigger_type: "cron", trigger_cron: "0 1 * * *", trigger_timezone: "UTC", execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          node("yesterday", "Work out yesterday", "date_time", { operation: "subtract", amount: 1, unit: "days", as: "yesterday" }),
          node("export", "Order Export", "order_export", {
            since: "={{ $json.yesterday.slice(0, 10) }}", until: "={{ $today }}", status: "any", filename: "={{ 'orders-' + $json.yesterday.slice(0, 10) }}",
          }),
          node("csv", "CSV", "catalog_csv_format", {}),
          node("sftp", "Finance SFTP", "catalog_sftp_destination", { credential: "Finance SFTP", directory: "incoming/orders" }),
          node("s3", "Archive in S3", "catalog_s3_destination", { credential: "Archive S3", bucket: "my-store-archive", key: "finance/orders/" }),
          node("done", "Exported", "log", { label: "Orders exported" }),
          alert("alert", "Tell finance", "finance@example.com", "The daily order export did not run", "={{ JSON.stringify($json.issues) }}"),
        ],
        connections: [
          { source: "trigger", target: "yesterday" },
          { source: "yesterday", target: "export" },
          { source: "export", target: "done", output: "exported" },
          { source: "export", target: "alert", output: "rejected" },
        ],
        attachments: [
          { source: "csv", target: "export", port: "format" }, { source: "sftp", target: "export", port: "destinations" }, { source: "s3", target: "export", port: "destinations" },
        ],
      },
      layout: layoutOf({ trigger: [0, 0], yesterday: [1, 0], export: [2, 0], done: [3, -1], alert: [3, 1], csv: [1, 2], sftp: [2, 2], s3: [3, 2] }),
      notes: [note(1, 0, 450, "Create the SFTP and S3 credentials and set the folder and bucket. The file has no customer emails unless you turn on “include_email” in Order Export. More than 10,000 lines is rejected, never cut short.", "blue")],
    },
  },
  {
    id: "marketplace-product-feed",
    title: "Product feed for a marketplace, every 6 hours",
    summary: "Exports the published catalog with prices as JSON, sends it to a marketplace's API and keeps a private copy.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Marketplace product feed",
      description: "Catalog Export with a JSON format and two destinations: an HTTP PUT and the File Module.",
      trigger_type: "cron", trigger_cron: "0 */6 * * *", trigger_timezone: "UTC", execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          node("export", "Catalog Export", "catalog_export", { status: "published", price_currencies: "usd,eur", filename: "marketplace-feed" }),
          node("json", "JSON", "catalog_json_format", {}),
          node("http", "Marketplace API", "catalog_http_destination", { url: "https://marketplace.example.com/feeds/store.json", method: "PUT", credential: "Marketplace API" }),
          node("file", "Keep a private copy", "catalog_file_destination", { access: "private" }),
          node("done", "Feed sent", "log", { label: "Catalog exported" }),
          alert("alert", "Tell the channel manager", "channels@example.com", "The marketplace feed was not sent", "={{ JSON.stringify($json.issues) }}"),
        ],
        connections: [
          { source: "trigger", target: "export" },
          { source: "export", target: "done", output: "exported" },
          { source: "export", target: "alert", output: "rejected" },
        ],
        attachments: [{ source: "json", target: "export", port: "format" }, { source: "http", target: "export", port: "destinations" }, { source: "file", target: "export", port: "destinations" }],
      },
      layout: layoutOf({ trigger: [0, 0], export: [1, 0], done: [2, -1], alert: [2, 1], json: [0, 2], http: [1, 2], file: [2, 2] }),
      notes: [note(1, 0, 450, "Set the marketplace URL and an HTTP credential (Bearer, Header…) that is allowed to be sent to that host. The feed has one row per variant, with price_usd and price_eur columns.", "blue")],
    },
  },
  {
    id: "vip-tier-on-spend",
    title: "Welcome a customer to VIP when they pass a spend threshold",
    summary: "After each order, adds up what the customer has spent. The order that takes them past the threshold tags them as VIP and sends a thank-you, once.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "VIP tier on lifetime spend",
      description: "Find Orders and Find Customers on order.placed. Only the order that crosses the threshold triggers it, so the customer is not told again.",
      trigger_type: "event", trigger_event: "order.placed", execution_mode: "simple",
      variables: { vip_spend: 1000 },
      graph: {
        nodes: [
          trigger,
          node("order", "Find order", "order_lookup", { order_id: "={{ $json.id }}" }),
          node("signed_in", "Has an account?", "if", { condition: "={{ $json.order.customer_id }}" }),
          node("customer", "Find customer", "customer_lookup", { customer_id: "={{ $json.order.customer_id }}", include_order_summary: true }),
          node("spent", "Spend in this currency", "set", {
            keep_input: true,
            values: { spent: "={{ ($json.customer.order_summary.by_currency.filter(c => c.currency_code === $('Find order').json.order.currency_code)[0] || { total_spent: 0 }).total_spent }}" },
          }),
          node("crossed", "Just passed the threshold?", "if", { condition: "={{ $json.spent >= $vars.vip_spend && $json.spent - $('Find order').json.order.totals.total < $vars.vip_spend }}" }),
          node("tag", "Tag as VIP", "metadata", { operation: "set", entity: "customer", id: "={{ $('Find customer').json.customer.id }}", values: { tier: "vip" } }),
          node("thanks", "Thank them", "send_email", {
            to: "={{ $('Find customer').json.customer.email }}", subject: "You are now one of our VIPs",
            text: "Thank you for being such a good customer. As a VIP you get early access to new products and our best offers.",
          }),
        ],
        connections: [
          { source: "trigger", target: "order" },
          { source: "order", target: "signed_in", output: "found" },
          { source: "signed_in", target: "customer", output: "true" },
          { source: "customer", target: "spent", output: "found" },
          { source: "spent", target: "crossed" },
          { source: "crossed", target: "tag", output: "true" },
          { source: "tag", target: "thanks" },
        ],
      },
      layout: layoutOf({ trigger: [0, 0], order: [1, 0], signed_in: [2, 0], customer: [3, 0], spent: [4, 0], crossed: [5, 0], tag: [6, 0], thanks: [7, 0] }),
      notes: [note(1, 0, 150, "Change the threshold in the automation's variables (vip_spend, in the order's currency) and the wording of the email. Guest orders are skipped. Spending counts orders that are not canceled.", "blue")],
    },
  },
  {
    id: "post-purchase-follow-up",
    title: "Ask for feedback a week after an order",
    summary: "Waits seven days, checks the order was not canceled, and emails the customer.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Post-purchase follow-up",
      description: "A durable wait, so it survives restarts and deploys, then Find Orders to see what became of the order.",
      trigger_type: "event", trigger_event: "order.placed", execution_mode: "durable",
      graph: {
        nodes: [
          trigger,
          node("wait", "Wait a week", "wait", { seconds: 604800 }),
          node("order", "Find order", "order_lookup", { order_id: "={{ $json.id }}" }),
          node("still_valid", "Still a good order?", "if", { condition: "={{ $json.order.status !== 'canceled' && Boolean($json.order.email) }}" }),
          node("email", "Ask for feedback", "send_email", {
            to: "={{ $json.order.email }}", subject: "={{ 'How is your order #' + $json.order.display_id + '?' }}",
            text: "We hope you are enjoying your order. If anything is not right, just reply to this email and we will make it right.",
          }),
        ],
        connections: [
          { source: "trigger", target: "wait" },
          { source: "wait", target: "order" },
          { source: "order", target: "still_valid", output: "found" },
          { source: "still_valid", target: "email", output: "true" },
        ],
      },
      layout: layoutOf({ trigger: [0, 0], wait: [1, 0], order: [2, 0], still_valid: [3, 0], email: [4, 0] }),
      notes: [note(1, 0, 150, "Change the wait and the email. It needs a notification provider for email in your Medusa setup.", "blue")],
    },
  },
  {
    id: "high-value-order-review",
    title: "AI second opinion on high-value orders, with a person in charge",
    summary: "For orders over a threshold, an AI agent reads the order and the customer's history and may propose cancelling it. Nothing happens until a person approves.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "High-value order review",
      description: "AI Agent with a read-only query tool and a Propose Workflow tool for cancel-order. A Human approval sits between the proposal and Apply Agent Actions, which may only run cancel-order.",
      trigger_type: "event", trigger_event: "order.placed", execution_mode: "durable",
      variables: { review_threshold: 1000 },
      graph: {
        nodes: [
          trigger,
          node("order", "Find order", "order_lookup", { order_id: "={{ $json.id }}" }),
          node("big", "Over the threshold?", "if", { condition: "={{ $json.order.totals.total >= $vars.review_threshold }}" }),
          node("agent", "Review the order", "ai_agent", {
            prompt: "={{ 'Review this new order for fraud risk. Compare it with earlier orders of the same customer, and say in two sentences whether it looks normal. Propose cancelling it only if the evidence is clear. Order: ' + JSON.stringify($json.order) }}",
            system: "You are a careful fraud analyst for an online store. Amounts are in the order's currency.", max_steps: 6, token_budget: 30000,
          }),
          node("model", "Claude", "anthropic_model", { credential: "Claude" }),
          node("history", "Earlier orders", "agent_query_tool", {
            description: "Reads orders. Filter by customer_id to see one customer's history.", entities: ["order"],
            fields: ["id", "display_id", "status", "created_at", "currency_code", "customer_id", "total", "items.title", "items.quantity"], max_rows: 20,
          }),
          node("cancel", "Cancel order", "agent_workflow_tool", {
            description: "Cancels an order. Only for an order that looks fraudulent.", workflow_id: "cancel-order",
            input_schema: { type: "object", required: ["order_id"], properties: { order_id: { type: "string", description: "The id of the order to cancel." } } },
          }),
          node("proposed", "Did it propose something?", "if", { condition: "={{ $json.proposed_actions.length > 0 }}" }),
          node("approval", "A person decides", "approval", {
            title: "Cancel a high-value order?", message: "={{ $json.text + ' Proposed: ' + $json.proposal_summary }}",
            timeout: 1, timeout_unit: "days", reminder_after: 1, reminder_unit: "hours", reminder_to: "risk@example.com",
          }),
          node("apply", "Cancel it", "agent_apply_actions", { allowed_workflows: ["cancel-order"] }),
          node("done", "Cancelled", "log", { label: "The order was cancelled" }),
          node("kept", "Kept", "log", { label: "The order was kept" }),
          alert("fine", "Tell risk: looks fine", "risk@example.com", "A high-value order was reviewed: no action", "={{ $json.text }}"),
          alert("stopped", "Tell risk: review stopped", "risk@example.com", "The AI review of a high-value order did not finish", "={{ 'The review stopped: ' + $json.reason }}"),
        ],
        connections: [
          { source: "trigger", target: "order" },
          { source: "order", target: "big", output: "found" },
          { source: "big", target: "agent", output: "true" },
          { source: "agent", target: "proposed", output: "completed" },
          { source: "agent", target: "stopped", output: "stopped" },
          { source: "proposed", target: "approval", output: "true" },
          { source: "proposed", target: "fine", output: "false" },
          { source: "approval", target: "apply", output: "approved" },
          { source: "approval", target: "kept", output: "rejected" },
          { source: "apply", target: "done", output: "applied" },
        ],
        attachments: [{ source: "model", target: "agent", port: "model" }, { source: "history", target: "agent", port: "tools" }, { source: "cancel", target: "agent", port: "tools" }],
      },
      layout: layoutOf({
        trigger: [0, 0], order: [1, 0], big: [2, 0], agent: [3, 0], proposed: [4, 0], approval: [5, 0], apply: [6, 0], done: [7, 0],
        kept: [6, 1], fine: [5, 1], stopped: [4, 1], model: [2, 2], history: [3, 2], cancel: [4, 2],
      }),
      notes: [note(1, 0, 450, "Needs a Header credential named “Claude” with your Anthropic key (x-api-key, allowed host api.anthropic.com). The agent can only read the fields listed in “Earlier orders”, which are sent to the model provider. Set the threshold in the variables and the risk team's address.", "blue")],
    },
  },
  {
    id: "daily-owner-digest",
    title: "A morning digest of yesterday's store, written by AI",
    summary: "Every morning an AI agent reads yesterday's orders and emails the owner a short summary: orders, revenue per currency, best sellers and anything unusual.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Daily owner digest",
      description: "AI Agent with a read-only query tool on orders. Amounts are Medusa's own, with discounts and tax.",
      trigger_type: "cron", trigger_cron: "0 7 * * *", trigger_timezone: "UTC", execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          node("agent", "Write the digest", "ai_agent", {
            prompt: "={{ 'Today is ' + $today + '. Write a short morning digest of the orders created yesterday: how many, revenue per currency, the three best-selling items, and anything unusual. Read them with the orders tool, filtering on created_at, and page through with skip if there are more than a page. Keep it under 150 words.' }}",
            system: "You write for the owner of a small online store. Plain words, no headings, amounts with their currency.", max_steps: 8, token_budget: 40000,
          }),
          node("model", "Claude", "anthropic_model", { credential: "Claude", max_tokens: 1024 }),
          node("orders", "Orders", "agent_query_tool", {
            description: "Reads orders. Filter by created_at, such as { created_at: { $gte: '2026-11-22', $lt: '2026-11-23' } }.", entities: ["order"],
            fields: ["id", "display_id", "status", "created_at", "currency_code", "total", "items.title", "items.quantity", "items.total"], max_rows: 100,
          }),
          node("send", "Email the owner", "send_email", { to: "owner@example.com", subject: "Your daily store digest", text: "={{ $json.text }}" }),
          alert("incomplete", "Email: not finished", "owner@example.com", "Your daily store digest could not be finished", "={{ 'It stopped because: ' + $json.reason + '. ' + $json.text }}"),
        ],
        connections: [
          { source: "trigger", target: "agent" },
          { source: "agent", target: "send", output: "completed" },
          { source: "agent", target: "incomplete", output: "stopped" },
        ],
        attachments: [{ source: "model", target: "agent", port: "model" }, { source: "orders", target: "agent", port: "tools" }],
      },
      layout: layoutOf({ trigger: [0, 0], agent: [1, 0], send: [2, -1], incomplete: [2, 1], model: [0, 2], orders: [1, 2] }),
      notes: [note(1, 0, 450, "Needs a Header credential named “Claude” with your Anthropic key. The orders it reads (without email or address) are sent to the model provider. It stops after 8 model calls or 40,000 tokens, and tells you.", "blue")],
    },
  },
  {
    id: "low-stock-alert",
    title: "Low-stock alert for purchasing, every morning",
    summary: "Finds every stock level that has dropped below a threshold once reservations are counted, and emails purchasing one list.",
    file: {
      format: FILE_FORMAT, version: 1,
      name: "Low-stock alert",
      description: "Query, Filter, If and Send email. No code, and nothing is sent on days when nothing is low.",
      trigger_type: "cron", trigger_cron: "0 8 * * *", trigger_timezone: "UTC", execution_mode: "simple",
      variables: { threshold: 5 },
      graph: {
        nodes: [
          trigger,
          node("levels", "Read stock levels", "query", { entity: "inventory_level", fields: ["id", "location_id", "stocked_quantity", "reserved_quantity", "inventory_item.sku"], limit: 1000 }),
          node("low", "Keep the low ones", "filter", { items: "={{ $json.data }}", condition: "={{ $item.stocked_quantity - $item.reserved_quantity < $vars.threshold }}" }),
          node("any", "Anything low?", "if", { condition: "={{ $json.length > 0 }}" }),
          node("email", "Email purchasing", "send_email", {
            to: "purchasing@example.com", subject: "={{ $json.length + ' stock level(s) are running low' }}",
            text: "={{ $json.map(l => l.inventory_item.sku + ' at ' + l.location_id + ': ' + (l.stocked_quantity - l.reserved_quantity) + ' available').join(', ') }}",
          }),
        ],
        connections: [
          { source: "trigger", target: "levels" },
          { source: "levels", target: "low" },
          { source: "low", target: "any" },
          { source: "any", target: "email", output: "true" },
        ],
      },
      layout: layoutOf({ trigger: [0, 0], levels: [1, 0], low: [2, 0], any: [3, 0], email: [4, 0] }),
      notes: [note(1, 0, 150, "Change the threshold in the automation's variables. “Available” is the stocked quantity minus what is reserved. It reads up to 1,000 stock levels.", "blue")],
    },
  },
]
