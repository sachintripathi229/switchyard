import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { FeedItem } from "../api/types";

type Status = "connecting" | "live" | "offline";

interface LiveState {
  status: Status;
  items: FeedItem[];
  /** destination id -> timestamp of the last delivery update, used to animate the yard map */
  activity: Record<string, number>;
}

const LiveContext = createContext<LiveState>({ status: "connecting", items: [], activity: {} });

const MAX_ITEMS = 60;

/**
 * Subscribes to the server's SSE stream once for the whole app, keeps a short ring buffer for the
 * live feed, and invalidates cached queries (debounced) so every page reflects new traffic.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>("connecting");
  const [items, setItems] = useState<FeedItem[]>([]);
  const [activity, setActivity] = useState<Record<string, number>>({});
  const pending = useRef<Set<string>>(new Set());
  const timer = useRef<number | null>(null);

  useEffect(() => {
    const es = new EventSource("/api/stream", { withCredentials: true });
    const flush = () => {
      timer.current = null;
      for (const key of pending.current) void qc.invalidateQueries({ queryKey: [key] });
      pending.current.clear();
    };
    const invalidate = (...keys: string[]) => {
      keys.forEach((k) => pending.current.add(k));
      if (timer.current === null) timer.current = window.setTimeout(flush, 600);
    };
    const push = (item: FeedItem) => setItems((xs) => [item, ...xs].slice(0, MAX_ITEMS));

    es.onopen = () => setStatus("live");
    es.onerror = () => setStatus(es.readyState === EventSource.CLOSED ? "offline" : "connecting");
    es.addEventListener("event.received", (e) => {
      push({ kind: "event.received", at: Date.now(), data: JSON.parse((e as MessageEvent).data) });
      invalidate("events", "metrics", "sources", "source");
    });
    es.addEventListener("delivery.updated", (e) => {
      const data = JSON.parse((e as MessageEvent).data);
      push({ kind: "delivery.updated", at: Date.now(), data });
      setActivity((a) => ({ ...a, [data.destination_id]: Date.now() }));
      invalidate("event", "events", "deliveries", "metrics", "source", "sink");
    });
    return () => {
      es.close();
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [qc]);

  return <LiveContext.Provider value={{ status, items, activity }}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);

/** Re-render every `ms` so relative timestamps stay fresh. */
export function useNow(ms = 5000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
