import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"

// Jest compiles JSX the classic way, which needs React in scope; the admin build does not.
;(globalThis as any).React = React
const { FileChooser } = require("./file-chooser") as typeof import("./file-chooser")

const sized = (name: string, size: number) => { const f = new File(["x"], name); Object.defineProperty(f, "size", { value: size }); return f }

describe("FileChooser", () => {
  it("shows a button and no grid before anything is chosen", () => {
    const html = renderToStaticMarkup(<FileChooser files={[]} onChange={() => undefined} />)
    expect(html).toContain("Choose files")
    expect(html).not.toContain('aria-label="Chosen files"')
  })

  it("shows a tile for each file, with its name, size, type badge and an × that names the file", () => {
    const html = renderToStaticMarkup(<FileChooser files={[sized("stock.csv", 2048), sized("invoice.pdf", 3 * 1024 * 1024)]} onChange={() => undefined} />)
    expect(html).toContain('aria-label="Chosen files"')
    expect(html.match(/<li /g)).toHaveLength(2)
    expect(html).toContain("stock.csv")
    expect(html).toContain("2 KB")
    expect(html).toContain(">CSV<")
    expect(html).toContain("3.0 MB")
    expect(html).toContain('aria-label="Remove stock.csv"')
    expect(html).toContain('aria-label="Remove invoice.pdf"')
    expect(html).toContain("Add more files")
    expect(html).toContain("2 of 10 files")
    // one file has no Remove all, only its own ×
    const one = renderToStaticMarkup(<FileChooser files={[sized("a.csv", 5)]} onChange={() => undefined} />)
    expect(one).not.toContain("Remove all")
    expect(one).toContain('aria-label="Remove a.csv"')
  })

  it("offers Remove all for several files, and says when a file is too big", () => {
    const html = renderToStaticMarkup(<FileChooser files={[sized("a.csv", 10), sized("huge.csv", 11 * 1024 * 1024)]} onChange={() => undefined} />)
    expect(html).toContain("Remove all")
    expect(html).toContain("huge.csv is larger than 10 MB")
  })

  it("stops offering more files at ten", () => {
    const files = Array.from({ length: 10 }, (_, i) => sized(`f${i}.csv`, 1))
    expect(renderToStaticMarkup(<FileChooser files={files} onChange={() => undefined} />)).toMatch(/<button[^>]*disabled[^>]*>[^<]*Add more files/)
  })
})
