import { Link } from "react-router-dom";
import type { FeedItem } from "../api/types";
import { useLive, useNow } from "../hooks/live";
import { clock, duration, statusLabel, statusTone } from "../lib/format";
import { Empty } from "./ui";

function describe(item: FeedItem) {
  if (item.kind === "event.received") {
    const e = item.data;
    return {
      key: `e-${e.id}`,
      tone: e.verified ? "info" : "stop",
      to: `/events/${e.id}`,
      title: e.verified ? (e.event_type ?? "Event received") : "Signature rejected",
      meta: e.source_name ?? "",
    };
  }
  const d = item.data;
  const tone = statusTone[d.status];
  const extra =
    d.status === "pending" && d.next_attempt_at
      ? `retry in ${duration(Math.max(0, d.next_attempt_at - item.at))}`
      : d.duration_ms !== undefined
        ? duration(d.duration_ms)
        : "";
  return {
    key: `d-${d.id}-${d.attempt_count}-${d.status}`,
    tone,
    to: `/events/${d.event_id}`,
    title: `${statusLabel[d.status]} → ${d.destination_name ?? "destination"}`,
    meta: [d.last_status_code ? `HTTP ${d.last_status_code}` : d.last_error, extra].filter(Boolean).join(" · "),
  };
}

export function LiveFeed({ limit = 40 }: { limit?: number }) {
  const { items, status } = useLive();
  useNow(1000);
  if (items.length === 0)
    return (
      <Empty title={status === "live" ? "Listening for traffic" : "Connecting to the live stream"}>
        New events and delivery attempts appear here the moment they happen. Send a test event from any source to see it.
      </Empty>
    );
  return (
    <div className="feed" aria-live="polite">
      {items.slice(0, limit).map((item) => {
        const d = describe(item);
        return (
          <Link key={d.key} to={d.to} className="feed-item" style={{ color: "inherit" }}>
            <span className={`lamp ${d.tone === "info" ? "" : d.tone}`} style={d.tone === "info" ? { background: "var(--info)" } : undefined} />
            <div style={{ minWidth: 0 }}>
              <div className="truncate" style={{ fontSize: 13.5 }}>
                {d.title}
              </div>
              <div className="truncate faint" style={{ fontSize: 12 }}>
                {d.meta}
              </div>
            </div>
            <span className="mono faint" style={{ fontSize: 11.5 }}>
              {clock(item.at)}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
