import { FILE_FORMAT, type AutomationFile } from "./automation-file"
import { NOTE_PREFIX } from "./notes"
import { SHOWCASE } from "./showcase-templates"

export type Template = {
  id: string
  title: string
  summary: string
  file: AutomationFile
}

const trigger = { id: "trigger", name: "Trigger", type: "trigger" }
const note = (n: number, x: number, y: number, text: string, color: "yellow" | "blue" = "yellow") =>
  ({ id: `${NOTE_PREFIX}tpl${n}`, x, y, w: 260, h: 110, text, color }) as const

const step = 192
const at = (column: number, row = 0) => ({ x: column * step, y: row * 130 })

/**
 * Starting points. They use only built-in nodes, are created inactive, and
 * every value that needs changing is said so in a note on the canvas.
 */
const STARTER_TEMPLATES: Template[] = [
  {
    id: "tag-new-customers",
    title: "Tag new customers",
    summary: "When a customer is created, add a metadata key to them.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Tag new customers",
      description: "Marks every new customer with where they came from.",
      trigger_type: "event",
      trigger_event: "customer.created",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          {
            id: "tag",
            name: "Tag customer",
            type: "metadata",
            parameters: { operation: "set", entity: "customer", id: "={{ $json.id }}", values: { source: "signup" } },
          },
        ],
        connections: [{ source: "trigger", target: "tag" }],
      },
      layout: { trigger: at(0), tag: at(1) },
      notes: [note(1, 0, 150, "Change the key and value to whatever you want stored on the customer.")],
    },
  },
  {
    id: "notify-on-order",
    title: "Send a message when an order is placed",
    summary: "Posts a short message about every new order to a URL, such as a chat webhook.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Order placed: send a message",
      trigger_type: "event",
      trigger_event: "order.placed",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          { id: "message", name: "Build message", type: "set", parameters: { values: { text: "=New order {{ $json.id }}" } } },
          {
            id: "send",
            name: "Send message",
            type: "http_request",
            parameters: { url: "https://hooks.example.com/replace-me", method: "POST", body: "={{ $json }}" },
          },
        ],
        connections: [
          { source: "trigger", target: "message" },
          { source: "message", target: "send" },
        ],
      },
      layout: { trigger: at(0), message: at(1), send: at(2) },
      notes: [note(1, step * 1.2, 150, "Replace the URL in “Send message” with your chat or webhook address. The automation is created inactive.", "blue")],
    },
  },
  {
    id: "uptime-check",
    title: "Check a URL every hour",
    summary: "Calls a URL on a schedule and fails the run when it does not answer, so the failure handler can alert you.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Hourly uptime check",
      trigger_type: "cron",
      trigger_cron: "0 * * * *",
      trigger_timezone: "UTC",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          {
            id: "check",
            name: "Call the URL",
            type: "http_request",
            parameters: { url: "https://example.com/health", method: "GET", timeout_ms: 10000 },
          },
          { id: "ok", name: "Log result", type: "log", parameters: { label: "Responded" } },
        ],
        connections: [
          { source: "trigger", target: "check" },
          { source: "check", target: "ok" },
        ],
      },
      layout: { trigger: at(0), check: at(1), ok: at(2) },
      notes: [
        note(1, step, 150, "Put your own address in “Call the URL”. A non-2xx answer fails the run; set a failure handler on this automation to be told."),
      ],
    },
  },
  {
    id: "route-by-condition",
    title: "Do one thing or another",
    summary: "An If node that sends data down a true or a false path, with a fail on the false one.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Route by condition",
      trigger_type: "manual",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          { id: "check", name: "Is it big?", type: "if", parameters: { condition: "={{ $json.amount > 100 }}" } },
          { id: "big", name: "Big", type: "log", parameters: { label: "Big amount" } },
          { id: "small", name: "Too small", type: "stop", parameters: { fail: true, message: "The amount is too small" } },
        ],
        connections: [
          { source: "trigger", target: "check" },
          { source: "check", target: "big", output: "true" },
          { source: "check", target: "small", output: "false" },
        ],
      },
      layout: { trigger: at(0), check: at(1), big: at(2, -0.6), small: at(2, 0.6) },
      notes: [note(1, 0, 190, "Run it with {\"amount\": 250} from Test run, then with {\"amount\": 5}. Change the condition to what you need.")],
    },
  },
  {
    id: "normalize-records-with-code",
    title: "Normalize records with JavaScript",
    summary: "Use the Code node to clean up a list of records, one item at a time.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Normalize records with JavaScript",
      description: "Trims and lowercases email addresses in a list of records.",
      trigger_type: "manual",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          {
            id: "normalize",
            name: "Normalize each record",
            type: "code",
            parameters: {
              mode: "run_each",
              code: `return {
  ...input,
  email: typeof input.email === "string"
    ? input.email.trim().toLowerCase()
    : input.email,
}`,
            },
          },
          { id: "log", name: "Review normalized records", type: "log", parameters: { label: "Normalized records" } },
        ],
        connections: [
          { source: "trigger", target: "normalize" },
          { source: "normalize", target: "log" },
        ],
      },
      layout: { trigger: at(0), normalize: at(1), log: at(2) },
      notes: [note(1, step, 150, 'Test with an array such as [{"name":"Ada","email":" ADA@EXAMPLE.COM "},{"name":"Lin","email":"lin@example.com"}]. The Code node returns records with trimmed, lowercase email addresses.')],
    },
  },
  {
    id: "query-postgres-with-bindings",
    title: "Run a PostgreSQL query",
    summary: "Run a parameterized SELECT against the app's existing PostgreSQL connection.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Run a PostgreSQL query",
      description: "Demonstrates a parameterized PostgreSQL SELECT using values from the trigger.",
      trigger_type: "manual",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          {
            id: "select",
            name: "Run SELECT",
            type: "postgres_query",
            parameters: {
              query: "select lower(trim(?::text)) as email, ?::text as name",
              bindings: ["={{ $json.email }}", "={{ $json.name }}"],
            },
          },
          { id: "log", name: "Review query result", type: "log", parameters: { label: "PostgreSQL result" } },
        ],
        connections: [
          { source: "trigger", target: "select" },
          { source: "select", target: "log" },
        ],
      },
      layout: { trigger: at(0), select: at(1), log: at(2) },
      notes: [note(1, step, 150, 'Test with {"email":" OPS@EXAMPLE.COM ","name":"Ops"}. The SELECT uses bound values and returns ops@example.com. Change the query and bindings for your use case.')],
    },
  },
  {
    id: "backup-postgres-to-file-provider",
    title: "Back up PostgreSQL to file storage",
    summary: "Creates a PostgreSQL dump and uploads it through the configured Medusa File Module provider.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Back up PostgreSQL to file storage",
      description: "Creates a custom-format PostgreSQL backup and uploads it to the configured file provider.",
      trigger_type: "manual",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          { id: "backup", name: "Back up database", type: "postgres_backup" },
          { id: "upload", name: "Upload backup", type: "file_upload" },
        ],
        connections: [
          { source: "trigger", target: "backup" },
          { source: "backup", target: "upload" },
        ],
      },
      layout: { trigger: at(0), backup: at(1), upload: at(2) },
      notes: [note(1, step, 150, "Before activating: install pg_dump on the Medusa host and configure a File Module provider. This uploads the full database, so protect access to the destination file. Runs in simple mode on one host.", "blue")],
    },
  },
  {
    id: "backup-postgres-to-s3",
    title: "Back up PostgreSQL to S3-compatible storage",
    summary: "Creates a PostgreSQL dump and streams it to S3, R2, MinIO, or another compatible service.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Back up PostgreSQL to S3-compatible storage",
      description: "Creates a custom-format PostgreSQL backup and uploads it to an S3-compatible bucket.",
      trigger_type: "manual",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          { id: "backup", name: "Back up database", type: "postgres_backup" },
          {
            id: "upload",
            name: "Upload to S3",
            type: "s3_upload",
            parameters: {
              credential: "S3 backup storage",
              bucket: "medusa-backups",
            },
          },
        ],
        connections: [
          { source: "trigger", target: "backup" },
          { source: "backup", target: "upload" },
        ],
      },
      layout: { trigger: at(0), backup: at(1), upload: at(2) },
      notes: [note(1, step, 150, "Before activating: create an S3 account credential named “S3 backup storage” and enter its endpoint, region, access key, and secret key. Replace the bucket. Use region auto for Cloudflare R2. Runs in simple mode on one host.", "blue")],
    },
  },
  {
    id: "follow-up-later",
    title: "Follow up a day later",
    summary: "Waits a day after an order, then runs a step. Durable, so the wait survives restarts.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Order follow-up",
      trigger_type: "event",
      trigger_event: "order.placed",
      execution_mode: "durable",
      graph: {
        nodes: [
          trigger,
          { id: "wait", name: "Wait a day", type: "wait", parameters: { seconds: 86400 } },
          { id: "follow_up", name: "Follow up", type: "log", parameters: { label: "Time to follow up on order" } },
        ],
        connections: [
          { source: "trigger", target: "wait" },
          { source: "wait", target: "follow_up" },
        ],
      },
      layout: { trigger: at(0), wait: at(1), follow_up: at(2) },
      notes: [note(1, step, 150, "Replace “Follow up” with what should happen after the wait: an HTTP call, an event, a workflow.", "blue")],
    },
  },
  {
    id: "upload-stock-csv",
    title: "Upload a stock CSV",
    summary: "Choose a CSV file in the editor's Test run, and its quantities are set in Medusa. A file with a missing column or a big swing is refused.",
    file: {
      format: FILE_FORMAT,
      version: 1,
      name: "Upload a stock CSV",
      description: "Uploaded CSV into Inventory Sync. The file is kept in the File Module unless you turn that off on the Uploaded CSV node.",
      trigger_type: "manual",
      execution_mode: "simple",
      graph: {
        nodes: [
          trigger,
          { id: "csv", name: "Uploaded CSV", type: "uploaded_csv", parameters: { required_columns: ["sku", "quantity"], keep_file: true } },
          { id: "sync", name: "Inventory Sync", type: "inventory_sync", parameters: { operation: "apply", import_id: "={{ $execution.id }}" } },
          { id: "source", name: "CSV Source", type: "inventory_csv_source", parameters: { text: "={{ $('Uploaded CSV').json.text }}" } },
          { id: "mapping", name: "Warehouse columns", type: "inventory_warehouse_mapping", parameters: { stock_location_id: "sloc_replace_me" } },
          { id: "delta", name: "Stock swing limit", type: "inventory_delta_limit", parameters: { max_change_percent: 50, ignore_change_up_to: 5 } },
          { id: "done", name: "Stock updated", type: "log", parameters: { label: "Stock applied" } },
        ],
        connections: [
          { source: "trigger", target: "csv" },
          { source: "csv", target: "sync" },
          { source: "sync", target: "done", output: "applied" },
        ],
        attachments: [
          { source: "source", target: "sync", port: "source" },
          { source: "mapping", target: "sync", port: "mapping" },
          { source: "delta", target: "sync", port: "validators" },
        ],
      },
      layout: { trigger: at(0), csv: at(1), sync: at(2), done: at(3), source: at(1, 2), mapping: at(2, 2), delta: at(3, 2) },
      notes: [note(1, 0, 450, "Set the id of the stock location (starts with sloc_). Run it from Test run and choose a CSV with sku and quantity columns. A refused file stops the run with the reason.", "blue")],
    },
  },
]

/** The starters, then the ten showcase automations. */
export const TEMPLATES: Template[] = [...STARTER_TEMPLATES, ...SHOWCASE]
