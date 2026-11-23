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
  /** Status of new products. Existing products keep theirs. */
  status: "draft" | "published"
  if_exists: "reject" | "skip" | "update"
  shipping_profile_id: string | null
  sales_channel_id: string | null
}

export type VariantChange = {
  sku: string
  action: "create" | "update" | "unchanged"
  previous_title: string | null
  title: string
}

export type ProductChange = {
  handle: string
  title: string
  variant_skus: string[]
  /** `create` makes the product, `update` changes an existing one, `unchanged` leaves it as it is. */
  action: "create" | "update" | "unchanged"
  product_id: string | null
  /** Why an existing product was left alone. */
  reason?: "exists"
  /** Product fields an update changes. */
  fields?: { title?: { from: string; to: string }; description?: { from: string | null; to: string } }
  /** Option values a new variant needs that the product's option does not have yet, by option name. */
  new_option_values?: Record<string, string[]>
  /** What an update does to each variant row. Variants the feed does not mention are left alone. */
  variants?: VariantChange[]
}

export type ProductImportWrite = {
  create: CreateProductWorkflowInputDTO[]
  update: { id: string; title?: string; description?: string }[]
  /** Values added to a product's options. The value is created if the option lacks it, then linked to the product. */
  add_option_values: { product_id: string; product_option_id: string; add: { value: string }[] }[]
  create_variants: { product_id: string; title: string; sku: string; options: Record<string, string>; manage_inventory: true; prices: [] }[]
  update_variants: { id: string; title: string }[]
}

