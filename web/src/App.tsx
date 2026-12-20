import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Layout } from "./components/Layout";
import { ErrorState, Skeleton } from "./components/ui";
import { useAuth } from "./hooks/auth";
import { LiveProvider } from "./hooks/live";
import { AuthPage } from "./pages/AuthPage";
import { DeadLetters } from "./pages/DeadLetters";
import { EventDetailPage } from "./pages/EventDetail";
import { Events } from "./pages/Events";
import { NotFound } from "./pages/NotFound";
import { OverviewPage } from "./pages/Overview";
import { Receiver } from "./pages/Receiver";
import { SourceDetail } from "./pages/SourceDetail";
import { Sources } from "./pages/Sources";

function Protected() {
  const { user, loading, error } = useAuth();
  const location = useLocation();
  if (loading)
    return (
      <div style={{ padding: 40, display: "grid", gap: 12, maxWidth: 480 }}>
        <Skeleton h={22} w={180} />
        <Skeleton h={14} />
        <Skeleton h={14} w="70%" />
      </div>
    );
  if (error) return <div style={{ padding: 40 }}><ErrorState error={error} retry={() => window.location.reload()} /></div>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return (
    <LiveProvider>
      <Layout />
    </LiveProvider>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/register" element={<AuthPage mode="register" />} />
      <Route element={<Protected />}>
        <Route index element={<OverviewPage />} />
        <Route path="sources" element={<Sources />} />
        <Route path="sources/:id" element={<SourceDetail />} />
        <Route path="events" element={<Events />} />
        <Route path="events/:id" element={<EventDetailPage />} />
        <Route path="dead-letters" element={<DeadLetters />} />
        <Route path="receiver" element={<Receiver />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
