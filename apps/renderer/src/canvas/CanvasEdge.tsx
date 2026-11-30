import { memo, useContext } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useConnection,
  type ConnectionLineComponentProps,
  type EdgeProps,
} from "@xyflow/react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import type { FlowEdge, FlowNode } from "./document";
import { KIND } from "./kinds";
import { BufferContext } from "./nodes/NodeFields";

/** A wire painted from its source's hue to its target's. While the generator
 *  it feeds is running a short bright dash travels along it towards the
 *  generator; a result wire (generator → output) is a quiet dashed trace. */
export const FlowEdgeView = memo(function FlowEdgeView({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<FlowEdge>) {
  const { t } = useI18n();
  const buffer = useContext(BufferContext)!;
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    curvature: 0.38,
  });
  const gradient = `cnv-wire-${id}`;
  const from = KIND[data?.from ?? "text"].hue,
    to = KIND[data?.to ?? "text"].hue;
  const result = data?.result ?? false;
  return (
    <>
      <defs>
        <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1={sourceX} y1={sourceY} x2={targetX} y2={targetY}>
          <stop offset="0%" stopColor={from} />
          <stop offset="100%" stopColor={to} />
        </linearGradient>
      </defs>
      {!result && <path className="cnv-wire-glow" d={path} stroke={`url(#${gradient})`} />}
      <BaseEdge
        id={id}
        path={path}
        className={result ? "cnv-wire cnv-wire-result" : "cnv-wire"}
        style={{ stroke: `url(#${gradient})` }}
        interactionWidth={18}
      />
      {data?.live && <path className="cnv-wire-flow" d={path} stroke={`url(#${gradient})`} />}
      {selected && !result && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className="cnv-wire-cut nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            aria-label={t("canvas.unlink")}
            data-tip={t("canvas.unlink")}
            onClick={() => buffer.edit((d) => ({ ...d, edges: d.edges.filter((e) => e.id !== id) }))}
          >
            <Icon name="x" extra="sm" />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

/** The wire under the pointer while connecting: the source's hue, a glow, and
 *  a bead at the free end that turns into a ring once it is over a port that
 *  will take it. */
export function ConnectionWire({
  fromX,
  fromY,
  toX,
  toY,
  fromPosition,
  toPosition,
  fromNode,
  connectionStatus,
}: ConnectionLineComponentProps<FlowNode>) {
  const [path] = getBezierPath({
    sourceX: fromX,
    sourceY: fromY,
    targetX: toX,
    targetY: toY,
    sourcePosition: fromPosition,
    targetPosition: toPosition,
    curvature: 0.38,
  });
  const hue = KIND[fromNode.data.item.kind].hue;
  return (
    <g className="cnv-wire-live" data-status={connectionStatus ?? "none"} style={{ color: hue }}>
      <path className="cnv-wire-glow" d={path} stroke="currentColor" />
      <path className="cnv-wire-draft" d={path} stroke="currentColor" />
      <circle className="cnv-wire-bead" cx={toX} cy={toY} r={connectionStatus === "valid" ? 7 : 4.5} />
    </g>
  );
}

/** While a wire is being pulled: the kind of node it comes from, or null. */
export function useWireSource() {
  // A string, so the selector's result is equal from one pointer move to the next.
  const key = useConnection((c) =>
    c.inProgress
      ? `${(c.fromNode as unknown as FlowNode).data.item.kind}|${c.fromHandle?.type ?? "source"}|${c.fromNode.id}`
      : "",
  );
  if (!key) return null;
  const [kind, handle, node] = key.split("|") as [FlowNode["data"]["item"]["kind"], "source" | "target", string];
  return { kind, handle, node };
}
