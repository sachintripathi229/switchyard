import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { api } from "../api/client";
import type { Overview } from "../api/types";
import { useAuth } from "../hooks/auth";
import { useLive } from "../hooks/live";
import { IconDead, IconEvents, IconInbox, IconLogout, IconMenu, IconOverview, IconSources, Logo } from "./icons";
import { Button } from "./ui";

function LiveIndicator() {
  const { status } = useLive();
  const tone = status === "live" ? "go" : status === "connecting" ? "caution" : "stop";
  return (
    <span className="live" title="Real-time updates via Server-Sent Events">
      <span className={`lamp ${tone}`} />
      {status === "live" ? "Live" : status === "connecting" ? "Connecting" : "Offline"}
    </span>
  );
}

export function Layout() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);

  const metrics = useQuery({ queryKey: ["metrics"], queryFn: () => api.get<Overview>("/api/metrics/overview"), refetchInterval: 30_000 });
  const dead = metrics.data?.deliveries.dead_total ?? 0;

  const nav = [
    { to: "/", label: "Overview", icon: <IconOverview />, end: true },
    { to: "/sources", label: "Sources", icon: <IconSources /> },
    { to: "/events", label: "Events", icon: <IconEvents /> },
    { to: "/dead-letters", label: "Dead letters", icon: <IconDead />, count: dead },
    { to: "/receiver", label: "Test receiver", icon: <IconInbox /> },
  ];

  return (
    <div className="shell">
      <header className="topbar">
        <div className="row">
          <Button icon variant="ghost" aria-label="Open menu" onClick={() => setOpen(true)}>
            <IconMenu />
          </Button>
          <Logo size={22} />
          <strong>Switchyard</strong>
        </div>
        <LiveIndicator />
      </header>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <aside className={`sidebar ${open ? "open" : ""}`}>
        <div className="brand">
          <Logo />
          Switchyard
        </div>
        <nav className="grid" style={{ gap: 2 }} aria-label="Main">
          {nav.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
              {n.icon}
              {n.label}
              {n.count ? <span className="nav-count">{n.count}</span> : null}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <LiveIndicator />
          <div className="row" style={{ minWidth: 0 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="truncate" style={{ fontWeight: 500, fontSize: 13 }}>
                {user?.name}
              </div>
              <div className="truncate faint" style={{ fontSize: 12 }}>
                {user?.email}
              </div>
            </div>
            <Button size="sm" icon variant="ghost" aria-label="Sign out" title="Sign out" onClick={() => void logout()}>
              <IconLogout />
            </Button>
          </div>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

export function PageHead({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: React.ReactNode }) {
  useEffect(() => {
    document.title = `${title} · Switchyard`;
  }, [title]);
  return (
    <div className="page-head">
      <div>
        {eyebrow && <div className="label">{eyebrow}</div>}
        <h1 className="page-title">{title}</h1>
      </div>
      {children && <div className="row wrap">{children}</div>}
    </div>
  );
}
