import { useCallback, useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  XCircle,
} from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import {
  copyToClipboard,
  formatRelativeTime,
  truncateId,
} from "../lib/format";
import type {
  EndpointResponse,
  EventSummaryResponse,
  SchemaPatchApproveResponse,
  SchemaPatchDetailResponse,
  SchemaPatchPreviewResponse,
  SchemaPatchStatus,
  SchemaPatchSummaryResponse,
} from "../types/api";
import { ErrorBanner } from "../components/ErrorBanner";
import { JsonBlock } from "../components/JsonBlock";
import { Modal } from "../components/Modal";
import { PatchStatusBadge } from "../components/StatusBadge";

interface SchemaPatchesPageProps {
  refreshToken: number;
  initialStatus: SchemaPatchStatus | "";
  selectedPatchId: string | null;
  onNavigate: (hash: string) => void;
}

const PATCH_STATUSES: SchemaPatchStatus[] = ["PENDING_REVIEW", "APPROVED", "REJECTED"];

export function SchemaPatchesPage({
  refreshToken,
  initialStatus,
  selectedPatchId,
  onNavigate,
}: SchemaPatchesPageProps) {
  const [endpoints, setEndpoints] = useState<EndpointResponse[]>([]);
  const [statusFilter, setStatusFilter] = useState<SchemaPatchStatus | "">(initialStatus);
  const [items, setItems] = useState<SchemaPatchSummaryResponse[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setStatusFilter(initialStatus);
  }, [initialStatus]);

  useEffect(() => {
    void api
      .listEndpoints()
      .then(setEndpoints)
      .catch(() => {
        /* non-fatal */
      });
  }, [refreshToken]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.listSchemaPatches({
        status: statusFilter || undefined,
        limit: 50,
        offset: 0,
      });
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const endpointNameById = new Map(
    endpoints.map((ep) => [ep.id, `${ep.name} (${ep.id.slice(0, 8)})`]),
  );

  async function handleCopyFingerprint(patchId: string, fp: string) {
    const ok = await copyToClipboard(fp);
    if (ok) {
      setCopiedId(patchId);
      window.setTimeout(() => setCopiedId(null), 1500);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Schema Patches</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Review deterministic drift proposals, preview transformations, approve &amp; apply to
            quarantined events, or reject unsafe mappings.
          </p>
        </div>

        <select
          aria-label="Filter patches by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as SchemaPatchStatus | "")}
          className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
        >
          <option value="">All statuses</option>
          {PATCH_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {error ? (
        <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
      ) : null}

      <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/50">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead className="border-b border-zinc-800 bg-zinc-900/90 text-[11px] uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="px-4 py-3 font-medium">Patch ID</th>
                <th className="px-4 py-3 font-medium">Endpoint</th>
                <th className="px-4 py-3 font-medium">Fingerprint</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Auto-Apply Safe</th>
                <th className="px-4 py-3 font-medium">Quarantined</th>
                <th className="px-4 py-3 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/80">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-zinc-400">
                    Loading schema patches…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-zinc-400">
                    No schema patches match the current filter.
                  </td>
                </tr>
              ) : (
                items.map((patch) => (
                  <tr
                    key={patch.id}
                    onClick={() => onNavigate(`#/patches/${patch.id}`)}
                    className="cursor-pointer hover:bg-zinc-900/90"
                  >
                    <td className="px-4 py-3 font-mono text-xs text-purple-300">
                      {truncateId(patch.id)}
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-200">
                      {endpointNameById.get(patch.endpoint_id) ?? truncateId(patch.endpoint_id)}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCopyFingerprint(patch.id, patch.schema_fingerprint);
                        }}
                        className="inline-flex items-center gap-1.5 rounded bg-zinc-800/80 px-2 py-0.5 font-mono text-[11px] text-zinc-300 hover:bg-zinc-700"
                        title={patch.schema_fingerprint}
                      >
                        {truncateId(patch.schema_fingerprint, 10, 6)}
                        {copiedId === patch.id ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3 text-zinc-400" />
                        )}
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <PatchStatusBadge status={patch.status} />
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {patch.is_safe_auto_apply ? (
                        <span className="rounded border border-teal-500/30 bg-teal-500/15 px-2 py-0.5 text-teal-300">
                          Yes
                        </span>
                      ) : (
                        <span className="rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-zinc-400">
                          No
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-zinc-200">
                      {patch.quarantined_event_count}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-zinc-400">
                      {formatRelativeTime(patch.updated_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="border-t border-zinc-800 px-4 py-2.5 text-xs text-zinc-400">
          {total} patch{total === 1 ? "" : "es"}
        </div>
      </div>

      {selectedPatchId ? (
        <SchemaPatchDetailDrawer
          patchId={selectedPatchId}
          refreshToken={refreshToken}
          onClose={() => onNavigate("#/patches")}
          onOpenEvent={(eventId) => onNavigate(`#/events/${eventId}`)}
          onChanged={() => void load()}
        />
      ) : null}
    </div>
  );
}

function SchemaPatchDetailDrawer({
  patchId,
  refreshToken,
  onClose,
  onOpenEvent,
  onChanged,
}: {
  patchId: string;
  refreshToken: number;
  onClose: () => void;
  onOpenEvent: (eventId: string) => void;
  onChanged: () => void;
}) {
  const [patch, setPatch] = useState<SchemaPatchDetailResponse | null>(null);
  const [quarantinedEvents, setQuarantinedEvents] = useState<EventSummaryResponse[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>("");
  const [preview, setPreview] = useState<SchemaPatchPreviewResponse | null>(null);
  const [approveResult, setApproveResult] = useState<SchemaPatchApproveResponse | null>(null);
  const [confirmRejectOpen, setConfirmRejectOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);
  const [fpCopied, setFpCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [patchData, eventsData] = await Promise.all([
        api.getSchemaPatch(patchId),
        api.listEvents({ schema_patch_id: patchId, status: "QUARANTINED", limit: 50 }),
      ]);
      setPatch(patchData);
      setQuarantinedEvents(eventsData.items);
      setSelectedEventId((prev) =>
        prev && eventsData.items.some((ev) => ev.id === prev)
          ? prev
          : (eventsData.items[0]?.id ?? ""),
      );
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setLoading(false);
    }
  }, [patchId]);

  useEffect(() => {
    setPreview(null);
    setApproveResult(null);
    void load();
  }, [load, refreshToken]);

  async function handlePreview() {
    if (!patch || !selectedEventId) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.previewSchemaPatch(patch.id, { event_id: selectedEventId });
      setPreview(data);
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove() {
    if (!patch) return;
    setBusy(true);
    setError(null);
    setApproveResult(null);
    try {
      const result = await api.approveSchemaPatch(patch.id, { apply_quarantined: true });
      setApproveResult(result);
      await load();
      onChanged();
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    if (!patch) return;
    setConfirmRejectOpen(false);
    setBusy(true);
    setError(null);
    try {
      await api.rejectSchemaPatch(patch.id);
      await load();
      onChanged();
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setBusy(false);
    }
  }

  const canReview = patch?.status === "PENDING_REVIEW";

  return (
    <Modal
      title={patch ? `Schema Patch ${truncateId(patch.id)}` : "Schema Patch"}
      subtitle={patchId}
      onClose={onClose}
      variant="drawer"
      wide
    >
      <div className="space-y-5">
        {error ? (
          <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
        ) : null}

        {approveResult ? (
          <div className="space-y-2 rounded-md border border-emerald-500/40 bg-emerald-950/30 p-3.5 text-sm text-emerald-100">
            <div className="font-medium">
              Patch approved — applied to{" "}
              <span className="font-mono font-semibold">{approveResult.applied_count}</span> event
              {approveResult.applied_count === 1 ? "" : "s"},{" "}
              <span className="font-mono font-semibold text-rose-300">
                {approveResult.failed_count}
              </span>{" "}
              failed validation.
            </div>
            {approveResult.failed_event_ids.length > 0 ? (
              <div className="space-y-1 text-xs">
                <p className="text-rose-200">Failed events (remained QUARANTINED):</p>
                <div className="flex flex-wrap gap-2">
                  {approveResult.failed_event_ids.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onOpenEvent(id)}
                      className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-950/60 px-2 py-0.5 font-mono text-rose-200 hover:bg-rose-900/60"
                    >
                      {truncateId(id)}
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {loading && !patch ? (
          <p className="text-sm text-zinc-400">Loading patch details…</p>
        ) : patch ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <PatchStatusBadge status={patch.status} />
                <span className="text-xs text-zinc-400">
                  Safe auto-apply:{" "}
                  <strong className={patch.is_safe_auto_apply ? "text-teal-300" : "text-zinc-300"}>
                    {patch.is_safe_auto_apply ? "Yes" : "No"}
                  </strong>
                </span>
                <span className="text-xs text-zinc-400">
                  Quarantined:{" "}
                  <strong className="font-mono text-zinc-200">
                    {patch.quarantined_event_count}
                  </strong>
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!canReview || busy}
                  onClick={handleApprove}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve &amp; Apply
                </button>
                <button
                  type="button"
                  disabled={!canReview || busy}
                  onClick={() => setConfirmRejectOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-950/40 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Reject
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <span className="text-zinc-500">Fingerprint:</span>
              <code className="break-all text-zinc-200">{patch.schema_fingerprint}</code>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyToClipboard(patch.schema_fingerprint);
                  if (ok) {
                    setFpCopied(true);
                    window.setTimeout(() => setFpCopied(false), 1500);
                  }
                }}
                className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                {fpCopied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {fpCopied ? "Copied" : "Copy"}
              </button>
            </div>

            {/* Ordered operations */}
            <JsonBlock
              title="operations (rename → coerce_type → set_default → remove_field)"
              value={patch.operations}
              accent="patched"
              maxHeightClass="max-h-56"
            />

            <div className="grid gap-4 lg:grid-cols-2">
              <JsonBlock title="field_mapping" value={patch.field_mapping} maxHeightClass="max-h-48" />
              <JsonBlock title="drift_report" value={patch.drift_report} accent="error" maxHeightClass="max-h-48" />
            </div>

            {/* Preview section */}
            <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  Preview Transformation (Read-Only)
                </h3>
                {quarantinedEvents.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Select quarantined event to preview"
                      value={selectedEventId}
                      onChange={(e) => {
                        setSelectedEventId(e.target.value);
                        setPreview(null);
                      }}
                      className="rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-zinc-200 focus:border-teal-500 focus:outline-none"
                    >
                      {quarantinedEvents.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {truncateId(ev.id)} ({ev.external_event_id})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !selectedEventId}
                      onClick={handlePreview}
                      className="inline-flex items-center gap-1 rounded border border-teal-500/40 bg-teal-500/15 px-3 py-1 text-xs font-medium text-teal-200 hover:bg-teal-500/25 disabled:opacity-40"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Preview
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled
                    className="inline-flex cursor-not-allowed items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-3 py-1 text-xs text-zinc-500"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Preview
                  </button>
                )}
              </div>

              {quarantinedEvents.length === 0 ? (
                <p className="text-xs text-zinc-500">No quarantined events left to preview.</p>
              ) : preview ? (
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span
                      className={`rounded border px-2 py-0.5 font-medium ${
                        preview.valid
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {preview.valid ? "VALID after patch" : "INVALID after patch"}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenEvent(preview.event_id)}
                      className="inline-flex items-center gap-1 font-mono text-zinc-300 hover:text-teal-300 hover:underline"
                    >
                      Event {truncateId(preview.event_id)}
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="grid gap-3 lg:grid-cols-2">
                    <JsonBlock title="raw_payload" value={preview.raw_payload} maxHeightClass="max-h-56" />
                    <JsonBlock
                      title="patched_payload (preview)"
                      value={preview.patched_payload}
                      accent={preview.valid ? "patched" : "error"}
                      maxHeightClass="max-h-56"
                    />
                  </div>
                  {preview.apply_errors.length > 0 ? (
                    <JsonBlock title="apply_errors" value={preview.apply_errors} accent="error" maxHeightClass="max-h-40" />
                  ) : null}
                  {preview.validation_errors.length > 0 ? (
                    <JsonBlock
                      title="validation_errors"
                      value={preview.validation_errors}
                      accent="error"
                      maxHeightClass="max-h-40"
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      {confirmRejectOpen ? (
        <Modal
          title="Reject Schema Patch?"
          subtitle="Rejecting halts future automatic applications for this schema fingerprint."
          onClose={() => setConfirmRejectOpen(false)}
        >
          <div className="space-y-4 text-sm text-zinc-300">
            <p>
              Existing <code className="text-purple-300">QUARANTINED</code> events linked to this
              patch will remain quarantined. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRejectOpen(false)}
                className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReject}
                className="rounded bg-rose-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-rose-500"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </Modal>
  );
}
