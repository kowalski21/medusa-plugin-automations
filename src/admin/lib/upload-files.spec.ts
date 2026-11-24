import { addFiles, extensionOf, formatSize, isImage, uploadProblem, UPLOAD_MAX_FILE_BYTES, UPLOAD_MAX_TOTAL_BYTES } from "./upload-files"

const file = (name: string, size = 10, lastModified = 1) => ({ name, size, lastModified, type: "" })

describe("choosing files", () => {
  it("adds new files after the ones chosen, and counts the same file once", () => {
    const first = addFiles([], [file("a.csv"), file("b.csv")])
    expect(first.files.map((f) => f.name)).toEqual(["a.csv", "b.csv"])
    const second = addFiles(first.files, [file("b.csv"), file("c.csv"), file("c.csv")])
    expect(second.files.map((f) => f.name)).toEqual(["a.csv", "b.csv", "c.csv"])
    expect(second.dropped).toBe(0)
    // same name but another file is another file
    expect(addFiles(first.files, [file("a.csv", 99)]).files).toHaveLength(3)
  })

  it("stops at the most that can be sent, and says how many were left out", () => {
    const many = Array.from({ length: 12 }, (_, i) => file(`f${i}.csv`))
    const result = addFiles([], many)
    expect(result.files).toHaveLength(10)
    expect(result.dropped).toBe(2)
    expect(addFiles(result.files, [file("x.csv")])).toMatchObject({ dropped: 1 })
  })

  it("says why files cannot be sent, and nothing when they can", () => {
    expect(uploadProblem([file("a.csv", UPLOAD_MAX_FILE_BYTES)])).toBeNull()
    expect(uploadProblem([file("big.csv", UPLOAD_MAX_FILE_BYTES + 1)])).toBe("big.csv is larger than 10 MB")
    const six = Array.from({ length: 6 }, (_, i) => file(`f${i}`, UPLOAD_MAX_FILE_BYTES - 1))
    expect(six.reduce((n, f) => n + f.size, 0)).toBeGreaterThan(UPLOAD_MAX_TOTAL_BYTES)
    expect(uploadProblem(six)).toBe("The files are larger than 50 MB together")
    expect(uploadProblem([])).toBeNull()
  })

  it("formats sizes, extension badges and which files get an image preview", () => {
    expect([formatSize(500), formatSize(1500), formatSize(5 * 1024 * 1024)]).toEqual(["500 B", "2 KB", "5.0 MB"])
    expect([extensionOf("stock.csv"), extensionOf("a.tar.gz"), extensionOf("README"), extensionOf(".env"), extensionOf("x.verylongext")]).toEqual(["CSV", "GZ", "", "", "VERYL"])
    expect([isImage({ type: "image/png" }), isImage({ type: "image/svg+xml" }), isImage({ type: "application/pdf" })]).toEqual([true, false, false])
  })
})