export type ProductImportPlan = {
  changes: ProductChange[]
  issues: string[]
  write: ProductImportWrite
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

type ExistingOption = { id: string; title: string; values: string[] }
type ExistingProduct = { id: string; handle: string; title: string; description: string | null; options: ExistingOption[] }
type ExistingVariant = { id: string; title: string; handle: string | undefined; options: Record<string, string> }

const sameNames = (a: string[], b: string[]) => a.length === b.length && a.every((name) => b.includes(name))

export async function planProductImport(
  { rows, status, if_exists, shipping_profile_id, sales_channel_id }: ProductImportSnapshot,
  container: MedusaContainer
): Promise<ProductImportPlan> {
  const changes: ProductChange[] = []
  const issues: string[] = []
  const write: ProductImportWrite = { create: [], update: [], add_option_values: [], create_variants: [], update_variants: [] }
  if (!rows.length) return { changes, issues, write }
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const grouped = groupProducts(rows)
  const [{ data: existing }, { data: usedSkus }] = await Promise.all([
    query.graph({ entity: "product", fields: ["id", "handle", "title", "description", "options.id", "options.title", "options.values.value"], filters: { handle: grouped.map(([handle]) => handle) } }),
    query.graph({
      entity: "product_variant",
      fields: ["id", "sku", "title", "product.handle", "options.value", "options.option.title"],
      filters: { sku: rows.map(({ sku }) => sku) },
    }),
  ])
  const products = new Map<string, ExistingProduct>((existing as any[]).map((product) => [product.handle, {
    id: product.id, handle: product.handle, title: product.title, description: product.description ?? null,
    options: (product.options ?? []).map((option: any) => ({
      id: option.id, title: option.title, values: (option.values ?? []).map((value: any) => value.value),
    })),
  }]))
  const variants = new Map<string, ExistingVariant>((usedSkus as any[]).map((variant) => [variant.sku, {
    id: variant.id, title: variant.title, handle: variant.product?.handle,
    options: Object.fromEntries((variant.options ?? []).map((option: any) => [option.option?.title, option.value])),
  }]))

  if (shipping_profile_id) {
    const { data } = await query.graph({ entity: "shipping_profile", fields: ["id"], filters: { id: shipping_profile_id } })
    if (!data.length) issues.push(`Shipping profile "${shipping_profile_id}" was not found`)
  }
  if (sales_channel_id) {
    const { data } = await query.graph({ entity: "sales_channel", fields: ["id"], filters: { id: sales_channel_id } })
    if (!data.length) issues.push(`Sales channel "${sales_channel_id}" was not found`)
  }

  for (const [handle, group] of grouped) {
    const [first] = group
    const skus = group.map(({ sku }) => sku)
    const current = products.get(handle)

    if (!current) {
      for (const sku of skus) {
        if (variants.has(sku)) issues.push(`SKU "${sku}" is already used by a variant of product "${variants.get(sku)!.handle ?? "unknown"}"`)
      }
      write.create.push({
        title: first.title,
        handle,
        description: first.description ?? undefined,
        status,
        ...(shipping_profile_id ? { shipping_profile_id } : {}),
        ...(sales_channel_id ? { sales_channels: [{ id: sales_channel_id }] } : {}),
        options: Object.keys(first.options).map((title) => ({ title, values: [...new Set(group.map(({ options }) => options[title]))] })),
        variants: group.map((variant) => ({
          title: variant.variant_title, sku: variant.sku, options: variant.options, manage_inventory: true, prices: [],
        })),
      } as CreateProductWorkflowInputDTO)
      changes.push({ handle, title: first.title, variant_skus: skus, action: "create", product_id: null })
      continue
    }

    if (if_exists === "reject") {
      issues.push(`Product "${handle}" already exists`)
      continue
    }
    if (if_exists === "skip") {
      changes.push({ handle, title: current.title, variant_skus: skus, action: "unchanged", reason: "exists", product_id: current.id })
      continue
    }

    // Update: product fields, then each row's variant. Variants the feed does not mention stay as they are.
    const feedOptions = Object.keys(first.options)
    const optionNames = current.options.map(({ title }) => title)
    if (!sameNames(feedOptions, optionNames)) {
      issues.push(`Product "${handle}": the feed's options (${feedOptions.join(", ")}) must match the product's (${optionNames.join(", ")})`)
      continue
    }
    const fields: NonNullable<ProductChange["fields"]> = {}
    if (first.title !== current.title) fields.title = { from: current.title, to: first.title }
    if (first.description !== null && first.description !== current.description) fields.description = { from: current.description, to: first.description }
    const variantChanges: VariantChange[] = []
    for (const row of group) {
      const owner = variants.get(row.sku)
      if (!owner) {
        write.create_variants.push({ product_id: current.id, title: row.variant_title, sku: row.sku, options: row.options, manage_inventory: true, prices: [] })
        variantChanges.push({ sku: row.sku, action: "create", previous_title: null, title: row.variant_title })
      } else if (owner.handle !== handle) {
        issues.push(`SKU "${row.sku}" is already used by a variant of product "${owner.handle ?? "unknown"}"`)
      } else if (Object.entries(row.options).some(([name, value]) => owner.options[name] !== value)) {
        issues.push(`SKU "${row.sku}": option values of an existing variant cannot be changed`)
      } else if (owner.title !== row.variant_title) {
        write.update_variants.push({ id: owner.id, title: row.variant_title })
        variantChanges.push({ sku: row.sku, action: "update", previous_title: owner.title, title: row.variant_title })
      } else {
        variantChanges.push({ sku: row.sku, action: "unchanged", previous_title: owner.title, title: row.variant_title })
      }
    }
    // A new variant may use a value its option does not have yet. The option gains it, for this product only.
    const newValues: Record<string, string[]> = {}
    for (const option of current.options) {
      const added = [...new Set(write.create_variants.filter(({ product_id, sku }) => product_id === current.id && skus.includes(sku))
        .map(({ options }) => options[option.title]))].filter((value) => !option.values.includes(value))
      if (!added.length) continue
      newValues[option.title] = added
      write.add_option_values.push({ product_id: current.id, product_option_id: option.id, add: added.map((value) => ({ value })) })
    }
    if (Object.keys(fields).length) {
      write.update.push({ id: current.id, ...(fields.title ? { title: fields.title.to } : {}), ...(fields.description ? { description: fields.description.to } : {}) })
    }
    const changed = Object.keys(fields).length > 0 || variantChanges.some(({ action }) => action !== "unchanged")
    changes.push({
      handle, title: first.title, variant_skus: skus, action: changed ? "update" : "unchanged", product_id: current.id,
      ...(Object.keys(fields).length ? { fields } : {}),
      ...(Object.keys(newValues).length ? { new_option_values: newValues } : {}),
      variants: variantChanges,
    })
  }
  const empty: ProductImportWrite = { create: [], update: [], add_option_values: [], create_variants: [], update_variants: [] }
  return { changes, issues, write: issues.length ? empty : write }
}
