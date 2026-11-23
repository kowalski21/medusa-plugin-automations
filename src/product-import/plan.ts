import type { CreateProductWorkflowInputDTO, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/** One feed row is one variant. Rows with the same handle form one product. */
export type ProductRow = {
  handle: string
  title: string
  description: string | null
  sku: string
  variant_title: string
  /** Option name to this variant's value, such as { Size: "M" }. */
  options: Record<string, string>
}

export type ProductImportSnapshot = {
  rows: ProductRow[]
  status: "draft" | "published"
  if_exists: "reject" | "skip"
  shipping_profile_id: string | null
  sales_channel_id: string | null
}

export type ProductChange = {
  handle: string
  title: string
  variant_skus: string[]
  /** `create` makes the product. `unchanged` is a product that already exists and was skipped. */
  action: "create" | "unchanged"
  reason?: "exists"
}

export type ProductImportPlan = {
  changes: ProductChange[]
  issues: string[]
  write: { products: CreateProductWorkflowInputDTO[] }
}

/** Groups variant rows into products, in handle order. */
export function groupProducts(rows: ProductRow[]) {
  const products = new Map<string, ProductRow[]>()
  for (const row of rows) products.set(row.handle, [...products.get(row.handle) ?? [], row])
  return [...products.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/** Problems in how the rows of one product agree with each other. */
export function productIssues(handle: string, variants: ProductRow[], rowNumbers: number[]) {
  const issues: string[] = []
  const [first] = variants
  const names = Object.keys(first.options).join("\u0000")
  const combos = new Map<string, number>()
  variants.forEach((variant, index) => {
    const at = `Row ${rowNumbers[index]} (SKU "${variant.sku}")`
    if (variant.title !== first.title) issues.push(`${at}: title differs from row ${rowNumbers[0]} of product "${handle}"`)
    if (variant.description !== first.description) issues.push(`${at}: description differs from row ${rowNumbers[0]} of product "${handle}"`)
    if (Object.keys(variant.options).join("\u0000") !== names) issues.push(`${at}: options differ from row ${rowNumbers[0]} of product "${handle}"`)
    const combo = JSON.stringify(Object.values(variant.options))
    if (combos.has(combo)) issues.push(`${at}: same option values as row ${combos.get(combo)} of product "${handle}"`)
    else combos.set(combo, rowNumbers[index])
  })
  return issues
}

export async function planProductImport(
  { rows, status, if_exists, shipping_profile_id, sales_channel_id }: ProductImportSnapshot,
  container: MedusaContainer
): Promise<ProductImportPlan> {
  const changes: ProductChange[] = []
  const issues: string[] = []
  const products: CreateProductWorkflowInputDTO[] = []
  const write = { products }
  if (!rows.length) return { changes, issues, write }
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const grouped = groupProducts(rows)
  const [{ data: existing }, { data: usedSkus }] = await Promise.all([
    query.graph({ entity: "product", fields: ["id", "handle"], filters: { handle: grouped.map(([handle]) => handle) } }),
    query.graph({ entity: "product_variant", fields: ["sku", "product.handle"], filters: { sku: rows.map(({ sku }) => sku) } }),
  ])
  const existingHandles = new Set((existing as any[]).map(({ handle }) => handle))
  const skuOwner = new Map((usedSkus as any[]).map((variant) => [variant.sku, variant.product?.handle as string | undefined]))

  if (shipping_profile_id) {
    const { data } = await query.graph({ entity: "shipping_profile", fields: ["id"], filters: { id: shipping_profile_id } })
    if (!data.length) issues.push(`Shipping profile "${shipping_profile_id}" was not found`)
  }
  if (sales_channel_id) {
    const { data } = await query.graph({ entity: "sales_channel", fields: ["id"], filters: { id: sales_channel_id } })
    if (!data.length) issues.push(`Sales channel "${sales_channel_id}" was not found`)
  }

  for (const [handle, variants] of grouped) {
    const [first] = variants
    const skus = variants.map(({ sku }) => sku)
    if (existingHandles.has(handle)) {
      if (if_exists === "reject") issues.push(`Product "${handle}" already exists`)
      else changes.push({ handle, title: first.title, variant_skus: skus, action: "unchanged", reason: "exists" })
      continue
    }
    for (const sku of skus) {
      if (skuOwner.has(sku)) issues.push(`SKU "${sku}" is already used by a variant of product "${skuOwner.get(sku) ?? "unknown"}"`)
    }
    const optionNames = Object.keys(first.options)
    products.push({
      title: first.title,
      handle,
      description: first.description ?? undefined,
      status,
      ...(shipping_profile_id ? { shipping_profile_id } : {}),
      ...(sales_channel_id ? { sales_channels: [{ id: sales_channel_id }] } : {}),
      options: optionNames.map((title) => ({ title, values: [...new Set(variants.map(({ options }) => options[title]))] })),
      variants: variants.map((variant) => ({
        title: variant.variant_title, sku: variant.sku, options: variant.options, manage_inventory: true, prices: [],
      })),
    } as CreateProductWorkflowInputDTO)
    changes.push({ handle, title: first.title, variant_skus: skus, action: "create" })
  }
  return { changes, issues, write: issues.length ? { products: [] } : write }
}
