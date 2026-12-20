import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Edit3, Plus } from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import {
  copyToClipboard,
  formatDateTime,
  parseJsonObject,
  prettyJson,
} from "../lib/format";
import type {
  DriftMode,
  EndpointCreate,
  EndpointCreatedResponse,
  EndpointResponse,
  EndpointUpdate,
} from "../types/api";
import { ErrorBanner } from "../components/ErrorBanner";
import { Modal } from "../components/Modal";
import { ActiveBadge, DriftModeBadge } from "../components/StatusBadge";

interface EndpointsPageProps {
  refreshToken: number;
  onEndpointsChanged: () => void;
}

const DEFAULT_SCHEMA_TEXT = `{
  "type": "object",
  "required": ["event", "amount"],
  "properties": {
    "event": { "type": "string" },
    "amount": { "type": "integer" }
  }
}`;

export function EndpointsPage({ refreshToken, onEndpointsChanged }: EndpointsPageProps) {
  const [endpoints, setEndpoints] = useState<EndpointResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<EndpointCreatedResponse | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const [editing, setEditing] = useState<EndpointResponse | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.listEndpoints();
      setEndpoints(data);
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  async function handleCopySecret() {
    if (!createdSecret) return;
    const ok = await copyToClipboard(createdSecret.signing_secret);
    if (ok) {
      setSecretCopied(true);
      window.setTimeout(() => setSecretCopied(false), 1800);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1F1F1F] pb-4">
        <div>
          <h1 className="text-[22px] font-medium tracking-[-0.025em] text-white">Endpoints</h1>
          <p className="mt-1 text-[13px] text-[#A1A1A1]">
            Downstream destinations, drift handling mode, and expected JSON schema contracts.
            Signing secrets are shown once on creation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-white px-3 text-[12px] font-medium text-black transition-colors hover:bg-[#E5E5E5]"
        >
          <Plus className="h-3.5 w-3.5" />
          New Endpoint
        </button>
      </div>

      {error ? (
        <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
      ) : null}

      {createdSecret ? (
        <div className="border border-[#333333] border-l-2 border-l-white bg-[#0A0A0A] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] font-medium text-white">
              <span className="mr-2 rounded-[4px] bg-white px-1.5 py-px font-mono text-[10px] font-semibold uppercase tracking-wider text-black">
                ONCE
              </span>
              Endpoint <span className="font-mono">{createdSecret.name}</span> created — store this
              signing secret now. It cannot be retrieved later.
            </p>
            <button
              type="button"
              onClick={() => setCreatedSecret(null)}
              className="font-mono text-[11px] text-[#A1A1A1] underline underline-offset-2 hover:text-white"
            >
              Dismiss
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[4px] border border-[#1F1F1F] bg-[#050505] px-3 py-2">
            <code className="min-w-0 flex-1 break-all font-mono text-[12px] text-white">
              {createdSecret.signing_secret}
            </code>
            <button
              type="button"
              onClick={handleCopySecret}
              className="inline-flex shrink-0 items-center gap-1 rounded-[4px] bg-white px-2.5 py-1 text-[11px] font-medium text-black hover:bg-[#E5E5E5]"
            >
              {secretCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {secretCopied ? "Copied" : "Copy Secret"}
            </button>
          </div>
          <p className="mt-2 font-mono text-[11px] text-[#666666]">
            POST /ingest/{createdSecret.id}
          </p>
        </div>
      ) : null}

      <div className="overflow-hidden border border-[#1F1F1F] bg-[#0A0A0A]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[800px] border-collapse text-left text-[13px]">
            <thead className="border-b border-[#1F1F1F] bg-[#050505] text-[10px] uppercase tracking-[0.06em] text-[#666666]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name / ID</th>
                <th className="px-4 py-2.5 font-medium">Target URL</th>
                <th className="px-4 py-2.5 font-medium">Drift Mode</th>
                <th className="px-4 py-2.5 font-medium">Rate</th>
                <th className="px-4 py-2.5 font-medium">Schema</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Created</th>
                <th className="px-4 py-2.5 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#171717]">
              {loading && endpoints.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center font-mono text-[12px] text-[#666666]">
                    Loading endpoints…
                  </td>
                </tr>
              ) : endpoints.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-[13px] text-[#666666]">
                    No endpoints registered yet. Create one to start ingesting webhooks.
                  </td>
                </tr>
              ) : (
                endpoints.map((ep) => {
                  const hasSchema = Object.keys(ep.expected_schema ?? {}).length > 0;
                  return (
                    <tr key={ep.id} className="transition-colors hover:bg-[#111111]">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-white">
                          {ep.name}{" "}
                          <span className="font-mono text-[11px] font-normal text-[#666666]">
                            ({ep.id.slice(0, 8)})
                          </span>
                        </div>
                      </td>
                      <td
                        className="max-w-xs truncate px-4 py-2.5 font-mono text-[12px] text-[#A1A1A1]"
                        title={ep.target_url}
                      >
                        {ep.target_url}
                      </td>
                      <td className="px-4 py-2.5">
                        <DriftModeBadge mode={ep.drift_mode} />
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[12px] text-[#D4D4D4]">
                        {ep.rate_limit_rps} rps
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px]">
                        {hasSchema ? (
                          <span className="rounded-[4px] border border-[#262626] bg-black px-1.5 py-0.5 text-white">
                            enforced
                          </span>
                        ) : (
                          <span className="text-[#666666]">pass-through</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <ActiveBadge active={ep.is_active} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-[#666666]">
                        {formatDateTime(ep.created_at)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => setEditing(ep)}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#262626] bg-black px-2 py-1 text-[11px] text-[#EDEDED] transition-colors hover:border-[#404040] hover:bg-[#141414]"
                        >
                          <Edit3 className="h-3 w-3" />
                          Edit
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {createOpen ? (
        <CreateEndpointModal
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            setCreateOpen(false);
            setCreatedSecret(created);
            setSecretCopied(false);
            void load();
            onEndpointsChanged();
          }}
        />
      ) : null}

      {editing ? (
        <EditEndpointDrawer
          endpoint={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
            onEndpointsChanged();
          }}
        />
      ) : null}
    </div>
  );
}

const INPUT_CLASS =
  "w-full rounded-[6px] border border-[#262626] bg-black px-3 py-2 text-[13px] text-white placeholder-[#525252] focus:border-[#525252]";
const MONO_INPUT_CLASS =
  "w-full rounded-[6px] border border-[#262626] bg-[#050505] px-3 py-2 font-mono text-[12px] text-white placeholder-[#525252] focus:border-[#525252]";
const LABEL_CLASS =
  "mb-1.5 block text-[11px] font-medium uppercase tracking-[0.06em] text-[#666666]";

function CreateEndpointModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: EndpointCreatedResponse) => void;
}) {
  const [name, setName] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [driftMode, setDriftMode] = useState<DriftMode>("QUARANTINE");
  const [rateLimitRps, setRateLimitRps] = useState("10");
  const [idempotencyTtl, setIdempotencyTtl] = useState("86400");
  const [signingSecret, setSigningSecret] = useState("");
  const [schemaText, setSchemaText] = useState(DEFAULT_SCHEMA_TEXT);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const parsedSchema = parseJsonObject(schemaText);
    if (!parsedSchema.ok) {
      setError({ status: null, message: `Invalid expected_schema JSON: ${parsedSchema.error}` });
      return;
    }

    const rps = Number(rateLimitRps);
    const ttl = Number(idempotencyTtl);
    if (!Number.isInteger(rps) || rps < 1 || rps > 10000) {
      setError({ status: null, message: "rate_limit_rps must be an integer between 1 and 10000." });
      return;
    }
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 604800) {
      setError({
        status: null,
        message: "idempotency_ttl_seconds must be an integer between 1 and 604800.",
      });
      return;
    }

    const payload: EndpointCreate = {
      name: name.trim(),
      target_url: targetUrl.trim(),
      drift_mode: driftMode,
      expected_schema: parsedSchema.value,
      rate_limit_rps: rps,
      idempotency_ttl_seconds: ttl,
    };
    if (signingSecret.trim()) {
      payload.signing_secret = signingSecret.trim();
    }

    setSubmitting(true);
    try {
      const created = await api.createEndpoint(payload);
      onCreated(created);
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title="Create Endpoint"
      subtitle="Leave signing_secret blank to auto-generate a 256-bit CSPRNG secret."
      onClose={onClose}
      wide
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error ? (
          <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={LABEL_CLASS}>Name</span>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="stripe-prod"
              className={INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className={LABEL_CLASS}>Drift Mode</span>
            <select
              value={driftMode}
              onChange={(e) => setDriftMode(e.target.value as DriftMode)}
              className={INPUT_CLASS}
            >
              <option value="QUARANTINE">QUARANTINE</option>
              <option value="AUTO_APPLY">AUTO_APPLY</option>
            </select>
          </label>
        </div>

        <label className="block">
          <span className={LABEL_CLASS}>Target URL</span>
          <input
            type="url"
            required
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://example.com/webhooks/hookguard"
            className={MONO_INPUT_CLASS}
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={LABEL_CLASS}>Rate Limit (RPS)</span>
            <input
              type="number"
              min={1}
              max={10000}
              required
              value={rateLimitRps}
              onChange={(e) => setRateLimitRps(e.target.value)}
              className={MONO_INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className={LABEL_CLASS}>Idempotency TTL (seconds)</span>
            <input
              type="number"
              min={1}
              max={604800}
              required
              value={idempotencyTtl}
              onChange={(e) => setIdempotencyTtl(e.target.value)}
              className={MONO_INPUT_CLASS}
            />
          </label>
        </div>

        <label className="block">
          <span className={LABEL_CLASS}>Signing Secret (optional, min 16 chars)</span>
          <input
            type="text"
            value={signingSecret}
            onChange={(e) => setSigningSecret(e.target.value)}
            placeholder="Auto-generated if left blank"
            className={MONO_INPUT_CLASS}
          />
        </label>

        <label className="block">
          <span className={LABEL_CLASS}>
            Expected Schema (JSON object — {"{}"} for pass-through)
          </span>
          <textarea
            rows={8}
            value={schemaText}
            onChange={(e) => setSchemaText(e.target.value)}
            className={`${MONO_INPUT_CLASS} leading-relaxed`}
          />
        </label>

        <div className="flex justify-end gap-2 border-t border-[#1F1F1F] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-3 py-1.5 text-[12px] text-[#EDEDED] hover:border-[#333333] hover:bg-[#111111]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-[6px] bg-white px-3.5 py-1.5 text-[12px] font-medium text-black hover:bg-[#E5E5E5] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? "Creating…" : "Create Endpoint"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditEndpointDrawer({
  endpoint,
  onClose,
  onSaved,
}: {
  endpoint: EndpointResponse;
  onClose: () => void;
  onSaved: () => void;
}) {
  const initialSchema = prettyJson(endpoint.expected_schema ?? {});
  const [name, setName] = useState(endpoint.name);
  const [targetUrl, setTargetUrl] = useState(endpoint.target_url);
  const [driftMode, setDriftMode] = useState<DriftMode>(endpoint.drift_mode);
  const [rateLimitRps, setRateLimitRps] = useState(String(endpoint.rate_limit_rps));
  const [idempotencyTtl, setIdempotencyTtl] = useState(String(endpoint.idempotency_ttl_seconds));
  const [isActive, setIsActive] = useState(endpoint.is_active);
  const [schemaText, setSchemaText] = useState(initialSchema);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const parsedSchema = parseJsonObject(schemaText);
    if (!parsedSchema.ok) {
      setError({ status: null, message: `Invalid expected_schema JSON: ${parsedSchema.error}` });
      return;
    }

    // Build sparse PATCH payload: omit unchanged fields and never send null.
    const diff: EndpointUpdate = {};
    const trimmedName = name.trim();
    const trimmedUrl = targetUrl.trim();
    if (trimmedName !== endpoint.name) diff.name = trimmedName;
    if (trimmedUrl !== endpoint.target_url) diff.target_url = trimmedUrl;
    if (driftMode !== endpoint.drift_mode) diff.drift_mode = driftMode;
    if (isActive !== endpoint.is_active) diff.is_active = isActive;

    const rps = Number(rateLimitRps);
    if (!Number.isInteger(rps) || rps < 1 || rps > 10000) {
      setError({ status: null, message: "rate_limit_rps must be an integer between 1 and 10000." });
      return;
    }
    if (rps !== endpoint.rate_limit_rps) diff.rate_limit_rps = rps;

    const ttl = Number(idempotencyTtl);
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 604800) {
      setError({
        status: null,
        message: "idempotency_ttl_seconds must be an integer between 1 and 604800.",
      });
      return;
    }
    if (ttl !== endpoint.idempotency_ttl_seconds) diff.idempotency_ttl_seconds = ttl;

    if (prettyJson(parsedSchema.value) !== initialSchema) {
      diff.expected_schema = parsedSchema.value;
    }

    if (Object.keys(diff).length === 0) {
      onClose();
      return;
    }

    setSubmitting(true);
    try {
      await api.updateEndpoint(endpoint.id, diff);
      onSaved();
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title={`Edit ${endpoint.name}`}
      subtitle={endpoint.id}
      onClose={onClose}
      variant="drawer"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="border border-[#1F1F1F] bg-[#050505] px-3 py-2 text-[12px] text-[#A1A1A1]">
          Only changed fields are sent via <code className="text-white">PATCH</code>.{" "}
          <code className="text-white">signing_secret</code> is never modified or returned.
        </div>

        {error ? (
          <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
        ) : null}

        <label className="block">
          <span className={LABEL_CLASS}>Name</span>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>

        <label className="block">
          <span className={LABEL_CLASS}>Target URL</span>
          <input
            type="url"
            required
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            className={MONO_INPUT_CLASS}
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={LABEL_CLASS}>Drift Mode</span>
            <select
              value={driftMode}
              onChange={(e) => setDriftMode(e.target.value as DriftMode)}
              className={INPUT_CLASS}
            >
              <option value="QUARANTINE">QUARANTINE</option>
              <option value="AUTO_APPLY">AUTO_APPLY</option>
            </select>
          </label>

          <label className="flex cursor-pointer items-center gap-2.5 self-end rounded-[6px] border border-[#262626] bg-black px-3 py-2 text-[12px] text-[#EDEDED]">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            Endpoint Active
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={LABEL_CLASS}>Rate Limit (RPS)</span>
            <input
              type="number"
              min={1}
              max={10000}
              required
              value={rateLimitRps}
              onChange={(e) => setRateLimitRps(e.target.value)}
              className={MONO_INPUT_CLASS}
            />
          </label>

          <label className="block">
            <span className={LABEL_CLASS}>Idempotency TTL (seconds)</span>
            <input
              type="number"
              min={1}
              max={604800}
              required
              value={idempotencyTtl}
              onChange={(e) => setIdempotencyTtl(e.target.value)}
              className={MONO_INPUT_CLASS}
            />
          </label>
        </div>

        <label className="block">
          <span className={LABEL_CLASS}>Expected Schema (JSON object)</span>
          <textarea
            rows={12}
            value={schemaText}
            onChange={(e) => setSchemaText(e.target.value)}
            className={`${MONO_INPUT_CLASS} leading-relaxed`}
          />
        </label>

        <div className="flex justify-end gap-2 border-t border-[#1F1F1F] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-3 py-1.5 text-[12px] text-[#EDEDED] hover:border-[#333333] hover:bg-[#111111]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-[6px] bg-white px-3.5 py-1.5 text-[12px] font-medium text-black hover:bg-[#E5E5E5] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
