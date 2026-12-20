import { useMemo, useRef, useState } from "react";
import type { SeriesPoint } from "../api/types";

const W = 660;
const H = 250;
const PAD = { top: 24, right: 4, bottom: 26, left: 32 };

function niceMax(v: number): number {
  if (v <= 5) return 5;
  const pow = 10 ** Math.floor(Math.log10(v / 4));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow >= v / 4)! * pow;
  return Math.ceil(v / step) * step;
}

/**
 * Event throughput in 15-minute buckets. Bars are split into accepted vs rejected-signature;
 * the dotted line is the EWMA baseline the anomaly detector compares against, and flagged buckets get a marker.
 */
export function ThroughputChart({ series }: { series: SeriesPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const max = useMemo(() => niceMax(Math.max(1, ...series.map((s) => Math.max(s.total, s.expected)))), [series]);
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const bw = innerW / Math.max(1, series.length);
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const x = (i: number) => PAD.left + i * bw;

  const baseline = series.map((s, i) => `${i === 0 ? "M" : "L"}${(x(i) + bw / 2).toFixed(1)},${y(s.expected).toFixed(1)}`).join(" ");
  const ticks = [0, max / 2, max];
  const hourMarks = series
    .map((s, i) => ({ i, d: new Date(s.t) }))
    .filter(({ d }) => d.getMinutes() === 0 && d.getHours() % 4 === 0);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.floor((px - PAD.left) / bw);
    setHover(i >= 0 && i < series.length ? i : null);
  };

  const hp = hover !== null ? series[hover] : undefined;
  const tipLeft = hover !== null ? ((x(hover) + bw / 2) / W) * 100 : 0;
  const tipTop = hp ? (y(Math.max(hp.total, hp.expected)) / H) * 100 : 0;

  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label="Events received per 15 minutes over the last 24 hours">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray={t === 0 ? undefined : "2 4"} />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" fontSize="10.5" fill="var(--text-3)" fontFamily="var(--font-mono)">
              {Math.round(t)}
            </text>
          </g>
        ))}
        {series.map((s, i) => {
          const accepted = s.total - s.rejected;
          const dim = hover !== null && hover !== i ? 0.45 : 1;
          const gap = Math.min(2, bw * 0.25);
          return (
            <g key={s.t} className="bar" opacity={dim}>
              <rect x={x(i) + gap / 2} width={bw - gap} y={y(accepted)} height={Math.max(0, y(0) - y(accepted))} rx={1.5} fill={s.anomaly ? "var(--caution)" : "#8d929a"} />
              {s.rejected > 0 && (
                <rect x={x(i) + gap / 2} width={bw - gap} y={y(s.total)} height={Math.max(1.5, y(accepted) - y(s.total))} rx={1.5} fill="var(--stop)" />
              )}
              {s.anomaly && (
                <path d={`M${x(i) + bw / 2 - 4},${y(s.total) - 12} h8 l-4,6 z`} fill="var(--caution)" />
              )}
            </g>
          );
        })}
        <path d={baseline} fill="none" stroke="var(--info)" strokeWidth="1.4" strokeDasharray="1 3.5" strokeLinecap="round" opacity="0.9" />
        {hourMarks.map(({ i, d }) => (
          <text key={i} x={x(i)} y={H - 6} fontSize="10.5" fill="var(--text-3)" fontFamily="var(--font-mono)">
            {String(d.getHours()).padStart(2, "0")}:00
          </text>
        ))}
        {hover !== null && <line x1={x(hover) + bw / 2} x2={x(hover) + bw / 2} y1={PAD.top} y2={y(0)} stroke="var(--line-strong)" />}
      </svg>
      {hp && (
        <div className="chart-tip" style={{ left: `${tipLeft}%`, top: `calc(${tipTop}% - 10px)` }}>
          <div className="faint">
            {new Date(hp.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}–
            {new Date(hp.t + 15 * 60_000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}
          </div>
          <div>
            {hp.total} events{hp.rejected ? <span style={{ color: "var(--stop)" }}> · {hp.rejected} rejected</span> : null}
          </div>
          <div style={{ color: "var(--info)" }}>baseline {hp.expected.toFixed(1)}</div>
          {hp.anomaly && <div style={{ color: "var(--caution)" }}>▲ anomalous volume</div>}
        </div>
      )}
    </div>
  );
}

export function Sparkline({ values, tone = "#8d929a" }: { values: number[]; tone?: string }) {
  const max = Math.max(1, ...values);
  const w = 200;
  const h = 34;
  const step = w / Math.max(1, values.length - 1);
  const d = values.map((v, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(" ");
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <path d={`${d} L${w},${h} L0,${h} Z`} fill={tone} opacity="0.08" />
      <path d={d} fill="none" stroke={tone} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
