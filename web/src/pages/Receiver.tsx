import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api/client";
import type { SinkRequest } from "../api/types";
import { IconInbox } from "../components/icons";
import { PageHead } from "../components/Layout";
import { Button, CopyField, Empty, ErrorState, HttpCode, JsonView, Skeleton } from "../components/ui";
import { useNow } from "../hooks/live";
import { relTime } from "../lib/format";

interface SinkResponse {
  enabled: boolean;
  base_url: string;
  requests: SinkRequest[];
}

export function Receiver() {
  const qc = useQueryClient();
  const now = useNow(5000);
  const [selected, setSelected] = useState<number | null>(null);
  const q = useQuery({ queryKey: ["sink"], queryFn: () => api.get<SinkResponse>("/api/sink/requests"), refetchInterval: 5000 });
  const clear = useMutation({
    mutationFn: () => api.del("/api/sink/requests"),
    onSuccess: () => {
      setSelected(null);
      void qc.invalidateQueries({ queryKey: ["sink"] });
    },
  });
  const reqs = q.data?.requests ?? [];
  const current = reqs.find((r) => r.id === selected) ?? reqs[0];

  return (
    <>
      <PageHead eyebrow="Local development" title="Test receiver">
        <Button disabled={reqs.length === 0} loading={clear.isPending} onClick={() => clear.mutate()}>Clear</Button>
      </PageHead>
      <p className="muted" style={{ marginTop: -12, marginBottom: 20, maxWidth: 760 }}>
        A built-in endpoint that stands in for your real services, so the whole pipeline works offline with no third-party
        accounts. Shape its behaviour with query parameters: <span className="mono">?fail=0.3</span> (failure rate),{" "}
        <span className="mono">&amp;status=503</span> (failure status), <span className="mono">&amp;delay=250</span> (latency in ms).
      </p>
      {q.error && <ErrorState error={q.error} retry={() => q.refetch()} />}
      {q.data && !q.data.enabled && (
        <div className="error-box" style={{ marginBottom: 16 }}>The test receiver is disabled on this server (SINK_ENABLED=false).</div>
      )}
      {q.data && (
        <div className="field" style={{ marginBottom: 16, maxWidth: 560 }}>
          <span className="label">Base URL</span>
          <CopyField value={`${q.data.base_url}/my-service?fail=0.2`} />
        </div>
      )}
      {q.isLoading ? (
        <Skeleton h={300} />
      ) : reqs.length === 0 ? (
        <div className="card">
          <Empty icon={<IconInbox size={28} />} title="Nothing received yet">
            Point a destination at the URL above (the destination form has a shortcut), then send a test event from its source. Only
            requests to receiver URLs used by your own destinations are shown.
          </Empty>
        </div>
      ) : (
        <div className="split" style={{ gridTemplateColumns: "minmax(0, 0.9fr) minmax(0, 1.4fr)" }}>
          <section className="card" style={{ maxHeight: 640, overflowY: "auto" }}>
            {reqs.map((r) => (
              <button
                key={r.id}
                onClick={() => setSelected(r.id)}
                className="dest-row"
                style={{
                  width: "100%",
                  textAlign: "left",
                  background: current?.id === r.id ? "var(--surface-2)" : "transparent",
                  border: 0,
                  borderBottom: "1px solid var(--line)",
                  cursor: "pointer",
                  gridTemplateColumns: "auto 1fr auto",
                }}
              >
                <HttpCode code={r.responded} />
                <div style={{ minWidth: 0 }}>
                  <div className="mono truncate" style={{ fontSize: 13 }}>/{r.name}</div>
                  <div className="faint mono truncate" style={{ fontSize: 11 }}>
                    attempt {r.headers["x-switchyard-attempt"] ?? "?"} · {r.delay_ms} ms
                  </div>
                </div>
                <span className="faint" style={{ fontSize: 12 }}>{relTime(r.received_at, now)}</span>
              </button>
            ))}
          </section>
          {current && (
            <section className="card card-pad stack">
              <div className="row wrap">
                <h2 className="section-title mono">{current.method} /sink/{current.name}</h2>
                <span className="spacer" />
                <HttpCode code={current.responded} />
              </div>
              <div className="kv">
                {["webhook-id", "webhook-timestamp", "webhook-signature", "x-switchyard-delivery", "x-switchyard-attempt", "content-type", "user-agent"].map((k) => (
                  <div key={k} style={{ display: "contents" }}>
                    <div>{k}</div>
                    <div>{current.headers[k] ?? "—"}</div>
                  </div>
                ))}
              </div>
              <JsonView text={current.body} />
            </section>
          )}
        </div>
      )}
    </>
  );
}
