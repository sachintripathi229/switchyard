import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Source } from "../api/types";
import { IconPlus, IconSources } from "../components/icons";
import { PageHead } from "../components/Layout";
import { SourceForm } from "../components/SourceForm";
import { Button, Empty, ErrorState, Skeleton } from "../components/ui";
import { useNow } from "../hooks/live";
import { num, relTime, verificationLabel } from "../lib/format";

export function Sources() {
  const q = useQuery({ queryKey: ["sources"], queryFn: () => api.get<{ sources: Source[] }>("/api/sources") });
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const now = useNow(10_000);

  return (
    <>
      <PageHead eyebrow="Inbound" title="Sources">
        <Button variant="primary" onClick={() => setCreating(true)}>
          <IconPlus /> New source
        </Button>
      </PageHead>
      {q.error && <ErrorState error={q.error} retry={() => q.refetch()} />}
      {q.isLoading ? (
        <div className="sources-grid">
          {[0, 1, 2].map((i) => (
            <div className="card source-card" key={i}>
              <Skeleton h={18} w="60%" />
              <Skeleton h={12} w="40%" />
              <Skeleton h={38} />
            </div>
          ))}
        </div>
      ) : q.data && q.data.sources.length === 0 ? (
        <div className="card">
          <Empty
            icon={<IconSources size={28} />}
            title="Create your first source"
            action={<Button variant="primary" onClick={() => setCreating(true)}><IconPlus /> New source</Button>}
          >
            Each source gets a unique URL. Paste it into GitHub, Stripe or any webhook provider and Switchyard takes it from there.
          </Empty>
        </div>
      ) : (
        <div className="sources-grid">
          {q.data?.sources.map((s) => (
            <Link to={`/sources/${s.id}`} key={s.id} className="card source-card">
              <div className="row" style={{ alignItems: "flex-start" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h3 className="truncate" style={{ fontSize: 16 }}>{s.name}</h3>
                  <div className="faint mono truncate" style={{ fontSize: 11.5, marginTop: 4 }}>/in/{s.slug}</div>
                </div>
                <span className="chip">{verificationLabel[s.verification]}</span>
              </div>
              <div className="row" style={{ gap: 24 }}>
                <div>
                  <div className="label">24h events</div>
                  <div className="mono tabular" style={{ fontSize: 20, marginTop: 4 }}>{num(s.events_24h ?? 0)}</div>
                </div>
                <div>
                  <div className="label">Destinations</div>
                  <div className="mono tabular" style={{ fontSize: 20, marginTop: 4 }}>{s.destination_count ?? 0}</div>
                </div>
                <div style={{ marginLeft: "auto", textAlign: "right" }}>
                  <div className="label">Last event</div>
                  <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>{s.last_event_at ? relTime(s.last_event_at, now) : "never"}</div>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
      <SourceForm open={creating} onClose={() => setCreating(false)} onSaved={(s) => navigate(`/sources/${s.id}`)} />
    </>
  );
}
