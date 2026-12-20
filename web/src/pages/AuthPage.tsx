import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { Logo } from "../components/icons";
import { Button, Field } from "../components/ui";
import { useAuth } from "../hooks/auth";

/** Animated rail-yard: one inbound line fanning out through switches to four destination tracks. */
function YardArt() {
  const tracks = [
    { d: "M0 250 H180 C260 250 280 110 360 110 H640", tone: "var(--go)", delay: 0 },
    { d: "M0 250 H220 C290 250 300 200 380 200 H640", tone: "var(--go)", delay: 0.9 },
    { d: "M0 250 H640", tone: "var(--caution)", delay: 1.7 },
    { d: "M0 250 H240 C310 250 320 360 400 360 H640", tone: "var(--go)", delay: 0.4 },
  ];
  return (
    <svg viewBox="0 0 640 440" style={{ width: "100%", maxWidth: 640, height: "auto" }} aria-hidden>
      <defs>
        <pattern id="ties" width="14" height="10" patternUnits="userSpaceOnUse">
          <rect width="2" height="10" fill="#22262c" />
        </pattern>
      </defs>
      {tracks.map((t, i) => (
        <g key={i}>
          <path d={t.d} stroke="#22262c" strokeWidth="10" fill="none" />
          <path d={t.d} stroke="#3a4048" strokeWidth="1.5" fill="none" />
          <circle r="4.5" fill={t.tone} style={{ filter: `drop-shadow(0 0 6px ${t.tone})` }}>
            <animateMotion dur="3.4s" repeatCount="indefinite" begin={`${t.delay}s`} path={t.d} />
          </circle>
        </g>
      ))}
      {[110, 200, 250, 360].map((y, i) => (
        <g key={y} transform={`translate(600 ${y})`}>
          <rect x="-9" y="-16" width="18" height="32" rx="5" fill="#121417" stroke="#30353d" />
          <circle cy="-7" r="3.5" fill={i === 2 ? "#3a3f46" : "var(--go)"} />
          <circle cy="7" r="3.5" fill={i === 2 ? "var(--caution)" : "#3a3f46"} />
        </g>
      ))}
      <text x="0" y="232" fill="#6c7078" fontFamily="IBM Plex Mono" fontSize="11" letterSpacing="1.2">
        POST /in/…
      </text>
    </svg>
  );
}

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const { user, login, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = `${mode === "login" ? "Sign in" : "Create account"} · Switchyard`;
    setError(null);
  }, [mode]);

  if (user) return <Navigate to={(location.state as { from?: string } | null)?.from ?? "/"} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") await login(email, password);
      else await register(name, email, password);
      navigate((location.state as { from?: string } | null)?.from ?? "/", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "Something went wrong"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <section className="auth-art">
        <div className="row" style={{ fontWeight: 600 }}>
          <Logo /> Switchyard
        </div>
        <YardArt />
        <div className="stack" style={{ gap: 12 }}>
          <h1>Every webhook, verified, routed and delivered.</h1>
          <p>
            A self-hosted gateway that checks signatures, persists every event, fans it out with retries and a dead-letter queue, and
            shows you the whole yard live.
          </p>
        </div>
      </section>
      <section className="auth-form">
        <form onSubmit={submit} noValidate>
          <div>
            <div className="label" style={{ marginBottom: 8 }}>
              {mode === "login" ? "Welcome back" : "Get started"}
            </div>
            <h2 style={{ fontSize: 24 }}>{mode === "login" ? "Sign in to your yard" : "Create your account"}</h2>
          </div>
          {mode === "register" && (
            <Field label="Name" error={error?.fieldError("name")}>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
            </Field>
          )}
          <Field label="Email" error={error?.fieldError("email")}>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </Field>
          <Field label="Password" error={error?.fieldError("password")} hint={mode === "register" ? "At least 8 characters" : undefined}>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
            />
          </Field>
          {error && !error.issues?.length && (
            <div className="error-box" role="alert" style={{ padding: "10px 12px", fontSize: 13.5 }}>
              {error.message}
            </div>
          )}
          <Button variant="primary" type="submit" loading={busy} style={{ height: 40 }}>
            {mode === "login" ? "Sign in" : "Create account"}
          </Button>
          {mode === "login" && (
            <div className="demo-box">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  Demo account: <span className="mono">demo@switchyard.dev</span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setEmail("demo@switchyard.dev");
                    setPassword("switchyard-demo");
                  }}
                >
                  Fill in
                </Button>
              </div>
            </div>
          )}
          <p className="muted" style={{ margin: 0, fontSize: 13.5, textAlign: "center" }}>
            {mode === "login" ? (
              <>
                New here? <Link to="/register" style={{ color: "var(--text)", textDecoration: "underline" }}>Create an account</Link>
              </>
            ) : (
              <>
                Already have an account? <Link to="/login" style={{ color: "var(--text)", textDecoration: "underline" }}>Sign in</Link>
              </>
            )}
          </p>
        </form>
      </section>
    </div>
  );
}
