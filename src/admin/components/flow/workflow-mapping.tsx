import { useQuery } from "@tanstack/react-query"
import { createContext, useContext, useState } from "react"
import { Button, Input } from "@medusajs/ui"
import { sdk } from "../../lib/sdk"
import { ExpressionScopeContext } from "./expression-input"

export const WorkflowFields = createContext(false)
export const resources: Record<string, string> = {
  customer_id: "customers",
  order_id: "orders",
  product_id: "products",
  variant_id: "product-variants",
  location_id: "stock-locations",
  stock_location_id: "stock-locations",
  region_id: "regions",
  sales_channel_id: "sales-channels",
  currency_code: "currencies",
  country_code: "regions",
  customer_group_id: "customer-groups",
  shipping_option_id: "shipping-options",
}
export function RecordSelect({
  field,
  onPick,
}: {
  field: string
  onPick: (id: string, record: any) => void
}) {
  const path = resources[field]
  const [page, setPage] = useState(0)
  const [filter, setFilter] = useState("")
  const query = useQuery({
    queryKey: ["workflow-resource", path, page],
    queryFn: () =>
      sdk.client.fetch<Record<string, any>>("/admin/" + path, { query: { limit: 50, offset: page * 50 } }),
    retry: false,
  })
  const list: any[] = query.data?.[path.replaceAll("-", "_")] ?? []
  const records = field === "country_code" ? list.flatMap((r) => r.countries ?? []) : list
  return (
    <div className="flex flex-col gap-1">
      <Input
        size="small"
        placeholder="Filter this page"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {query.isError && <span>Records unavailable. Enter a value manually.</span>}
      <select
        className="w-full bg-ui-bg-field"
        aria-label={"Select " + field}
        value=""
        onChange={(e) => {
          const record = records[Number(e.target.value)]
          if (record) onPick(record.iso_2 ?? record.code ?? record.id, record)
        }}
      >
        <option value="" disabled>
          {query.isLoading ? "Loading…" : "Select a record"}
        </option>
        {records.map((r, i) => {
          const name = [
            r.display_id && "#" + r.display_id,
            r.email,
            r.name || r.title || r.display_name,
            r.sku,
            r.iso_2 || r.code || r.id,
          ]
            .filter(Boolean)
            .join(" · ")
          return name.toLowerCase().includes(filter.toLowerCase()) ? (
            <option key={i} value={i}>
              {name}
            </option>
          ) : null
        })}
      </select>
      <div className="flex gap-2">
        {page > 0 && (
          <button type="button" onClick={() => setPage(page - 1)}>
            Previous
          </button>
        )}
        {(page + 1) * 50 < query.data?.count && (
          <button type="button" onClick={() => setPage(page + 1)}>
            Next
          </button>
        )}
      </div>
    </div>
  )
}

export function paths(value: unknown, base: string, depth = 0): string[] {
  if (!value || typeof value !== "object" || depth >= 4) return [base]
  const keys = Array.isArray(value) ? Object.keys(value).slice(0, 1) : Object.keys(value).slice(0, 30)
  return [
    base,
    ...keys
      .flatMap((k) =>
        paths(
          (value as any)[k],
          base +
            (Array.isArray(value)
              ? "[0]"
              : /^[a-zA-Z_$][\w$]*$/.test(k)
                ? "." + k
                : "[" + JSON.stringify(k) + "]"),
          depth + 1,
        ),
      )
      .slice(0, 100),
  ]
}

export function Mapping({
  field,
  array,
  onChange,
}: {
  field: string
  array: boolean
  onChange: (v: unknown) => void
}) {
  const scope = useContext(ExpressionScopeContext)
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState("$json.items")
  const [rows, setRows] = useState([["id", "id"]])
  const choices = open
    ? [
        ...paths(scope?.json.value, "$json"),
        ...paths(scope?.trigger.value, "$trigger"),
        ...Array.from(scope?.nodes ?? []).flatMap(([name, s]) =>
          paths(s.value, "$(" + JSON.stringify(name) + ").json"),
        ),
      ]
    : []
  return (
    <div className="flex flex-col gap-1 text-xs">
      <button
        className="text-ui-fg-interactive self-start"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open
          ? "Close mapping"
          : Object.hasOwn(resources, field)
            ? "Select record or map field"
            : "Map field"}
      </button>
      {open && (
        <>
          {Object.hasOwn(resources, field) && (
            <RecordSelect
              key={field}
              field={field}
              onPick={(id) => {
                onChange(id)
                setOpen(false)
              }}
            />
          )}
          <select
            className="w-full bg-ui-bg-field"
            aria-label="Map previous output"
            value=""
            onChange={(e) => {
              onChange("={{ " + e.target.value + " }}")
              setOpen(false)
            }}
          >
            <option value="" disabled>
              Use a previous output…
            </option>
            {choices.map((path) => (
              <option key={path}>{path}</option>
            ))}
          </select>
          {array && (
            <>
              <label>
                Array source
                <Input size="small" value={source} onChange={(e) => setSource(e.target.value)} />
              </label>
              {rows.map((row, i) => (
                <div key={i} className="flex items-center gap-1">
                  {row.map((v, j) => (
                    <Input
                      key={j}
                      size="small"
                      placeholder={j ? "Item field" : "Target field"}
                      value={v}
                      onChange={(e) =>
                        setRows(
                          rows.map((r, k) => (i === k ? r.map((x, l) => (j === l ? e.target.value : x)) : r)),
                        )
                      }
                    />
                  ))}
                  <button
                    type="button"
                    aria-label="Remove mapping"
                    onClick={() => setRows(rows.filter((_, k) => i !== k))}
                  >
                    ×
                  </button>
                </div>
              ))}
              <div className="flex gap-2">
                <Button
                  size="small"
                  variant="secondary"
                  type="button"
                  onClick={() => setRows([...rows, ["", ""]])}
                >
                  Add field
                </Button>
                <Button
                  size="small"
                  type="button"
                  disabled={!source.trim() || !rows.length || rows.some((row) => row.some((k) => !k.trim()))}
                  onClick={() => {
                    const fields = rows
                      .map(
                        ([k, v]) =>
                          JSON.stringify(k) +
                          ": item" +
                          v
                            .split(".")
                            .map((x) => "[" + JSON.stringify(x) + "]")
                            .join(""),
                      )
                      .join(", ")
                    onChange("={{ " + source + ".map(item => ({ " + fields + " })) }}")
                    setOpen(false)
                  }}
                >
                  Map items
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
