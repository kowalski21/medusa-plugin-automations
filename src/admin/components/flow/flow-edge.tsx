import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react"
import { useRef, useState } from "react"

export type FlowEdgeData = {
  /** The run went along this wire. */
  taken?: boolean
  /** The run is on its way along this wire right now. */
  flowing?: boolean
  /** Set in edit mode: removes the wire. */
  onDelete?: () => void
}

export type FlowEdgeType = Edge<FlowEdgeData, "flow">

/** Keyframes for the moving dot, the dashes and the node pulse. Rendered once by the canvas. */
export const FLOW_CSS = `
@keyframes automation-travel { from { offset-distance: 0%; } to { offset-distance: 100%; } }
@keyframes automation-dashes { to { stroke-dashoffset: -20; } }
@keyframes automation-pulse {
  0% { box-shadow: 0 0 0 0 var(--automation-pulse, rgba(245,158,11,.55)); }
  70% { box-shadow: 0 0 0 10px rgba(245,158,11,0); }
  100% { box-shadow: 0 0 0 0 rgba(245,158,11,0); }
}
.automation-dot { offset-rotate: 0deg; animation: automation-travel 2.4s linear infinite; }
.automation-dot.fast { animation-duration: 1.1s; }
.automation-dashes { stroke-dasharray: 6 4; animation: automation-dashes .6s linear infinite; }
.automation-pulse { animation: automation-pulse 1.4s ease-out infinite; }
@media (prefers-reduced-motion: reduce) {
  .automation-dot, .automation-dashes, .automation-pulse { animation: none; }
}
`

/** A cubic Bézier wire. Only the wire a running run is travelling along is animated. */
export function FlowEdge(props: EdgeProps<FlowEdgeType>) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data } = props
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })
  // the delete button shows while the pointer is on the wire or the button, and while selected
  const [hover, setHover] = useState(false)
  const leave = useRef<ReturnType<typeof setTimeout>>()
  const enter = () => {
    clearTimeout(leave.current)
    setHover(true)
  }
  const exit = () => {
    leave.current = setTimeout(() => setHover(false), 200)
  }
  const color = data?.flowing
    ? "var(--tag-orange-icon, #f59e0b)"
    : data?.taken
      ? "var(--tag-green-icon, #10b981)"
      : undefined

  return (
    <g onMouseEnter={enter} onMouseLeave={exit}>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={props.markerEnd}
        label={props.label}
        labelX={labelX}
        labelY={labelY}
        labelStyle={props.labelStyle}
        labelBgStyle={props.labelBgStyle}
        labelShowBg
        style={props.style}
        interactionWidth={28}
        className={data?.flowing ? "automation-dashes" : undefined}
      />
      {data?.flowing && (
        <circle
          r={5}
          fill={color}
          stroke="var(--bg-base, #fff)"
          strokeWidth={1.5}
          className="automation-dot fast"
          style={{ offsetPath: `path("${path}")` }}
        />
      )}
      {data?.onDelete && (hover || props.selected) && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className="nodrag nopan"
            title="Delete connection"
            aria-label="Delete connection"
            onMouseEnter={enter}
            onMouseLeave={exit}
            onClick={(event) => {
              event.stopPropagation()
              data.onDelete?.()
            }}
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY - (props.label ? 16 : 0)}px)`,
              pointerEvents: "all",
              width: 20,
              height: 20,
              borderRadius: 999,
              border: "1px solid var(--border-base, #e4e4e7)",
              background: "var(--bg-base, #fff)",
              color: "var(--fg-error, #dc2626)",
              fontSize: 14,
              lineHeight: "16px",
              cursor: "pointer",
              padding: 0,
              boxShadow: "var(--elevation-card-rest, 0 1px 2px rgba(0,0,0,0.12))",
            }}
          >
            ×
          </button>
        </EdgeLabelRenderer>
      )}
    </g>
  )
}
