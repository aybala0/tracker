import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Granularity, TrendPoint } from "../hooks/useSpendTrend";
import { bucketLabel } from "../utils/format";

export type ChartSeries = { key: string; color: string; points: TrendPoint[] };

/** Identifies one point of one series in an exclusion set. */
export const exclusionKey = (seriesKey: string, bucket: string) => `${seriesKey}|${bucket}`;

/** Mean of a series' points, skipping the ones the user has excluded. Null when every point is excluded. */
export function seriesAverage(seriesKey: string, points: TrendPoint[], excluded: ReadonlySet<string>): number | null {
  const kept = points.filter((p) => !excluded.has(exclusionKey(seriesKey, p.bucket)));
  if (kept.length === 0) return null;
  return kept.reduce((sum, p) => sum + p.total, 0) / kept.length;
}

type Props = {
  series: ChartSeries[];
  granularity: Granularity;
  width?: number;
  height?: number;
  onHoverIndex?: (index: number | null) => void;
  /** Points (by `exclusionKey`) left out of the line and the average. They stay drawn, faded, and still count toward the y-axis scale. */
  excluded?: ReadonlySet<string>;
  /** Called when a point is held long enough to toggle its exclusion. */
  onToggleExclude?: (seriesKey: string, bucket: string) => void;
};

const EMPTY: ReadonlySet<string> = new Set();
// How long a press must stay put on a point before it toggles that point's exclusion.
const LONG_PRESS_MS = 450;
// Movement (in screen px) that turns a press into a scrub and cancels the long press.
const LONG_PRESS_SLOP = 8;

const PAD_TOP = 14;
const PAD_BOTTOM = 24;
const PAD_X = 14;
const MAX_LABELS = 7;
// Above this many points (daily ranges, or weekly over a year), per-point circle borders sit close
// enough together that they read as one solid black smear rather than individual markers — so past
// this density the line alone carries the series, and only the hovered point still gets a dot.
const DENSE_THRESHOLD = 30;

