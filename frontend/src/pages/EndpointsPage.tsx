import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Edit3, Plus, ShieldAlert } from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import {
  copyToClipboard,
  formatDateTime,
  parseJsonObject,
  prettyJson,
  truncateId,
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
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Endpoints</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Manage downstream webhook destinations, drift modes, and expected JSON schemas.
            Signing secrets are never exposed after creation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-md bg-teal-600 px-3 py-2 text-sm font-medium text-white hover:bg-teal-500"
        >
          <Plus className="h-4 w-4" />
          New Endpoint
        </button>
      </div>

      {error ? (
        <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
      ) : null}

      {createdSecret ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-amber-200">
                  Endpoint <span className="font-mono">{createdSecret.name}</span> created — copy
                  this signing secret now (it will not be shown again)
                </p>
                <button
                  type="button"
                  onClick={() => setCreatedSecret(null)}
                  className="text-xs text-amber-300 underline hover:text-amber-100"
                >
                  Dismiss
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 rounded border border-amber-500/30 bg-zinc-950 px-3 py-2">
                <code className="min-w-0 flex-1 break-all text-xs text-amber-100">
                  {createdSecret.signing_secret}
                </code>
                <button
                  type="button"
                  onClick={handleCopySecret}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/20 px-2 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/30"
                >
                  {secretCopied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {secretCopied ? "Copied" : "Copy Secret"}
                </button>
              </div>
              <p className="font-mono text-[11px] text-zinc-400">
                Ingest URL: POST /ingest/{createdSecret.id}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/50">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead className="border-b border-zinc-800 bg-zinc-900/90 text-[11px] uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="px-4 py-3 font-medium">Name / ID</th>
                <th className="px-4 py-3 font-medium">Target URL</th>
                <th className="px-4 py-3 font-medium">Drift Mode</th>
                <th className="px-4 py-3 font-medium">Rate Limit</th>
                <th className="px-4 py-3 font-medium">Schema</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Created</th>
                <th className="px-4 py-3 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/80">
              {loading && endpoints.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-zinc-400">
                    Loading endpoints…
                  </td>
                </tr>
              ) : endpoints.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-zinc-400">
                    No endpoints registered yet. Click &ldquo;New Endpoint&rdquo; to create one.
                  </td>
                </tr>
              ) : (
                endpoints.map((ep) => {
                  const hasSchema = Object.keys(ep.expected_schema ?? {}).length > 0;
                  return (
                    <tr key={ep.id} className="hover:bg-zinc-900/80">
                      <td className="px-4 py-3">
                        <div className="font-medium text-zinc-100">{ep.name}</div>
                        <div className="font-mono text-[11px] text-zinc-500">
                          {truncateId(ep.id)}
                        </div>
                      </td>
                      <td className="max-w-xs truncate px-4 py-3 font-mono text-xs text-zinc-300">
                        {ep.target_url}
                      </td>
                      <td className="px-4 py-3">
                        <DriftModeBadge mode={ep.drift_mode} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-300">
                        {ep.rate_limit_rps} rps
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-400">
                        {hasSchema ? (
                          <span className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 text-zinc-200">
                            Enforced
                          </span>
                        ) : (
                          <span className="text-zinc-500">Pass-through</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <ActiveBadge active={ep.is_active} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-400">
                        {formatDateTime(ep.created_at)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setEditing(ep)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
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
          <label className="block text-xs text-zinc-300">
            <span className="mb-1 block font-medium">Name</span>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="stripe-prod"
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-teal-500 focus:outline-none"
            />
          </label>

          <label className="block text-xs text-zinc-300">
            <span className="mb-1 block font-medium">Drift Mode</span>
            <select
              value={driftMode}
              onChange={(e) => setDriftMode(e.target.value as DriftMode)}
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-teal-500 focus:outline-none"
            >
              <option value="QUARANTINE">QUARANTINE</option>
              <option value="AUTO_APPLY">AUTO_APPLY</option>
            </select>
          </label>
        </div>

        <label className="block text-xs text-zinc-300">
          <span className="mb-1 block font-medium">Target URL</span>
          <input
            type="url"
            required
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://example.com/webhooks/hookguard"
            className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs text-zinc-300">
            <span className="mb-1 block font-medium">Rate Limit (RPS)</span>
            <input
              type="number"
              min={1}
              max={10000}
              required
              value={rateLimitRps}
              onChange={(e) => setRateLimitRps(e.target.value)}
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
            />
          </label>

          <label className="block text-xs text-zinc-300">
            <span className="mb-1 block font-medium">Idempotency TTL (seconds)</span>
            <input
              type="number"
              min={1}
              max={604800}
              required
              value={idempotencyTtl}
              onChange={(e) => setIdempotencyTtl(e.target.value)}
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
            />
          </label>
        </div>

        <label className="block text-xs text-zinc-300">
          <span className="mb-1 block font-medium">Signing Secret (optional, min 16 chars)</span>
          <input
            type="text"
            value={signingSecret}
            onChange={(e) => setSigningSecret(e.target.value)}
            placeholder="Auto-generated if left blank"
            className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
          />
        </label>

        <label className="block text-xs text-zinc-300">
          <span className="mb-1 block font-medium">
            Expected Schema (JSON object — use {"{}"} for pass-through)
          </span>
          <textarea
            rows={8}
            value={schemaText}
            onChange={(e) => setSchemaText(e.target.value)}
            className="w-full rounded border border-zinc-700 bg-zinc-900 p-3 font-mono text-xs leading-relaxed text-zinc-100 focus:border-teal-500 focus:outline-none"
          />
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-teal-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-teal-500 disabled:opacity-50"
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
        <div className="rounded border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs text-zinc-400">
          Only changed fields are sent in <code className="text-zinc-200">PATCH</code>.{" "}
          <code className="text-zinc-200">signing_secret</code> is never modified or returned.
        </div>

        {error ? (
          <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
        ) : null}

        <label className="block text-xs text-zinc-300">
          <span className="mb-1 block font-medium">Name</span>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-teal-500 focus:outline-none"
          />
        </label>

        <label className="block text-xs text-zinc-300">
          <span className="mb-1 block font-medium">Target URL</span>
          <input
            type="url"
            required
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs text-zinc-300">
            <span className="mb-1 block font-medium">Drift Mode</span>
            <select
              value={driftMode}
              onChange={(e) => setDriftMode(e.target.value as DriftMode)}
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-teal-500 focus:outline-none"
            >
              <option value="QUARANTINE">QUARANTINE</option>
              <option value="AUTO_APPLY">AUTO_APPLY</option>
            </select>
          </label>

          <label className="flex items-center gap-2.5 self-end rounded border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="h-4 w-4 accent-teal-500"
            />
            Endpoint Active
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs text-zinc-300">
            <span className="mb-1 block font-medium">Rate Limit (RPS)</span>
            <input
              type="number"
              min={1}
              max={10000}
              required
              value={rateLimitRps}
              onChange={(e) => setRateLimitRps(e.target.value)}
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
            />
          </label>

          <label className="block text-xs text-zinc-300">
            <span className="mb-1 block font-medium">Idempotency TTL (seconds)</span>
            <input
              type="number"
              min={1}
              max={604800}
              required
              value={idempotencyTtl}
              onChange={(e) => setIdempotencyTtl(e.target.value)}
              className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
            />
          </label>
        </div>

        <label className="block text-xs text-zinc-300">
          <span className="mb-1 block font-medium">Expected Schema (JSON object)</span>
          <textarea
            rows={12}
            value={schemaText}
            onChange={(e) => setSchemaText(e.target.value)}
            className="w-full rounded border border-zinc-700 bg-zinc-900 p-3 font-mono text-xs leading-relaxed text-zinc-100 focus:border-teal-500 focus:outline-none"
          />
        </label>

        <div className="flex justify-end gap-2 border-t border-zinc-800 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-teal-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-teal-500 disabled:opacity-50"
          >
            {submitting ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
