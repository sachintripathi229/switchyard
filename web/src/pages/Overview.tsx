import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import type { DestinationHealth, Overview } from "../api/types";
import { PageHead } from "../components/Layout";
import { LiveFeed } from "../components/LiveFeed";
import { ThroughputChart } from "../components/ThroughputChart";
import { Button, Empty, ErrorState, Pill, Skeleton } from "../components/ui";
import { useNow } from "../hooks/live";
import { duration, num, pct } from "../lib/format";

function Kpi({ label, value, unit, foot, tone }: { label: string; value: string; unit?: string; foot: React.ReactNode; tone?: string }) {
  return (
    <div className="kpi">
      <div className="label">{label}</div>
      <div className="kpi-value" style={tone ? { color: tone } : undefined}>
        {value}
        {unit && <small>{unit}</small>}
      </div>
      <div className="kpi-foot">{foot}</div>
    </div>
  );
}

function CircuitPill({ d, now }: { d: DestinationHealth; now: number }) {
  if (!d.enabled) return <Pill tone="off">Paused</Pill>;
  if (d.circuit === "open")
    return <Pill tone="stop">Circuit open · {duration(Math.max(0, (d.circuit_open_until ?? now) - now))}</Pill>;
  if (d.circuit === "degraded") return <Pill tone="caution">{d.consecutive_failures} failing</Pill>;
  return <Pill tone="go">Healthy</Pill>;
}

export function OverviewPage() {
  const q = useQuery({ queryKey: ["metrics"], queryFn: () => api.get<Overview>("/api/metrics/overview"), refetchInterval: 30_000 });
  const now = useNow(1000);
  const m = q.data;

  return (
    <>
      <PageHead eyebrow="Last 24 hours" title="Yard overview">
        <Link to="/sources">
          <Button>Manage sources</Button>
        </Link>
      </PageHead>

      {q.error && <ErrorState error={q.error} retry={() => q.refetch()} />}

      <div className="stack">
        <div className="kpis">
          {!m ? (
            Array.from({ length: 4 }, (_, i) => (
              <div className="kpi" key={i}>
                <Skeleton h={11} w={90} />
                <Skeleton h={30} w={120} />
                <Skeleton h={12} w={150} />
              </div>
            ))
          ) : (
            <>
              <Kpi
                label="Events received"
                value={num(m.events.total)}
                foot={
                  <>
                    {m.events.rejected > 0 ? <span style={{ color: "var(--stop)" }}>{num(m.events.rejected)} rejected signatures</span> : "All signatures valid"}
                  </>
                }
              />
              <Kpi
                label="Delivery success"
                value={m.deliveries.success_rate === null ? "—" : (m.deliveries.success_rate * 100).toFixed(2)}
                unit={m.deliveries.success_rate === null ? undefined : "%"}
                tone={m.deliveries.success_rate !== null && m.deliveries.success_rate < 0.95 ? "var(--caution)" : undefined}
                foot={`${num(m.deliveries.succeeded)} delivered · ${num(m.deliveries.attempts)} attempts`}
              />
              <Kpi
                label="Latency p95"
                value={m.latency_ms.p95 === null ? "—" : String(m.latency_ms.p95)}
                unit={m.latency_ms.p95 === null ? undefined : "ms"}
                foot={m.latency_ms.p50 === null ? "No successful attempts yet" : `p50 ${m.latency_ms.p50} ms · p99 ${m.latency_ms.p99} ms`}
              />
              <Kpi
                label="Dead letters"
                value={num(m.deliveries.dead_total)}
                tone={m.deliveries.dead_total > 0 ? "var(--stop)" : undefined}
                foot={
                  m.deliveries.dead_total > 0 ? (
                    <Link to="/dead-letters" style={{ textDecoration: "underline" }}>
                      Review and retry →
                    </Link>
                  ) : m.deliveries.backlog > 0 ? (
                    `${m.deliveries.backlog} queued for retry`
                  ) : (
                    "Queue is clear"
                  )
                }
              />
            </>
          )}
        </div>

        <div className="split">
          <section className="card">
            <div className="card-head">
              <div>
                <h2 className="section-title">Throughput</h2>
                <div className="faint" style={{ fontSize: 12.5 }}>
                  Events per 15 minutes, with EWMA anomaly detection
                </div>
              </div>
              {m && m.events.anomalies > 0 && <Pill tone="caution">{m.events.anomalies} anomal{m.events.anomalies === 1 ? "y" : "ies"}</Pill>}
            </div>
            <div className="card-pad">
              {!m ? <Skeleton h={190} /> : m.events.total === 0 ? (
                <Empty title="No traffic yet">Point a webhook provider at one of your source URLs, or send a test event.</Empty>
              ) : (
                <ThroughputChart series={m.series} />
              )}
              <div className="legend" style={{ marginTop: 12 }}>
                <span><i style={{ background: "#8d929a" }} />Accepted</span>
                <span><i style={{ background: "var(--stop)" }} />Rejected signature</span>
                <span><i style={{ background: "var(--caution)" }} />Anomalous bucket</span>
                <span><i style={{ background: "var(--info)", height: 2, verticalAlign: 3 }} />Expected (EWMA)</span>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <h2 className="section-title">Live activity</h2>
              <span className="faint mono" style={{ fontSize: 11.5 }}>SSE</span>
            </div>
            <LiveFeed />
          </section>
        </div>

        <section className="card">
          <div className="card-head">
            <h2 className="section-title">Destination health</h2>
            <span className="faint" style={{ fontSize: 12.5 }}>Circuit breakers pause failing endpoints automatically</span>
          </div>
          {!m ? (
            <div className="card-pad stack">
              <Skeleton h={18} />
              <Skeleton h={18} />
            </div>
          ) : m.destinations.length === 0 ? (
            <Empty title="No destinations yet" action={<Link to="/sources"><Button variant="primary">Add a destination</Button></Link>}>
              Destinations are the endpoints Switchyard forwards events to.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Destination</th>
                    <th className="hide-sm">Source</th>
                    <th>State</th>
                    <th style={{ textAlign: "right" }}>Success</th>
                    <th style={{ textAlign: "right" }} className="hide-sm">Queued</th>
                  </tr>
                </thead>
                <tbody>
                  {m.destinations.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <Link to={`/sources/${d.source_id}`} style={{ fontWeight: 500 }}>{d.name}</Link>
                        <div className="faint mono truncate" style={{ fontSize: 11.5, maxWidth: 320 }}>{d.url}</div>
                      </td>
                      <td className="hide-sm muted">{d.source_name}</td>
                      <td><CircuitPill d={d} now={now} /></td>
                      <td className="mono tabular" style={{ textAlign: "right", color: d.success_rate !== null && d.success_rate < 0.95 ? "var(--caution)" : undefined }}>
                        {pct(d.success_rate)}
                      </td>
                      <td className="mono tabular hide-sm" style={{ textAlign: "right" }}>{d.backlog}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
