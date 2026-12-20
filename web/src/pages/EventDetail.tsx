import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { Delivery, EventDetail } from "../api/types";
import { IconArrowLeft, IconReplay } from "../components/icons";
import { PageHead } from "../components/Layout";
import { Button, CopyButton, Empty, ErrorState, HttpCode, JsonView, Pill, Segmented, Skeleton, StatusPill, useToast } from "../components/ui";
import { useNow } from "../hooks/live";
import { bytes, dateTime, duration, relTime } from "../lib/format";

function DeliveryCard({ d, now, onReplay, replaying }: { d: Delivery; now: number; onReplay: () => void; replaying: boolean }) {
  const [open, setOpen] = useState(d.status === "dead" || d.status === "pending");
  return (
    <div style={{ borderBottom: "1px solid var(--line)" }}>
      <div className="row" style={{ padding: "14px 20px", cursor: "pointer" }} onClick={() => setOpen((o) => !o)}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="row wrap" style={{ gap: 8 }}>
            <strong style={{ fontWeight: 500 }}>{d.destination_name}</strong>
            <StatusPill status={d.status} />
            {d.status === "pending" && d.next_attempt_at && (
              <span className="faint" style={{ fontSize: 12.5 }}>next attempt {d.next_attempt_at > now ? `in ${duration(d.next_attempt_at - now)}` : "now"}</span>
            )}
          </div>
          <div className="faint mono truncate" style={{ fontSize: 11.5, marginTop: 3 }}>{d.destination_url}</div>
        </div>
        <span className="mono faint" style={{ fontSize: 12 }}>
          {d.attempts?.length ?? 0} attempt{d.attempts?.length === 1 ? "" : "s"}
        </span>
        {d.status !== "filtered" && (
          <Button
            size="sm"
            loading={replaying}
            onClick={(e) => {
              e.stopPropagation();
              onReplay();
            }}
          >
            <IconReplay size={14} /> Resend
          </Button>
        )}
      </div>
      {open && (
        <div style={{ padding: "0 20px 16px 20px" }}>
          {d.status === "filtered" ? (
            <p className="faint" style={{ margin: 0, fontSize: 13 }}>This destination's filter rules didn't match the event, so it wasn't sent.</p>
          ) : !d.attempts?.length ? (
            <p className="faint" style={{ margin: 0, fontSize: 13 }}>Queued — no attempts yet.</p>
          ) : (
            <ol className="timeline">
              {d.attempts.map((a) => {
                const ok = a.status_code !== null && a.status_code >= 200 && a.status_code < 300;
                return (
                  <li key={a.id}>
                    <span className={`lamp ${ok ? "go" : d.status === "dead" && a.attempt_no === d.attempts!.length ? "stop" : "caution"}`} style={{ animation: "none" }} />
                    <div style={{ minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 8 }}>
                        <span className="mono" style={{ fontSize: 12.5 }}>Attempt {a.attempt_no}</span>
                        <HttpCode code={a.status_code} />
                        <span className="faint mono" style={{ fontSize: 12 }}>{a.duration_ms} ms</span>
                      </div>
                      {a.error && <div style={{ color: "var(--stop)", fontSize: 12.5, marginTop: 2 }}>{a.error}</div>}
                      {a.response_snippet && (
                        <div className="mono faint truncate" style={{ fontSize: 11.5, marginTop: 2, maxWidth: 560 }}>↳ {a.response_snippet}</div>
                      )}
                    </div>
                    <span className="faint mono" style={{ fontSize: 11.5 }}>{dateTime(a.started_at)}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

export function EventDetailPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const now = useNow(1000);
  const [tab, setTab] = useState<"body" | "headers">("body");
  const q = useQuery({ queryKey: ["event", id], queryFn: () => api.get<{ event: EventDetail; deliveries: Delivery[] }>(`/api/events/${id}`) });

  const replay = useMutation({
    mutationFn: (destination_ids?: string[]) => api.post<{ created: number }>(`/api/events/${id}/replay`, destination_ids ? { destination_ids } : {}),
    onSuccess: (r) => {
      toast.ok(`Replay queued to ${r.created} destination${r.created === 1 ? "" : "s"}`);
      void qc.invalidateQueries({ queryKey: ["event", id] });
    },
    onError: (e) => toast.error(e),
  });

  if (q.error)
    return (
      <>
        <Link to="/events" className="row muted" style={{ marginBottom: 16, fontSize: 13 }}><IconArrowLeft size={14} /> Events</Link>
        {q.error instanceof ApiError && q.error.status === 404 ? (
          <div className="card"><Empty title="Event not found">It may belong to a deleted source.</Empty></div>
        ) : (
          <ErrorState error={q.error} retry={() => q.refetch()} />
        )}
      </>
    );

  const e = q.data?.event;
  const deliveries = q.data?.deliveries ?? [];
  return (
    <>
      <Link to="/events" className="row muted" style={{ marginBottom: 14, fontSize: 13, width: "fit-content" }}>
        <IconArrowLeft size={14} /> Events
      </Link>
      {!e ? (
        <div className="stack"><Skeleton h={30} w={300} /><Skeleton h={300} /></div>
      ) : (
        <>
          <PageHead eyebrow={e.source_name} title={e.event_type ?? "Untyped event"}>
            {e.verified && (
              <Button variant="primary" loading={replay.isPending && replay.variables === undefined} onClick={() => replay.mutate(undefined)}>
                <IconReplay /> Replay event
              </Button>
            )}
          </PageHead>

          {!e.verified && (
            <div className="error-box" style={{ marginBottom: 16 }}>
              <div>
                <strong style={{ color: "var(--text)" }}>Signature verification failed</strong>
                <div>{e.verification_error}. This event was stored for inspection but never forwarded.</div>
              </div>
            </div>
          )}

          <div className="split">
            <div className="stack">
              <section className="card">
                <div className="card-head">
                  <Segmented label="Payload view" value={tab} onChange={setTab} options={[{ value: "body", label: "Body" }, { value: "headers", label: `Headers (${Object.keys(e.headers).length})` }]} />
                  <CopyButton value={tab === "body" ? e.body : JSON.stringify(e.headers, null, 2)} label="Copy" />
                </div>
                <div className="card-pad">
                  {tab === "body" ? (
                    <JsonView text={e.body} />
                  ) : (
                    <div className="kv">
                      {Object.entries(e.headers).sort().map(([k, v]) => (
                        <div key={k} style={{ display: "contents" }}>
                          <div>{k}</div>
                          <div>{v}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>

            <div className="stack">
              <section className="card card-pad">
                <div className="kv">
                  <div>Event ID</div><div className="row" style={{ gap: 4 }}>{e.id}</div>
                  <div>Received</div><div>{dateTime(e.received_at)} · {relTime(e.received_at, now)}</div>
                  <div>Signature</div><div>{e.verified ? <Pill tone="go" plain>verified</Pill> : <Pill tone="stop" plain>rejected</Pill>}</div>
                  <div>Method</div><div>{e.method}</div>
                  <div>Content type</div><div>{e.content_type ?? "—"}</div>
                  <div>Size</div><div>{bytes(e.size_bytes)}</div>
                  <div>Source IP</div><div>{e.source_ip ?? "—"}</div>
                  <div>Idempotency key</div><div>{e.idempotency_key ?? "—"}</div>
                </div>
              </section>
            </div>
          </div>

          <section className="card" style={{ marginTop: 16 }}>
            <div className="card-head">
              <div>
                <h2 className="section-title">Deliveries</h2>
                <div className="faint" style={{ fontSize: 12.5 }}>Each attempt is signed with Standard Webhooks headers; the receiver deduplicates on webhook-id</div>
              </div>
            </div>
            {deliveries.length === 0 ? (
              <Empty title={e.verified ? "No destinations" : "Not routed"}>
                {e.verified ? "This source had no destinations when the event arrived." : "Rejected events are never delivered."}
              </Empty>
            ) : (
              deliveries.map((d) => (
                <DeliveryCard
                  key={d.id}
                  d={d}
                  now={now}
                  replaying={replay.isPending && replay.variables?.[0] === d.destination_id}
                  onReplay={() => replay.mutate([d.destination_id])}
                />
              ))
            )}
          </section>
        </>
      )}
    </>
  );
}
