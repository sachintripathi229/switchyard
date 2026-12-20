import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { EventSummary, Source } from "../api/types";
import { IconEvents, IconSearch } from "../components/icons";
import { PageHead } from "../components/Layout";
import { Button, Empty, ErrorState, Pill, Segmented, Skeleton } from "../components/ui";
import { useNow } from "../hooks/live";
import { bytes, clock, relTime } from "../lib/format";

type StatusFilter = "all" | "delivered" | "pending" | "failing" | "rejected";

function Outcome({ e }: { e: EventSummary }) {
  if (!e.verified) return <Pill tone="stop">Rejected</Pill>;
  const d = e.deliveries;
  if (!d) return null;
  if (d.dead > 0) return <Pill tone="stop">{d.dead} failed</Pill>;
  if (d.pending > 0) return <Pill tone="caution">{d.pending} retrying</Pill>;
  if (d.succeeded > 0) return <Pill tone="go">Delivered ×{d.succeeded}</Pill>;
  if (d.filtered > 0) return <Pill tone="off">Filtered out</Pill>;
  return <Pill tone="off">Stored</Pill>;
}

export function Events() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const now = useNow(5000);
  const status = (params.get("status") as StatusFilter) ?? "all";
  const sourceId = params.get("source") ?? "";
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [debounced, setDebounced] = useState(search);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v && v !== "all") next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const sources = useQuery({ queryKey: ["sources"], queryFn: () => api.get<{ sources: Source[] }>("/api/sources") });
  const q = useInfiniteQuery({
    queryKey: ["events", "list", status, sourceId, debounced],
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams({ status, limit: "40" });
      if (sourceId) sp.set("source_id", sourceId);
      if (debounced) sp.set("search", debounced);
      if (pageParam) sp.set("cursor", pageParam);
      return api.get<{ events: EventSummary[]; next_cursor: string | null }>(`/api/events?${sp}`);
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  const events = q.data?.pages.flatMap((p) => p.events) ?? [];
  // Highlight rows that arrived after the first render (via the live stream).
  const isNew = (id: string) => seen.current !== null && !seen.current.has(id);
  useEffect(() => {
    if (q.data) seen.current = new Set(events.map((e) => e.id));
  });

  return (
    <>
      <PageHead eyebrow="Inbound log" title="Events" />
      <div className="row wrap" style={{ marginBottom: 16, gap: 10 }}>
        <Segmented<StatusFilter>
          label="Filter by outcome"
          value={status}
          onChange={(v) => setParam("status", v)}
          options={[
            { value: "all", label: "All" },
            { value: "delivered", label: "Delivered" },
            { value: "pending", label: "Retrying" },
            { value: "failing", label: "Failed" },
            { value: "rejected", label: "Rejected" },
          ]}
        />
        <select className="select" style={{ width: 210 }} value={sourceId} onChange={(e) => setParam("source", e.target.value)} aria-label="Filter by source">
          <option value="">All sources</option>
          {sources.data?.sources.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <div style={{ position: "relative", flex: "1 1 220px", maxWidth: 340 }}>
          <IconSearch style={{ position: "absolute", left: 11, top: 10, color: "var(--text-3)" }} />
          <input className="input" style={{ paddingLeft: 34 }} placeholder="Search payloads or paste an event id" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search events" />
        </div>
      </div>

      {q.error && <ErrorState error={q.error} retry={() => q.refetch()} />}
      <section className="card">
        {q.isLoading ? (
          <div className="card-pad stack">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} h={22} />)}</div>
        ) : events.length === 0 ? (
          <Empty icon={<IconEvents size={28} />} title={status === "all" && !debounced && !sourceId ? "No events yet" : "No events match these filters"}>
            {status === "all" && !debounced ? "Events show up here as soon as a provider calls one of your source URLs." : "Try a different filter or search term."}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th className="hide-sm">Source</th>
                  <th>Outcome</th>
                  <th className="hide-sm" style={{ textAlign: "right" }}>Size</th>
                  <th style={{ textAlign: "right" }}>Received</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} className={`clickable ${isNew(e.id) ? "row-enter" : ""}`} onClick={() => navigate(`/events/${e.id}`)}>
                    <td>
                      <div className="mono" style={{ fontSize: 13 }}>{e.event_type ?? <span className="faint">untyped</span>}</div>
                      <div className="faint mono" style={{ fontSize: 11 }}>{e.id}</div>
                    </td>
                    <td className="hide-sm muted">{e.source_name}</td>
                    <td><Outcome e={e} /></td>
                    <td className="hide-sm mono faint tabular" style={{ textAlign: "right", fontSize: 12 }}>{bytes(e.size_bytes)}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <div style={{ fontSize: 13 }}>{relTime(e.received_at, now)}</div>
                      <div className="faint mono" style={{ fontSize: 11 }}>{clock(e.received_at)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {q.hasNextPage && (
        <div style={{ display: "grid", placeItems: "center", marginTop: 16 }}>
          <Button loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Load older events</Button>
        </div>
      )}
    </>
  );
}
