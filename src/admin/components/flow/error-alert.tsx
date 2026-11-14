import type { ReactNode } from "react"

/** Inline error treatment for failures shown inside automation pages and panels. */
export function ErrorAlert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "10px 12px",
        border: "1px solid var(--tag-red-border, #fecaca)",
        borderRadius: 8,
        background: "var(--tag-red-bg, #fef2f2)",
        color: "var(--tag-red-text, #b91c1c)",
      }}
    >
      <span
        aria-hidden="true"
        style={{
          display: "inline-flex",
          flex: "0 0 16px",
          width: 16,
          height: 16,
          alignItems: "center",
          justifyContent: "center",
          marginTop: 1,
          border: "1.5px solid currentColor",
          borderRadius: "50%",
          fontSize: 11,
          fontWeight: 700,
          lineHeight: 1,
        }}
      >
        !
      </span>
      <div style={{ minWidth: 0, fontSize: 13, lineHeight: "20px", overflowWrap: "anywhere" }}>{children}</div>
    </div>
  )
}
