import type { Destination } from "../api/types";
import { useLive, useNow } from "../hooks/live";

function toneFor(d: Destination, now: number): string {
  if (!d.enabled) return "var(--off)";
  if (d.circuit_open_until && d.circuit_open_until > now) return "var(--stop)";
  if (d.consecutive_failures > 0) return "var(--caution)";
  return "var(--go)";
}

/**
 * The source drawn as a rail yard: one inbound track, a switch, and a branch per destination.
 * Branch colour is the destination's signal state; branches animate while deliveries are flowing.
 */
export function YardMap({ sourceName, destinations }: { sourceName: string; destinations: Destination[] }) {
  const { activity } = useLive();
  const now = useNow(1000);
  const W = 1040;
  const rowH = 58;
  const H = Math.max(150, destinations.length * rowH + 40);
  const midY = H / 2;
  const sw = 300;
  const endX = W - 330;

  return (
    <svg className="yard" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Routing map for ${sourceName}`}>
      <defs>
        <pattern id="yard-ties" width="12" height="12" patternUnits="userSpaceOnUse">
          <rect width="1.5" height="12" fill="#1c2025" />
        </pattern>
      </defs>
      <rect x="0" y={midY - 6} width={sw} height="12" fill="url(#yard-ties)" />
      <path className="rail" d={`M60 ${midY} H${sw}`} stroke="var(--line-strong)" />
      <path className="flow" d={`M60 ${midY} H${sw}`} stroke="var(--info)" opacity={Object.values(activity).some((t) => now - t < 4000) ? 0.9 : 0} />

      <g transform={`translate(30 ${midY})`}>
        <rect x="-26" y="-20" width="52" height="40" rx="9" fill="var(--surface-2)" stroke="var(--line-strong)" />
        <text textAnchor="middle" y="4" fontSize="10.5" fill="var(--text-2)" letterSpacing="1">IN</text>
      </g>
      <text x="60" y={midY - 16} fontSize="11" fill="var(--text-3)">
        {sourceName.length > 26 ? `${sourceName.slice(0, 25)}…` : sourceName}
      </text>

      {destinations.length === 0 && (
        <text x={sw + 30} y={midY + 4} fontSize="12" fill="var(--text-3)">
          No destinations yet — events are stored but not forwarded.
        </text>
      )}

      {destinations.map((d, i) => {
        const y = destinations.length === 1 ? midY : 20 + rowH / 2 + i * rowH;
        const tone = toneFor(d, now);
        const path = `M${sw} ${midY} C${sw + 110} ${midY} ${sw + 140} ${y} ${sw + 250} ${y} H${endX}`;
        const active = activity[d.id] !== undefined && now - activity[d.id]! < 4000;
        return (
          <g key={d.id}>
            <path className="rail" d={path} stroke="#262a31" strokeWidth="8" />
            <path className="rail" d={path} stroke={tone} opacity={d.enabled ? 0.55 : 0.35} />
            {active && <path className="flow" d={path} stroke={tone} />}
            <g transform={`translate(${endX + 16} ${y})`}>
              <rect x="-8" y="-15" width="16" height="30" rx="5" fill="var(--surface)" stroke="var(--line-strong)" />
              <circle cy="-6" r="3.5" fill={tone === "var(--go)" ? tone : "#3a3f46"} />
              <circle cy="6" r="3.5" fill={tone !== "var(--go)" ? tone : "#3a3f46"} />
            </g>
            <text x={endX + 38} y={y - 3} fontSize="12.5" fill="var(--text)" fontFamily="var(--font-sans)" fontWeight={500}>
              {d.name.length > 24 ? `${d.name.slice(0, 23)}…` : d.name}
            </text>
            <text x={endX + 38} y={y + 13} fontSize="10.5" fill="var(--text-3)">
              {d.filter.length ? `${d.filter.length} filter rule${d.filter.length > 1 ? "s" : ""}` : "all events"}
              {d.stats ? ` · ${d.stats.succeeded} ok · ${d.stats.dead} failed` : ""}
            </text>
          </g>
        );
      })}
      {destinations.length > 0 && (
        <g transform={`translate(${sw} ${midY})`}>
          <rect x="-7" y="-7" width="14" height="14" transform="rotate(45)" fill="var(--surface-3)" stroke="var(--text-2)" strokeWidth="1.2" />
        </g>
      )}
    </svg>
  );
}
