import { DocumentText, XMarkMini } from "@medusajs/icons"
import { Button, Text } from "@medusajs/ui"
import { useEffect, useRef, useState } from "react"
import { addFiles, extensionOf, formatSize, isImage, UPLOAD_MAX_FILES, UPLOAD_MAX_FILE_BYTES, uploadProblem } from "../../lib/upload-files"

type Props = {
  files: File[]
  onChange: (files: File[]) => void
  /** What the files are used for, under the grid. */
  hint?: React.ReactNode
}

/** Object URLs for the images among the files, made when they are chosen and let go of when they are removed. */
function usePreviews(files: File[]) {
  const [urls, setUrls] = useState<Map<File, string>>(new Map())
  useEffect(() => {
    const made = new Map<File, string>()
    for (const file of files) if (isImage(file)) made.set(file, URL.createObjectURL(file))
    setUrls(made)
    return () => made.forEach((url) => URL.revokeObjectURL(url))
  }, [files])
  return urls
}

/** Chooses files and shows them as a grid of tiles, each with an × that takes it out again. */
export function FileChooser({ files, onChange, hint }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const previews = usePreviews(files)
  const [dropped, setDropped] = useState(0)
  const problem = uploadProblem(files)

  const add = (chosen: FileList | null) => {
    const result = addFiles(files, Array.from(chosen ?? []))
    setDropped(result.dropped)
    onChange(result.files)
    // the same file can be chosen again after it was removed
    if (input.current) input.current.value = ""
  }
  const remove = (file: File) => {
    setDropped(0)
    onChange(files.filter((f) => f !== file))
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <input ref={input} type="file" multiple style={{ display: "none" }} onChange={(e) => add(e.target.files)} />
        <Button size="small" variant="secondary" disabled={files.length >= UPLOAD_MAX_FILES} onClick={() => input.current?.click()}>
          {files.length ? "Add more files" : "Choose files"}
        </Button>
        {files.length > 1 && (
          <button type="button" className="text-ui-fg-interactive" onClick={() => { setDropped(0); onChange([]) }}>
            <Text size="small">Remove all</Text>
          </button>
        )}
        {files.length > 0 && (
          <Text size="xsmall" className="text-ui-fg-muted">
            {files.length} of {UPLOAD_MAX_FILES} files
          </Text>
        )}
      </div>

      {files.length > 0 && (
        <ul
          aria-label="Chosen files"
          style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))", gap: 8 }}
        >
          {files.map((file, index) => {
            const tooBig = file.size > UPLOAD_MAX_FILE_BYTES
            const preview = previews.get(file)
            const extension = extensionOf(file.name)
            return (
              <li
                key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
                title={`${file.name} (${formatSize(file.size)})`}
                style={{
                  position: "relative", display: "flex", flexDirection: "column", gap: 4, padding: 6, borderRadius: 8,
                  border: `1px solid ${tooBig ? "var(--border-error, #e11d48)" : "var(--border-base, #e4e4e7)"}`, background: "var(--bg-base, #fff)", minWidth: 0,
                }}
              >
                <div
                  style={{
                    position: "relative", aspectRatio: "1 / 1", borderRadius: 6, overflow: "hidden", background: "var(--bg-subtle, #fafafa)",
                    display: "flex", alignItems: "center", justifyContent: "center",
                  }}
                >
                  {preview ? (
                    <img src={preview} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2, color: "var(--fg-muted, #71717a)" }}>
                      <DocumentText />
                      {extension && <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.4 }}>{extension}</span>}
                    </div>
                  )}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, lineHeight: "16px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</div>
                  <div style={{ fontSize: 11, lineHeight: "14px", color: tooBig ? "var(--fg-error, #e11d48)" : "var(--fg-muted, #71717a)" }}>{formatSize(file.size)}</div>
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => remove(file)}
                  style={{
                    position: "absolute", top: 2, right: 2, width: 22, height: 22, display: "flex", alignItems: "center", justifyContent: "center",
                    borderRadius: 999, border: "1px solid var(--border-base, #e4e4e7)", background: "var(--bg-base, #fff)", cursor: "pointer", padding: 0,
                    boxShadow: "0 1px 2px rgba(0,0,0,.12)",
                  }}
                >
                  <XMarkMini />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {dropped > 0 && (
        <Text size="xsmall" className="text-ui-fg-error">
          Only {UPLOAD_MAX_FILES} files can be sent at once: {dropped} {dropped === 1 ? "was" : "were"} left out.
        </Text>
      )}
      {problem && (
        <Text size="xsmall" className="text-ui-fg-error">
          {problem}. Remove it to continue.
        </Text>
      )}
      {hint && (
        <Text size="xsmall" className="text-ui-fg-muted">
          {hint}
        </Text>
      )}
    </div>
  )
}