/** Hand-rolled SVG multi-line chart for overlaying several month/week/day spend series, matching the app's flat brutalist chart style (straight segments, bordered markers, no curve smoothing). */
export function LineChart({ series, granularity, width = 320, height = 180, onHoverIndex, excluded = EMPTY, onToggleExclude }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  // The in-progress press: whether it started on the already-highlighted
  // point and whether it has scrubbed off it since. A press that neither
  // moves nor lands elsewhere is a tap on the active point, which clears it.
  // `held` marks a press that turned into a long press (an exclusion toggle).
  const press = useRef<{ startedOnActive: boolean; moved: boolean; held: boolean; x: number; y: number } | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };
  useEffect(() => cancelHold, []);

  const points = series[0]?.points ?? [];
  if (points.length === 0) {
    return <div style={{ height, display: "grid", placeItems: "center" }} />;
  }

  const max = Math.max(...series.flatMap((s) => s.points.map((p) => p.total)), 1);
  const plotW = width - PAD_X * 2;
  const plotH = height - PAD_TOP - PAD_BOTTOM;
  const step = points.length > 1 ? plotW / (points.length - 1) : 0;

  const xAt = (i: number) => PAD_X + step * i;
  const yAt = (v: number) => PAD_TOP + plotH - (v / max) * plotH;

  const labelEvery = Math.max(1, Math.ceil(points.length / MAX_LABELS));
  const dense = points.length > DENSE_THRESHOLD;

  const select = (i: number | null) => {
    setHover(i);
    onHoverIndex?.(i);
  };

  // Nearest point to the pointer's x, found from the position rather than
  // from per-point hit targets — those end up 1–2px wide on a phone once a
  // range has ~180 daily points, too thin to tap. getScreenCTM maps screen
  // pixels back into viewBox units, whatever scaling the svg is drawn at.
  const toViewBox = (e: PointerEvent<SVGSVGElement>): DOMPoint | null => {
    const ctm = e.currentTarget.getScreenCTM();
    return ctm ? new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse()) : null;
  };

  const indexAt = (e: PointerEvent<SVGSVGElement>): number => {
    const pt = toViewBox(e);
    if (!pt || step === 0) return 0;
    return Math.min(points.length - 1, Math.max(0, Math.round((pt.x - PAD_X) / step)));
  };

  // With several lines overlaid, the held point belongs to whichever series
  // is drawn closest to the finger at that x.
  const seriesNearest = (i: number, y: number): ChartSeries | undefined => {
    let best: ChartSeries | undefined;
    let bestDist = Infinity;
    for (const s of series) {
      const p = s.points[i];
      if (!p) continue;
      const dist = Math.abs(yAt(p.total) - y);
      if (dist < bestDist) {
        best = s;
        bestDist = dist;
      }
    }
    return best;
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    const i = indexAt(e);
    press.current = { startedOnActive: i === hover, moved: false, held: false, x: e.clientX, y: e.clientY };
    // Keep receiving moves while a finger scrubs, even if it slides off the chart.
    e.currentTarget.setPointerCapture(e.pointerId);
    select(i);

    cancelHold();
    const pt = toViewBox(e);
    if (onToggleExclude && pt) {
      holdTimer.current = setTimeout(() => {
        holdTimer.current = null;
        const s = seriesNearest(i, pt.y);
        if (!s || !press.current) return;
        press.current.held = true;
        navigator.vibrate?.(15);
        onToggleExclude(s.key, s.points[i].bucket);
      }, LONG_PRESS_MS);
    }
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    // A mouse highlights on hover alone; a finger or pen only while pressed.
    if (e.pointerType !== "mouse" && !press.current) return;
    if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > LONG_PRESS_SLOP) cancelHold();
    const i = indexAt(e);
    if (i === hover) return;
    if (press.current) press.current.moved = true;
    select(i);
  };

  const onPointerUp = () => {
    cancelHold();
    if (press.current?.startedOnActive && !press.current.moved && !press.current.held) select(null);
    press.current = null;
  };

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      style={{
        width: "100%",
        height,
        display: "block",
        cursor: "pointer",
        // Horizontal drags scrub the chart; vertical drags still scroll the
        // page. This also disables double-tap zoom on the chart.
        touchAction: "pan-y",
        // No text selection, long-press callout, or tap flash from the axis labels.
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
        WebkitTapHighlightColor: "transparent",
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      // Fired when the browser takes over the gesture, e.g. a vertical scroll.
      // The highlighted point stays, same as lifting the finger.
      onPointerCancel={() => {
        cancelHold();
        press.current = null;
      }}
      // Android fires a context menu on long press; the hold is ours.
      onContextMenu={(e) => e.preventDefault()}
      // Only a mouse clears on leave; on a phone the last touched point stays
      // shown after the finger lifts, so its values can be read.
      onPointerLeave={(e) => e.pointerType === "mouse" && !press.current && select(null)}
    >
      <line x1={PAD_X} y1={PAD_TOP + plotH} x2={width - PAD_X} y2={PAD_TOP + plotH} stroke="rgba(0,0,0,.18)" strokeWidth={1.5} />

      {hover !== null && (
        <line x1={xAt(hover)} y1={PAD_TOP} x2={xAt(hover)} y2={PAD_TOP + plotH} stroke="rgba(0,0,0,.28)" strokeWidth={1.5} strokeDasharray="3 3" />
      )}

      {series.map((s) => {
        const avg = seriesAverage(s.key, s.points, excluded);
        if (avg === null) return null;
        return (
          <line
            key={`${s.key}-avg`}
            x1={PAD_X}
            y1={yAt(avg)}
            x2={width - PAD_X}
            y2={yAt(avg)}
            stroke={s.color}
            strokeWidth={1.5}
            strokeDasharray="6 4"
            opacity={0.85}
          />
        );
      })}

      {series.map((s) => {
        // Excluded points are skipped, so the line runs straight from the
        // previous kept point to the next one; x positions don't shift.
        const d = s.points
          .map((p, i) => ({ p, i }))
          .filter(({ p }) => !excluded.has(exclusionKey(s.key, p.bucket)))
          .map(({ p, i }, n) => `${n === 0 ? "M" : "L"} ${xAt(i).toFixed(2)} ${yAt(p.total).toFixed(2)}`)
          .join(" ");
        return <path key={s.key} d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />;
      })}

      {series.map((s) =>
        s.points.map((p, i) => {
          const isActive = hover === i;
          const isExcluded = excluded.has(exclusionKey(s.key, p.bucket));
          // Excluded points are always marked, even on dense charts, so they can be found and restored.
          if (dense && !isActive && !isExcluded) return null;
          return (
            <circle
              key={`${s.key}-${p.bucket}`}
              cx={xAt(i)}
              cy={yAt(p.total)}
              r={isActive ? 5.5 : 3}
              fill={s.color}
              stroke="#000"
              strokeWidth={isActive ? 2.5 : 1.5}
              opacity={isExcluded ? 0.25 : 1}
              style={{ pointerEvents: "none" }}
            />
          );
        })
      )}

      {points.map((p, i) =>
        i % labelEvery === 0 ? (
          <text
            key={p.bucket}
            x={xAt(i)}
            y={height - 6}
            textAnchor="middle"
            style={{
              font: `700 9px 'Space Mono', monospace`,
              letterSpacing: ".06em",
              fill: hover === i ? "#000" : "rgba(0,0,0,.45)",
            }}
          >
            {bucketLabel(p.bucket, granularity).toUpperCase()}
          </text>
        ) : null
      )}
    </svg>
  );
}
