import { readFile } from "node:fs/promises"
import { MedusaError } from "@medusajs/framework/utils"
import { storeUpload } from "../../uploads"
import type { NodeDefinition } from "../registry"
import { getPath, isObject, listFrom } from "./list-helpers"

type Column = { field: string; label?: string; align?: "left" | "right" }
type Settings = {
  title: string
  issuer?: string
  reference?: string
  text?: string
  items?: unknown
  columns?: Column[]
  total?: string
  notes?: string
  filename?: string
  access?: "private" | "public"
  size?: "a4" | "letter"
}

function fail(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, "pdf_generator: " + message)
}

const MAX_PAGES = 100
const margin = 44

export const pdfGeneratorNode: NodeDefinition<Settings> = {
  type: "pdf_generator",
  label: "PDF Generator",
  description: "Create an invoice, receipt, packing slip or report. Saves a PDF in the File Module and returns file and pages.",
  parameters: {
    type: "object",
    required: ["title"],
    properties: {
      title: { type: "string", description: "Document heading, such as Invoice." },
      issuer: { type: "string", description: "Shop or business name." },
      reference: { type: "string", description: "Document number and date." },
      text: { type: "string", description: "Recipient, address or other text above the table. Line breaks are preserved." },
      items: { description: "List of table rows, such as ={{ $json.items }}. With columns set, defaults to the input list." },
      columns: {
        type: "array", description: "Up to six columns. The first gets extra space for descriptions.",
        items: {
          type: "object", required: ["field"],
          properties: {
            field: { type: "string", description: "Field path on each item, such as product.title." },
            label: { type: "string", description: "Column heading. Defaults to the field path." },
            align: { enum: ["left", "right"] },
          },
        },
      },
      total: { description: "Summary line as it should appear, including label and currency. Use the order's final total." },
      notes: { type: "string", description: "Payment terms or instructions below the table." },
      size: { enum: ["a4", "letter"], default: "a4" },
      filename: { type: "string", description: "Filename, with or without .pdf." },
      access: { enum: ["private", "public"], default: "private" },
    },
  },
  execute: async ({ parameters: p, input, container }) => {
    if (typeof p.title !== "string" || !p.title.trim()) fail("enter a title")
    const columns = p.columns ?? []
    if (!Array.isArray(columns) || columns.length > 6 || columns.some(c => typeof c?.field !== "string" || !c.field.trim())) {
      fail("use up to six columns with a field on each")
    }
    if (!columns.length && p.items != null && p.items !== "") fail("choose columns for the table")
    const rows = columns.length ? listFrom("pdf_generator", p.items, input) : []
    if (rows.length > 3000 || !rows.every(isObject)) fail("provide up to 3,000 records")
    const { PDF, rgb } = await import("@libpdf/core")
    const pdf = PDF.create()
    const [regular, bold] = await Promise.all(["DejaVuSans", "DejaVuSans-Bold"].map(async name =>
      pdf.embedFont(await readFile(require.resolve(`dejavu-fonts-ttf/ttf/${name}.ttf`)))
    ))
    const ink = rgb(0.09, 0.15, 0.23)
    const accent = rgb(0.02, 0.38, 0.37)
    const muted = rgb(0.3, 0.37, 0.44)
    const line = rgb(0.84, 0.88, 0.89)
    const size = p.size ?? "a4"
    let page = pdf.addPage({ size })
    const width = page.width - 2 * margin
    let y = page.height - margin
    let pages = 1
    const draw = (text: string, x: number, top: number, font = regular, size = 10, color = ink) => {
      if (text) page.drawText(text, { x, y: top - size, font, size, color })
    }
    function nextPage() {
      if (++pages > MAX_PAGES) fail("document exceeds 100 pages")
      page = pdf.addPage({ size })
      y = page.height - margin
    }

    // Measure with the embedded font. Long SKUs and URLs can break inside a word.
    function wrap(value: unknown, available: number, font = regular, size = 10) {
      if (value != null && typeof value === "object") fail("select a text or numeric field for each cell")
      const text = String(value ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, " ")
      if (text.length > 20000) fail("a text field exceeds 20,000 characters")
      const lines: string[] = []
      for (const paragraph of text.split("\n")) {
        if (!font.canEncode(paragraph)) fail("a character is missing from the embedded DejaVu Sans font")
        let current = ""
        for (const word of paragraph.trim().split(/ +/)) {
          const candidate = current ? current + " " + word : word
          if (font.widthOfTextAtSize(candidate, size) <= available) {
            current = candidate
            continue
          }
          if (current) lines.push(current)
          current = ""
          for (const char of word) {
            if (font.widthOfTextAtSize(current + char, size) > available) {
              lines.push(current)
              current = ""
            }
            current += char
          }
        }
        lines.push(current)
      }
      return lines
    }

    function block(value: unknown, font = regular, size = 10, color = ink, right = false) {
      if (value == null || value === "") return
      for (const text of wrap(value, width, font, size)) {
        if (y - size - 5 < 64) nextPage()
        draw(text, margin + (right ? width - font.widthOfTextAtSize(text, size) : 0), y, font, size, color)
        y -= size + 5
      }
      y -= 8
    }
    block(p.issuer, bold, 11, accent)
    block(p.title, bold, 25)
    block(p.reference, regular, 10, muted)
    block(p.text)
    if (columns.length) {
      const unit = width / (columns.length + 1)
      const cells = columns.map((column, i) => ({
        ...column, x: margin + (i ? i + 1 : 0) * unit + 8, width: (i ? unit : 2 * unit) - 16,
      }))
      const header = cells.map(c => wrap(c.label || c.field, c.width, bold, 9))
      const height = (lines: string[][]) => Math.max(...lines.map(cell => cell.length)) * 14 + 12
      const headerHeight = height(header)
      const rowSpace = page.height - margin - 64 - headerHeight
      if (rowSpace < 26) fail("shorten the column headings")
      function drawRow(lines: string[][], heading = false) {
        const h = height(lines)
        if (heading) page.drawRectangle({ x: margin, y: y - h, width, height: h, color: ink })
        else page.drawRectangle({ x: margin, y: y - h, width, height: 0.6, color: line })
        const font = heading ? bold : regular
        cells.forEach((cell, i) => lines[i].forEach((text, j) => {
          const offset = cell.align === "right" ? cell.width - font.widthOfTextAtSize(text, 9) : 0
          draw(text, cell.x + offset, y - 7 - j * 14, font, 9, heading ? rgb(1, 1, 1) : ink)
        }))
        y -= h
      }
      y -= 8
      let needsHeader = true
      for (const row of rows) {
        const body = cells.map(c => wrap(getPath(row, c.field), c.width, regular, 9))
        if (height(body) > rowSpace) fail("a row is taller than a page. Shorten the cell text")
        if (y - height(body) - (needsHeader ? headerHeight : 0) < 64) {
          nextPage()
          needsHeader = true
        }
        if (needsHeader) drawRow(header, true)
        needsHeader = false
        drawRow(body)
      }
      y -= 14
    }
    block(p.total, bold, 14, accent, true)
    block(p.notes, regular, 10, muted)
    for (let i = 0; i < pages; i++) {
      page = pdf.getPage(i)!
      page.drawRectangle({ x: margin, y: 48, width, height: 0.7, color: line })
      const counter = `${i + 1} / ${pages}`
      draw(counter, margin + width - regular.widthOfTextAtSize(counter, 9), 38, regular, 9, muted)
    }
    const filename = (p.filename?.trim().replace(/\.pdf$/i, "").slice(0, 140) || "document") + ".pdf"
    const buffer = Buffer.from(await pdf.save({ subsetFonts: true }))
    const file = await storeUpload(container, { filename, mime_type: "application/pdf", buffer }, p.access ?? "private")
    return { output: { file, pages } }
  },
}
