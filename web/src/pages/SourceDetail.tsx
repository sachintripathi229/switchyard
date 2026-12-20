import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { Destination, EventSummary, Source } from "../api/types";
import { DestinationForm } from "../components/DestinationForm";
import { IconArrowLeft, IconBolt, IconEdit, IconKey, IconPlus, IconSend, IconTrash } from "../components/icons";
import { PageHead } from "../components/Layout";
import { SourceForm } from "../components/SourceForm";
import { Button, ConfirmModal, CopyField, Empty, ErrorState, Pill, Skeleton, Toggle, useToast } from "../components/ui";
import { YardMap } from "../components/YardMap";
import { useNow } from "../hooks/live";
import { duration, relTime, verificationLabel } from "../lib/format";

interface Detail {
  source: Source;
  destinations: Destination[];
}

function curlExample(s: Source) {
  const body = '{"type":"order.created","id":"ord_123"}';
  if (s.verification === "none") {
    return `curl -X POST '${s.ingest_url}' \\\n  -H 'content-type: application/json' \\\n  -d '${body}'`;
  }
  if (s.verification === "hmac_sha256" || s.verification === "github") {
    const header = s.verification === "github" ? "x-hub-signature-256" : (s.signature_header ?? "x-signature");
    return `BODY='${body}'\nSIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')\ncurl -X POST '${s.ingest_url}' \\\n  -H 'content-type: application/json' \\\n  -H "${header}: sha256=$SIG" \\\n  -d "$BODY"`;
  }
  return `# ${verificationLabel[s.verification]} signatures are easiest to produce with the provider's SDK.\n# Use "Send test event" above to push a correctly signed sample through this endpoint.`;
}

