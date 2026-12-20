import { createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ApiError } from "../api/client";
import type { DeliveryStatus } from "../api/types";
import { statusLabel, statusTone } from "../lib/format";
import { IconCheck, IconCopy, IconX } from "./icons";

export function Button({
  variant,
  size,
  loading,
  icon,
  children,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger";
  size?: "sm";
  loading?: boolean;
  icon?: boolean;
}) {
  const cls = ["btn", variant, size, icon && "icon", className].filter(Boolean).join(" ");
  return (
    <button className={cls} disabled={loading || rest.disabled} {...rest}>
      {loading ? <span className="spinner" aria-label="Loading" /> : children}
    </button>
  );
}

export function Pill({ tone, children, plain }: { tone: "go" | "caution" | "stop" | "info" | "off"; children: ReactNode; plain?: boolean }) {
  return <span className={`pill ${tone} ${plain ? "plain" : ""}`}>{children}</span>;
}

export function StatusPill({ status }: { status: DeliveryStatus }) {
  return <Pill tone={statusTone[status]}>{statusLabel[status]}</Pill>;
}

export function HttpCode({ code }: { code: number | null }) {
  if (code === null) return <span className="chip">no response</span>;
  const tone = code < 300 ? "go" : code < 500 && ![408, 429].includes(code) ? "stop" : "caution";
  return (
    <Pill tone={tone} plain>
      {code}
    </Pill>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="toggle"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Skeleton({ h = 16, w = "100%", style }: { h?: number; w?: number | string; style?: React.CSSProperties }) {
  return <div className="skeleton" style={{ height: h, width: w, ...style }} />;
}

export function Empty({ title, children, action, icon }: { title: string; children?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div style={{ color: "var(--text-3)" }}>{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof Error ? error.message : "Something went wrong";
  return (
    <div className="error-box" role="alert">
      <div style={{ flex: 1 }}>
        <strong style={{ display: "block", color: "var(--text)" }}>Couldn't load this</strong>
        <span>{msg}</span>
      </div>
      {retry && (
        <Button size="sm" onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      icon
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          const ta = document.createElement("textarea");
          ta.value = value;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      {done ? <IconCheck style={{ color: "var(--go)" }} /> : <IconCopy />}
    </Button>
  );
}

export function CopyField({ value, secret }: { value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  return (
    <div className="copy-field">
      <span title={shown ? value : undefined}>{shown ? value : "•".repeat(Math.min(32, value.length))}</span>
      {secret && (
        <Button type="button" size="sm" variant="ghost" onClick={() => setShown((s) => !s)}>
          {shown ? "Hide" : "Reveal"}
        </Button>
      )}
      <CopyButton value={value} />
    </div>
  );
}

export function Modal({ open, onClose, title, subtitle, children, footer }: { open: boolean; onClose: () => void; title: string; subtitle?: string; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const first = ref.current?.querySelector<HTMLElement>("input, select, textarea, button");
    first?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head row">
          <div style={{ flex: 1 }}>
            <h2 className="section-title" style={{ fontSize: 17 }}>
              {title}
            </h2>
            {subtitle && <p className="muted" style={{ margin: "4px 0 0", fontSize: 13.5 }}>{subtitle}</p>}
          </div>
          <Button size="sm" icon variant="ghost" onClick={onClose} aria-label="Close">
            <IconX />
          </Button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- toasts ----------
interface Toast {
  id: number;
  tone: "go" | "stop" | "info";
  text: string;
}
const ToastCtx = createContext<(tone: Toast["tone"], text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((tone: Toast["tone"], text: string) => {
    const id = Math.random();
    setToasts((t) => [...t, { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div className="toast" key={t.id}>
            <span className={`lamp ${t.tone === "go" ? "go" : t.tone === "stop" ? "stop" : "caution"}`} />
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const push = useContext(ToastCtx);
  return {
    ok: (t: string) => push("go", t),
    info: (t: string) => push("info", t),
    error: (e: unknown) => push("stop", e instanceof ApiError || e instanceof Error ? e.message : String(e)),
  };
}

export function JsonView({ text }: { text: string }) {
  let pretty = text;
  let isJson = false;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
    isJson = true;
  } catch {
    /* not JSON */
  }
  if (!isJson) return <pre className="code">{text || <span className="faint">(empty body)</span>}</pre>;
  const html = pretty
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])/g, (m, str, colon, bool, n, p) => {
      if (str) return colon ? `<span class="k">${str}</span><span class="p">${colon}</span>` : `<span class="s">${str}</span>`;
      if (bool) return `<span class="b">${bool}</span>`;
      if (n) return `<span class="n">${n}</span>`;
      if (p) return `<span class="p">${p}</span>`;
      return m;
    });
  return <pre className="code" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function ConfirmModal({
  open,
  title,
  body,
  confirmLabel = "Delete",
  onConfirm,
  onClose,
  loading,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  onConfirm: () => void;
  onClose: () => void;
  loading?: boolean;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={loading} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      <p className="muted" style={{ margin: 0 }}>{body}</p>
    </Modal>
  );
}
