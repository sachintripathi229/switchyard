import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Destination, FilterRule } from "../api/types";
import { IconPlus, IconX } from "./icons";
import { Button, Field, Modal, useToast } from "./ui";

interface RuleDraft {
  path: string;
  op: FilterRule["op"];
  value: string;
}

function toDraft(r: FilterRule): RuleDraft {
  return { path: r.path, op: r.op, value: Array.isArray(r.value) ? r.value.join(", ") : r.value === undefined ? "" : String(r.value) };
}
function fromDraft(r: RuleDraft): FilterRule {
  if (r.op === "exists") return { path: r.path.trim(), op: r.op };
  if (r.op === "in") return { path: r.path.trim(), op: r.op, value: r.value.split(",").map((s) => s.trim()).filter(Boolean) };
  return { path: r.path.trim(), op: r.op, value: r.value };
}

export function DestinationForm({
  open,
  onClose,
  sourceId,
  destination,
  sinkBase,
}: {
  open: boolean;
  onClose: () => void;
  sourceId: string;
  destination?: Destination;
  sinkBase: string;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [maxAttempts, setMaxAttempts] = useState(8);
  const [timeout, setTimeoutMs] = useState(10000);
  const [rules, setRules] = useState<RuleDraft[]>([]);

  useEffect(() => {
    if (!open) return;
    setName(destination?.name ?? "");
    setUrl(destination?.url ?? "");
    setMaxAttempts(destination?.max_attempts ?? 8);
    setTimeoutMs(destination?.timeout_ms ?? 10000);
    setRules(destination?.filter.map(toDraft) ?? []);
    save.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, destination]);

  const save = useMutation({
    mutationFn: () => {
      const body = { name, url: url.trim(), max_attempts: Number(maxAttempts), timeout_ms: Number(timeout), filter: rules.filter((r) => r.path.trim()).map(fromDraft) };
      return destination
        ? api.patch(`/api/destinations/${destination.id}`, body)
        : api.post(`/api/sources/${sourceId}/destinations`, body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["source", sourceId] });
      void qc.invalidateQueries({ queryKey: ["metrics"] });
      toast.ok(destination ? "Destination updated" : "Destination added");
      onClose();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  const update = (i: number, patch: Partial<RuleDraft>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={destination ? "Edit destination" : "Add destination"}
      subtitle="Switchyard POSTs each matching event here, signed with Standard Webhooks headers."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            {destination ? "Save changes" : "Add destination"}
          </Button>
        </>
      }
    >
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Name" error={err?.fieldError("name")}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Billing service" maxLength={60} />
        </Field>
        <Field
          label="Endpoint URL"
          error={err?.fieldError("url")}
          hint={
            <>
              No server handy?{" "}
              <button
                type="button"
                className="btn ghost sm"
                style={{ height: 22, padding: "0 6px", textDecoration: "underline" }}
                onClick={() => setUrl(`${sinkBase}/${(name || "test").toLowerCase().replace(/[^a-z0-9]+/g, "-")}?fail=0.2&status=503`)}
              >
                Use the built-in test receiver
              </button>
            </>
          }
        >
          <input className="input mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/webhooks" />
        </Field>
        <div className="two-col">
          <Field label="Max attempts" error={err?.fieldError("max_attempts")} hint="Then the delivery is dead-lettered">
            <input className="input mono" type="number" min={1} max={20} value={maxAttempts} onChange={(e) => setMaxAttempts(Number(e.target.value))} />
          </Field>
          <Field label="Timeout (ms)" error={err?.fieldError("timeout_ms")}>
            <input className="input mono" type="number" min={500} max={30000} step={500} value={timeout} onChange={(e) => setTimeoutMs(Number(e.target.value))} />
          </Field>
        </div>
        <div className="field">
          <div className="row">
            <span className="label">Filter rules</span>
            <span className="spacer" />
            <Button type="button" size="sm" onClick={() => setRules((rs) => [...rs, { path: "body.type", op: "eq", value: "" }])}>
              <IconPlus size={14} /> Add rule
            </Button>
          </div>
          {rules.length === 0 ? (
            <span className="field-hint">No rules: every verified event is delivered. Rules are combined with AND.</span>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {rules.map((r, i) => (
                <div className="rule" key={i}>
                  <input className="input mono" aria-label="Path" value={r.path} onChange={(e) => update(i, { path: e.target.value })} placeholder="body.type" />
                  <select className="select" aria-label="Operator" value={r.op} onChange={(e) => update(i, { op: e.target.value as FilterRule["op"] })}>
                    <option value="eq">equals</option>
                    <option value="neq">not equals</option>
                    <option value="in">is one of</option>
                    <option value="contains">contains</option>
                    <option value="exists">exists</option>
                  </select>
                  <input
                    className="input mono"
                    aria-label="Value"
                    value={r.value}
                    disabled={r.op === "exists"}
                    onChange={(e) => update(i, { value: e.target.value })}
                    placeholder={r.op === "in" ? "push, release" : "invoice.paid"}
                  />
                  <Button type="button" size="sm" icon variant="ghost" aria-label="Remove rule" onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>
                    <IconX />
                  </Button>
                </div>
              ))}
              <span className="field-hint">
                Paths start with <span className="mono">body.</span> or <span className="mono">headers.</span>, e.g.{" "}
                <span className="mono">headers.x-github-event</span>
              </span>
            </div>
          )}
          {err?.issues?.some((i) => i.path.startsWith("filter")) && <span className="field-error">{err.issues.find((i) => i.path.startsWith("filter"))?.message}</span>}
        </div>
        {err && !err.issues?.length && <div className="error-box">{err.message}</div>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