export function SourceDetail() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const now = useNow(1000);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [destForm, setDestForm] = useState<{ open: boolean; dest?: Destination }>({ open: false });
  const [removing, setRemoving] = useState<Destination | null>(null);

  const q = useQuery({ queryKey: ["source", id], queryFn: () => api.get<Detail>(`/api/sources/${id}`) });
  const cfg = useQuery({ queryKey: ["config"], queryFn: () => api.get<{ sink_base_url: string; sink_enabled: boolean }>("/api/config"), staleTime: Infinity });
  const recent = useQuery({
    queryKey: ["events", "source", id],
    queryFn: () => api.get<{ events: EventSummary[] }>(`/api/events?source_id=${id}&limit=6`),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["source", id] });
    void qc.invalidateQueries({ queryKey: ["metrics"] });
  };

  const test = useMutation({
    mutationFn: (opts: { count: number; unsigned?: boolean }) =>
      api.post<{ results: Array<{ status: number; error?: string; deliveries?: number }> }>(`/api/sources/${id}/test-event`, opts),
    onSuccess: (r, opts) => {
      const accepted = r.results.filter((x) => x.status === 202).length;
      if (opts.unsigned) toast.info(`Unsigned request rejected (${r.results[0]?.status}): ${r.results[0]?.error ?? "ok"}`);
      else toast.ok(`${accepted}/${r.results.length} test event${r.results.length > 1 ? "s" : ""} accepted`);
    },
    onError: (e) => toast.error(e),
  });

  const rotate = useMutation({
    mutationFn: () => api.post(`/api/sources/${id}/rotate-secret`),
    onSuccess: () => {
      refresh();
      toast.ok("Signing secret rotated — update it at your provider");
    },
    onError: (e) => toast.error(e),
  });

  const del = useMutation({
    mutationFn: () => api.del(`/api/sources/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sources"] });
      void qc.invalidateQueries({ queryKey: ["metrics"] });
      toast.ok("Source deleted");
      navigate("/sources");
    },
    onError: (e) => toast.error(e),
  });

  const patchDest = useMutation({
    mutationFn: ({ d, body }: { d: Destination; body: Record<string, unknown> }) => api.patch(`/api/destinations/${d.id}`, body),
    onSuccess: refresh,
    onError: (e) => toast.error(e),
  });
  const resetCircuit = useMutation({
    mutationFn: (d: Destination) => api.post(`/api/destinations/${d.id}/reset-circuit`),
    onSuccess: () => {
      refresh();
      toast.ok("Circuit closed — queued deliveries will resume");
    },
    onError: (e) => toast.error(e),
  });
  const removeDest = useMutation({
    mutationFn: (d: Destination) => api.del(`/api/destinations/${d.id}`),
    onSuccess: () => {
      refresh();
      setRemoving(null);
      toast.ok("Destination removed");
    },
    onError: (e) => toast.error(e),
  });

  if (q.error) {
    return (
      <>
        <Link to="/sources" className="row muted" style={{ marginBottom: 16, fontSize: 13 }}><IconArrowLeft /> Sources</Link>
        {q.error instanceof ApiError && q.error.status === 404 ? (
          <div className="card"><Empty title="Source not found">It may have been deleted.</Empty></div>
        ) : (
          <ErrorState error={q.error} retry={() => q.refetch()} />
        )}
      </>
    );
  }

  const data = q.data;
  const s = data?.source;

  return (
    <>
      <Link to="/sources" className="row muted" style={{ marginBottom: 14, fontSize: 13, width: "fit-content" }}>
        <IconArrowLeft size={14} /> Sources
      </Link>
      {!s || !data ? (
        <div className="stack">
          <Skeleton h={30} w={260} />
          <Skeleton h={180} />
          <Skeleton h={220} />
        </div>
      ) : (
        <>
          <PageHead eyebrow={verificationLabel[s.verification]} title={s.name}>
            <Button onClick={() => setEditing(true)}><IconEdit /> Edit</Button>
            <Button variant="danger" onClick={() => setDeleting(true)}><IconTrash /> Delete</Button>
          </PageHead>

          <div className="stack">
            <div className="split">
              <section className="card card-pad stack">
                <div className="row">
                  <h2 className="section-title">Endpoint</h2>
                  <span className="spacer" />
                  <span className="faint" style={{ fontSize: 12.5 }}>{s.rate_limit_per_min}/min limit</span>
                </div>
                <div className="field">
                  <span className="label">Ingest URL</span>
                  <CopyField value={s.ingest_url} />
                </div>
                {s.signing_secret && (
                  <div className="field">
                    <div className="row">
                      <span className="label">Signing secret</span>
                      <span className="spacer" />
                      <Button size="sm" variant="ghost" loading={rotate.isPending} onClick={() => rotate.mutate()}>
                        <IconKey size={14} /> Rotate
                      </Button>
                    </div>
                    <CopyField value={s.signing_secret} secret />
                  </div>
                )}
                <div className="row wrap" style={{ gap: 16, fontSize: 13 }}>
                  <span className="muted">Idempotency: <span className="mono" style={{ color: "var(--text)" }}>{s.idempotency_header ?? "off"}</span></span>
                  {s.signature_header && <span className="muted">Header: <span className="mono" style={{ color: "var(--text)" }}>{s.signature_header}</span></span>}
                </div>
                <details>
                  <summary className="muted" style={{ cursor: "pointer", fontSize: 13 }}>Send from the command line</summary>
                  <pre className="code" style={{ marginTop: 10 }}>{curlExample(s)}</pre>
                </details>
              </section>

              <section className="card card-pad stack">
                <h2 className="section-title">Try it</h2>
                <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
                  Push correctly signed sample payloads through the public endpoint — verification, filters, retries and delivery all run for real.
                </p>
                <div className="row wrap">
                  <Button variant="primary" loading={test.isPending && test.variables?.count === 1 && !test.variables?.unsigned} onClick={() => test.mutate({ count: 1 })}>
                    <IconSend /> Send test event
                  </Button>
                  <Button loading={test.isPending && test.variables?.count === 10} onClick={() => test.mutate({ count: 10 })}>
                    <IconBolt /> Burst ×10
                  </Button>
                </div>
                {s.verification !== "none" && (
                  <Button variant="ghost" size="sm" style={{ justifySelf: "start" }} onClick={() => test.mutate({ count: 1, unsigned: true })}>
                    Send an unsigned request (should be rejected)
                  </Button>
                )}
              </section>
            </div>

            <section className="card">
              <div className="card-head">
                <div>
                  <h2 className="section-title">Routing</h2>
                  <div className="faint" style={{ fontSize: 12.5 }}>Each verified event is fanned out to every destination whose filters match</div>
                </div>
                <Button variant="primary" size="sm" onClick={() => setDestForm({ open: true })}>
                  <IconPlus size={14} /> Add destination
                </Button>
              </div>
              <div className="card-pad" style={{ borderBottom: "1px solid var(--line)", overflowX: "auto" }}>
                <div style={{ minWidth: 560 }}>
                  <YardMap sourceName={s.name} destinations={data.destinations} />
                </div>
              </div>
              {data.destinations.length === 0 ? (
                <Empty title="No destinations yet" action={<Button variant="primary" onClick={() => setDestForm({ open: true })}><IconPlus /> Add destination</Button>}>
                  Events are still verified and stored. Add a destination to start forwarding them.
                </Empty>
              ) : (
                data.destinations.map((d) => {
                  const open = d.circuit_open_until && d.circuit_open_until > now;
                  return (
                    <div className="dest-row" key={d.id}>
                      <Toggle checked={d.enabled} label={`${d.enabled ? "Pause" : "Resume"} ${d.name}`} onChange={(v) => patchDest.mutate({ d, body: { enabled: v } })} />
                      <div style={{ minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 8 }}>
                          <strong style={{ fontWeight: 500 }}>{d.name}</strong>
                          {!d.enabled && <Pill tone="off">Paused — events queue up</Pill>}
                          {open && <Pill tone="stop">Circuit open · {duration(d.circuit_open_until! - now)}</Pill>}
                          {!open && d.consecutive_failures > 0 && d.enabled && <Pill tone="caution">{d.consecutive_failures} consecutive failures</Pill>}
                          {d.filter.map((r, i) => (
                            <span className="chip" key={i}>{r.path} {r.op}{r.value !== undefined ? ` ${Array.isArray(r.value) ? r.value.join("|") : r.value}` : ""}</span>
                          ))}
                        </div>
                        <div className="faint mono truncate" style={{ fontSize: 11.5, marginTop: 4 }}>{d.url}</div>
                        <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>
                          {d.max_attempts} attempts · {d.timeout_ms / 1000}s timeout
                          {d.stats ? ` · 24h: ${d.stats.succeeded} delivered, ${d.stats.dead} failed, ${d.stats.filtered} filtered, ${d.stats.backlog} queued` : ""}
                        </div>
                      </div>
                      <div className="row" style={{ gap: 4 }}>
                        {(open || d.consecutive_failures > 0) && (
                          <Button size="sm" loading={resetCircuit.isPending && resetCircuit.variables?.id === d.id} onClick={() => resetCircuit.mutate(d)}>
                            Reset circuit
                          </Button>
                        )}
                        <Button size="sm" icon variant="ghost" aria-label={`Edit ${d.name}`} onClick={() => setDestForm({ open: true, dest: d })}><IconEdit /></Button>
                        <Button size="sm" icon variant="ghost" aria-label={`Delete ${d.name}`} onClick={() => setRemoving(d)}><IconTrash /></Button>
                      </div>
                    </div>
                  );
                })
              )}
            </section>

            <section className="card">
              <div className="card-head">
                <h2 className="section-title">Recent events</h2>
                <Link to={`/events?source=${s.id}`}><Button size="sm" variant="ghost">View all →</Button></Link>
              </div>
              {recent.isLoading ? (
                <div className="card-pad"><Skeleton h={80} /></div>
              ) : !recent.data?.events.length ? (
                <Empty title="Nothing received yet">Send a test event, or point a provider at the ingest URL.</Empty>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <tbody>
                      {recent.data.events.map((e) => (
                        <tr key={e.id} className="clickable" onClick={() => navigate(`/events/${e.id}`)}>
                          <td className="mono" style={{ fontSize: 12.5 }}>{e.event_type ?? "—"}</td>
                          <td>{e.verified ? <Pill tone="go" plain>verified</Pill> : <Pill tone="stop" plain>rejected</Pill>}</td>
                          <td className="faint" style={{ textAlign: "right", fontSize: 12.5 }}>{relTime(e.received_at, now)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <SourceForm open={editing} onClose={() => setEditing(false)} source={s} />
          <DestinationForm
            open={destForm.open}
            onClose={() => setDestForm({ open: false })}
            sourceId={s.id}
            destination={destForm.dest}
            sinkBase={cfg.data?.sink_base_url ?? `${window.location.origin}/sink`}
          />
          <ConfirmModal
            open={deleting}
            title={`Delete “${s.name}”?`}
            body="Its endpoint stops accepting requests immediately, and all of its events, destinations and delivery history are permanently removed."
            onConfirm={() => del.mutate()}
            onClose={() => setDeleting(false)}
            loading={del.isPending}
          />
          <ConfirmModal
            open={!!removing}
            title={`Remove “${removing?.name}”?`}
            body="Pending deliveries to this destination are cancelled and its delivery history is removed."
            confirmLabel="Remove"
            onConfirm={() => removing && removeDest.mutate(removing)}
            onClose={() => setRemoving(null)}
            loading={removeDest.isPending}
          />
        </>
      )}
    </>
  );
}
