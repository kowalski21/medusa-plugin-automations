import { MedusaError } from "@medusajs/framework/utils"
import { fromBufferPromise } from "yauzl"
import { MAX_ITEMS } from "./list-helpers"

/** The most one part of the workbook may expand to, and all the parts read together. A small file can hold a huge one. */
const MAX_PART_BYTES = 50 * 1024 * 1024
const MAX_TOTAL_BYTES = 100 * 1024 * 1024

const fail = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `xlsx: ${message}`)
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
/** XML text as plain text: entities, and Excel's _x000D_ escapes for characters XML cannot hold. */
const unescapeXml = (text: string) =>
  text
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
      }
      return ENTITIES[name] ?? whole
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

const attributes = (tag: string) => {
  const found: Record<string, string> = {}
  for (const match of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) found[match[1]] = unescapeXml(match[2] ?? match[3] ?? "")
  return found
}

/** The text of every <t> in a shared string or inline string, leaving out phonetic hints. */
const textOf = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map((match) => unescapeXml(match[1] ?? "")).join("")

/** A column letter as a zero-based number: A is 0, Z is 25, AA is 26. */
const columnIndex = (ref: string) => {
  let index = 0
  for (const letter of ref.replace(/[^A-Za-z]/g, "").toUpperCase()) index = index * 26 + letter.charCodeAt(0) - 64
  return index - 1
}

const resolveTarget = (target: string) => (target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`)

export type Workbook = { sheets: string[]; sheet: string; rows: string[][] }

/**
 * The cells of one sheet of an .xlsx file as rows of text, the way Excel shows them except that a date is its serial number
 * and a formula is the value Excel last saved. `sheet` is a name or a 1-based position; the first visible sheet by default.
 */
export async function readXlsx(buffer: Buffer, options: { sheet?: string | number; maxCells?: number } = {}): Promise<Workbook> {
  let archive
  try {
    archive = await fromBufferPromise(buffer, { strictFileNames: true, validateEntrySizes: true, lazyEntries: true })
  } catch {
    return fail("the file is not a valid .xlsx workbook (an old .xls file must be saved as .xlsx or CSV first)")
  }
  const entries = new Map<string, any>()
  try {
    if (archive.entryCount > 5000) fail("the workbook holds too many parts")
    for await (const entry of archive.eachEntry()) entries.set(entry.fileName, entry)
    let total = 0
    const read = async (name: string, required = true) => {
      const entry = entries.get(name)
      if (!entry) return required ? fail(`the workbook has no ${name}`) : undefined
      if (entry.uncompressedSize > MAX_PART_BYTES) fail(`${name} expands to more than ${MAX_PART_BYTES / 1024 / 1024} MB`)
      const stream = await archive.openReadStreamPromise(entry)
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        size += chunk.length
        total += chunk.length
        if (size > MAX_PART_BYTES || total > MAX_TOTAL_BYTES) fail("the workbook expands to more than the size limit")
        chunks.push(chunk)
      }
      return Buffer.concat(chunks).toString("utf8")
    }

    const workbook = (await read("xl/workbook.xml"))!
    const rels = (await read("xl/_rels/workbook.xml.rels"))!
    const targets = new Map<string, string>()
    for (const tag of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
      const attrs = attributes(tag)
      if (attrs.Id && attrs.Target) targets.set(attrs.Id, resolveTarget(attrs.Target))
    }
    const sheets = (workbook.match(/<sheet\b[^>]*>/g) ?? []).map((tag) => {
      const attrs = attributes(tag)
      return { name: attrs.name ?? "", hidden: (attrs.state ?? "visible") !== "visible", target: targets.get(attrs["r:id"] ?? attrs.id ?? "") }
    })
    if (!sheets.length) fail("the workbook has no sheets")

    const wanted = options.sheet
    const chosen = wanted === undefined || wanted === ""
      ? sheets.find((s) => !s.hidden) ?? sheets[0]
      : typeof wanted === "number" || /^\d+$/.test(String(wanted)) && !sheets.some((s) => s.name === String(wanted))
        ? sheets[Number(wanted) - 1]
        : sheets.find((s) => s.name === String(wanted))
    if (!chosen) return fail(`there is no sheet "${wanted}" (the sheets are ${sheets.map((s) => `"${s.name}"`).join(", ")})`)
    if (!chosen.target) return fail(`the sheet "${chosen.name}" has no data part`)

    const shared: string[] = []
    const sharedXml = await read("xl/sharedStrings.xml", false)
    if (sharedXml) for (const match of sharedXml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) shared.push(textOf(match[1] ?? ""))

    const sheetXml = (await read(chosen.target))!
    const rows: string[][] = []
    let cells = 0
    const maxCells = options.maxCells ?? Infinity
    for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const row: string[] = []
      let next = 0
      for (const cell of (rowMatch[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = attributes(cell[1])
        const column = attrs.r ? columnIndex(attrs.r) : next
        if (column < 0 || column > 16383) fail("a cell is outside the sheet")
        next = column + 1
        const inner = cell[2] ?? ""
        const value = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1]
        let text = ""
        switch (attrs.t) {
          case "s": text = shared[Number(unescapeXml(value ?? ""))] ?? ""; break
          case "inlineStr": text = textOf(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? ""); break
          case "b": text = value?.trim() === "1" ? "TRUE" : "FALSE"; break
          default: text = value === undefined ? "" : unescapeXml(value)
        }
        if (text === "") continue
        while (row.length < column) row.push("")
        row[column] = text
        if (++cells > maxCells) fail(`at most ${maxCells} cells are allowed`)
      }
      if (row.length) rows.push(row)
      if (rows.length > MAX_ITEMS) fail(`at most ${MAX_ITEMS} rows are allowed`)
    }
    // every row as wide as the widest, so a column that is empty in the header row still lines up
    const width = rows.reduce((most, row) => Math.max(most, row.length), 0)
    for (const row of rows) while (row.length < width) row.push("")
    return { sheets: sheets.map((s) => s.name), sheet: chosen.name, rows }
  } finally {
    archive.close()
  }
}
