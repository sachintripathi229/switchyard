import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Delivery } from "../api/types";
import { IconCheck, IconReplay } from "../components/icons";
import { PageHead } from "../components/Layout";
import { Button, ConfirmModal, Empty, ErrorState, HttpCode, Skeleton, useToast } from "../components/ui";
import { useNow } from "../hooks/live";
import { relTime } from "../lib/format";

export function DeadLetters() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const now = useNow(10_000);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const q = useQuery({ queryKey: ["deliveries", "dead"], queryFn: () => api.get<{ deliveries: Delivery[] }>("/api/deliveries?status=dead&limit=200") });
  const rows = useMemo(() => q.data?.deliveries ?? [], [q.data]);

  const retry = useMutation({
    mutationFn: (body: { ids: string[] } | { all: true }) => api.post<{ requeued: number }>("/api/deliveries/retry", body),
    onSuccess: (r) => {
      toast.ok(`${r.requeued} deliver${r.requeued === 1 ? "y" : "ies"} back on the queue`);
      setSelected(new Set());
      setConfirmAll(false);
      void qc.invalidateQueries({ queryKey: ["deliveries"] });
      void qc.invalidateQueries({ queryKey: ["metrics"] });
    },
    onError: (e) => toast.error(e),
  });

  const allChecked = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // Group counts by destination so operators can spot a single bad endpoint at a glance.
  const byDest = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const r of rows) m.set(r.destination_id, { name: r.destination_name, n: (m.get(r.destination_id)?.n ?? 0) + 1 });
    return [...m.values()].sort((a, b) => b.n - a.n);
  }, [rows]);

  return (
    <>
      <PageHead eyebrow="Failed deliveries" title="Dead letters">
        {selected.size > 0 && (
          <Button variant="primary" loading={retry.isPending} onClick={() => retry.mutate({ ids: [...selected] })}>
            <IconReplay /> Retry {selected.size} selected
          </Button>
        )}
        <Button disabled={rows.length === 0} onClick={() => setConfirmAll(true)}>Retry all</Button>
      </PageHead>
      <p className="muted" style={{ marginTop: -12, marginBottom: 20, maxWidth: 720 }}>
        Deliveries land here after exhausting their retry budget or receiving a non-retryable response. Nothing is lost — fix the
        receiving endpoint, then requeue with a fresh retry budget.
      </p>
      {byDest.length > 0 && (
        <div className="row wrap" style={{ marginBottom: 16 }}>
          {byDest.map((d) => (
            <span className="chip" key={d.name}>{d.name} · {d.n}</span>
          ))}
        </div>
      )}
      {q.error && <ErrorState error={q.error} retry={() => q.refetch()} />}
      <section className="card">
        {q.isLoading ? (
          <div className="card-pad stack">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} h={22} />)}</div>
        ) : rows.length === 0 ? (
          <Empty icon={<IconCheck size={28} style={{ color: "var(--go)" }} />} title="No dead letters">
            Every delivery either succeeded or is still being retried.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 40 }}>
                    <input className="check" type="checkbox" aria-label="Select all" checked={allChecked} onChange={() => setSelected(allChecked ? new Set() : new Set(rows.map((r) => r.id)))} />
                  </th>
                  <th>Destination</th>
                  <th>Last response</th>
                  <th className="hide-sm">Event</th>
                  <th style={{ textAlign: "right" }}>Failed</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => navigate(`/events/${r.event_id}`)}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input className="check" type="checkbox" aria-label={`Select delivery ${r.id}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    </td>
                    <td>
                      <div style={{ fontWeight: 500 }}>{r.destination_name}</div>
                      <div className="faint" style={{ fontSize: 12 }}>{r.source_name} · {r.attempt_count} attempts</div>
                    </td>
                    <td>
                      <div className="row" style={{ gap: 8 }}>
                        <HttpCode code={r.last_status_code} />
                        <span className="faint truncate" style={{ fontSize: 12.5, maxWidth: 220 }}>{r.last_error}</span>
                      </div>
                    </td>
                    <td className="hide-sm mono" style={{ fontSize: 12.5 }}>{r.event_type ?? r.event_id}</td>
                    <td className="faint" style={{ textAlign: "right", fontSize: 12.5, whiteSpace: "nowrap" }}>{relTime(r.updated_at, now)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <ConfirmModal
        open={confirmAll}
        title={`Retry all ${rows.length} dead letters?`}
        body="They go back on the queue with a fresh retry budget. If a destination's circuit breaker is open, its deliveries wait until it closes."
        confirmLabel="Retry all"
        onConfirm={() => retry.mutate({ all: true })}
        onClose={() => setConfirmAll(false)}
        loading={retry.isPending}
      />
    </>
  );
}
