import { Badge, Heading, Text } from "@medusajs/ui"
import type { VersionSummary } from "../../lib/api"

type Props = {
  versions: VersionSummary[]
  current: number
  /** The version drawn on the canvas. */
  shown: number
  onShow: (version: number) => void
  loading?: boolean
}

const names = (label: string, list: string[]) =>
  list.length ? (
    <Text size="xsmall" className="text-ui-fg-subtle" style={{ wordBreak: "break-word" }}>
      {label}: {list.join(", ")}
    </Text>
  ) : null

/** The saved versions, newest first; choosing one draws it on the canvas. */
export function VersionPanel({ versions, current, shown, onShow, loading }: Props) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Heading level="h2">Version history</Heading>
      <Text size="small" className="text-ui-fg-subtle">
        Every change to the graph saves a version. Choose one to see it; restoring saves it again as a new version.
      </Text>

      {loading && <Text size="small" className="text-ui-fg-subtle">Loading…</Text>}

      {versions.map((v) => {
        const active = v.version === shown
        return (
          <button
            key={v.version}
            type="button"
            onClick={() => onShow(v.version)}
            style={{
              textAlign: "left",
              cursor: "pointer",
              padding: 10,
              borderRadius: 8,
              border: `${active ? 2 : 1}px solid ${active ? "var(--bg-interactive, #3b82f6)" : "var(--border-base, #e4e4e7)"}`,
              background: "var(--bg-base, #fff)",
              color: "var(--fg-base, #18181b)",
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Text size="small" weight="plus">Version {v.version}</Text>
              {v.version === current && <Badge size="2xsmall" color="green">current</Badge>}
              <Text size="xsmall" className="text-ui-fg-subtle" style={{ marginLeft: "auto" }}>
                {new Date(v.created_at).toLocaleString()}
              </Text>
            </div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {v.nodes} nodes, {v.connections} connections
              {v.summary && v.version !== versions[versions.length - 1]?.version ? ` · ${v.summary}` : ""}
            </Text>
            {v.version !== versions[versions.length - 1]?.version && (
              <>
                {names("Added", v.diff.added_nodes)}
                {names("Removed", v.diff.removed_nodes)}
                {names("Changed", v.diff.changed_nodes)}
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}
