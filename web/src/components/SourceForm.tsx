import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Source, Verification } from "../api/types";
import { Button, Field, Modal, useToast } from "./ui";

const METHODS: Array<{ value: Verification; label: string; hint: string }> = [
  { value: "none", label: "None", hint: "Accept every request. Fine for internal traffic behind a firewall." },
  { value: "github", label: "GitHub", hint: "Checks X-Hub-Signature-256 against your webhook secret." },
  { value: "stripe", label: "Stripe", hint: "Checks Stripe-Signature, with a 5 minute replay window." },
  { value: "standard", label: "Standard Webhooks", hint: "webhook-id / webhook-timestamp / webhook-signature (Svix, Clerk, Resend…)." },
  { value: "hmac_sha256", label: "Generic HMAC-SHA256", hint: "Hex HMAC of the raw body in a header you choose." },
];

export function SourceForm({ open, onClose, source, onSaved }: { open: boolean; onClose: () => void; source?: Source; onSaved?: (s: Source) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  const [verification, setVerification] = useState<Verification>("none");
  const [secret, setSecret] = useState("");
  const [sigHeader, setSigHeader] = useState("x-signature");
  const [idem, setIdem] = useState("");
  const [rate, setRate] = useState(600);

  useEffect(() => {
    if (!open) return;
    setName(source?.name ?? "");
    setVerification(source?.verification ?? "none");
    setSecret("");
    setSigHeader(source?.signature_header ?? "x-signature");
    setIdem(source?.idempotency_header ?? "");
    setRate(source?.rate_limit_per_min ?? 600);
    save.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, source]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        verification,
        signing_secret: secret.trim() || undefined,
        signature_header: verification === "hmac_sha256" ? sigHeader : undefined,
        idempotency_header: idem.trim() || null,
        rate_limit_per_min: Number(rate),
      };
      return source
        ? api.patch<{ source: Source }>(`/api/sources/${source.id}`, body)
        : api.post<{ source: Source }>("/api/sources", body);
    },
    onSuccess: ({ source: s }) => {
      void qc.invalidateQueries({ queryKey: ["sources"] });
      void qc.invalidateQueries({ queryKey: ["source", s.id] });
      toast.ok(source ? "Source updated" : "Source created");
      onSaved?.(s);
      onClose();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  const method = METHODS.find((m) => m.value === verification)!;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={source ? "Edit source" : "New source"}
      subtitle="A source is a public endpoint that a provider sends webhooks to."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            {source ? "Save changes" : "Create source"}
          </Button>
        </>
      }
    >
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Name" error={err?.fieldError("name")}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Stripe production" maxLength={60} />
        </Field>
        <Field label="Signature verification" hint={method.hint}>
          <select className="select" value={verification} onChange={(e) => setVerification(e.target.value as Verification)}>
            {METHODS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </Field>
        {verification !== "none" && (
          <div className="two-col">
            <Field
              label="Signing secret"
              error={err?.fieldError("signing_secret")}
              hint={source ? "Leave blank to keep the current secret" : "Paste the provider's secret, or leave blank to generate one"}
            >
              <input className="input mono" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={verification === "standard" ? "whsec_…" : "optional"} autoComplete="off" />
            </Field>
            {verification === "hmac_sha256" && (
              <Field label="Signature header" error={err?.fieldError("signature_header")}>
                <input className="input mono" value={sigHeader} onChange={(e) => setSigHeader(e.target.value)} />
              </Field>
            )}
          </div>
        )}
        <div className="two-col">
          <Field label="Idempotency header" hint="Duplicate deliveries with the same value are dropped" error={err?.fieldError("idempotency_header")}>
            <input className="input mono" value={idem} onChange={(e) => setIdem(e.target.value)} placeholder="x-github-delivery" />
          </Field>
          <Field label="Rate limit / minute" error={err?.fieldError("rate_limit_per_min")}>
            <input className="input mono" type="number" min={1} max={100000} value={rate} onChange={(e) => setRate(Number(e.target.value))} />
          </Field>
        </div>
        {err && !err.issues?.length && <div className="error-box">{err.message}</div>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
