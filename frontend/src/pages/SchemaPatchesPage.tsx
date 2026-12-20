import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, ExternalLink, Eye } from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import { copyToClipboard, formatRelativeTime, prettyJson, truncateId } from "../lib/format";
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

function formatOperationLine(op: Record<string, unknown>): { verb: string; detail: string } {
  const kind = String(op.op ?? "unknown");
  if (kind === "rename") {
    return {
      verb: "RENAME",
      detail: `${String(op.source_path ?? "")} → ${String(op.target_path ?? "")}`,
    };
  }
  if (kind === "coerce_type") {
    return {
      verb: "COERCE",
      detail: `${String(op.path ?? "")} → ${String(op.target_type ?? "")}`,
    };
  }
  if (kind === "set_default") {
    return {
      verb: "DEFAULT",
      detail: `${String(op.path ?? "")} = ${prettyJson(op.value)}`,
    };
  }
  if (kind === "remove_field") {
    return {
      verb: "REMOVE",
      detail: String(op.path ?? ""),
    };
  }
  return { verb: kind.toUpperCase(), detail: prettyJson(op) };
}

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

  const endpointNameById = useMemo(
    () => new Map(endpoints.map((ep) => [ep.id, `${ep.name} (${ep.id.slice(0, 8)})`])),
    [endpoints],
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
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1F1F1F] pb-4">
        <div>
          <h1 className="text-[22px] font-medium tracking-[-0.025em] text-white">Schema Patches</h1>
          <p className="mt-1 text-[13px] text-[#A1A1A1]">
            Review deterministic drift proposals, preview transformations, approve &amp; apply, or reject.
          </p>
        </div>

        {/* Segmented monochrome status tabs */}
        <div className="flex flex-wrap items-center gap-px border border-[#1F1F1F] bg-[#1F1F1F] p-px">
          <button
            type="button"
            onClick={() => setStatusFilter("")}
            className={`px-2.5 py-1 font-mono text-[11px] transition-colors ${
              statusFilter === ""
                ? "bg-white font-medium text-black"
                : "bg-[#0A0A0A] text-[#A1A1A1] hover:bg-[#141414] hover:text-white"
            }`}
          >
            ALL
          </button>
          {PATCH_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`px-2.5 py-1 font-mono text-[11px] transition-colors ${
                statusFilter === s
                  ? "bg-white font-medium text-black"
                  : "bg-[#0A0A0A] text-[#A1A1A1] hover:bg-[#141414] hover:text-white"
              }`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
      ) : null}

      <div className="overflow-hidden border border-[#1F1F1F] bg-[#0A0A0A]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-[13px]">
            <thead className="border-b border-[#1F1F1F] bg-[#050505] text-[10px] uppercase tracking-[0.06em] text-[#666666]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Patch ID</th>
                <th className="px-4 py-2.5 font-medium">Endpoint</th>
                <th className="px-4 py-2.5 font-medium">Fingerprint</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Auto-Apply Safe</th>
                <th className="px-4 py-2.5 font-medium">Quarantined</th>
                <th className="px-4 py-2.5 text-right font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#171717]">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center font-mono text-[12px] text-[#666666]">
                    Loading schema patches…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[13px] text-[#666666]">
                    No schema patches match the current filter.
                  </td>
                </tr>
              ) : (
                items.map((patch) => (
                  <tr
                    key={patch.id}
                    onClick={() => onNavigate(`#/patches/${patch.id}`)}
                    className="cursor-pointer transition-colors hover:bg-[#111111]"
                  >
                    <td className="px-4 py-2.5 font-mono text-[12px] text-white">
                      {truncateId(patch.id)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-[#A1A1A1]">
                      {endpointNameById.get(patch.endpoint_id) ?? truncateId(patch.endpoint_id)}
                    </td>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCopyFingerprint(patch.id, patch.schema_fingerprint);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#262626] bg-black px-2 py-0.5 font-mono text-[11px] text-[#D4D4D4] hover:border-[#404040] hover:text-white"
                        title={patch.schema_fingerprint}
                      >
                        {truncateId(patch.schema_fingerprint, 10, 6)}
                        {copiedId === patch.id ? (
                          <Check className="h-3 w-3 text-white" />
                        ) : (
                          <Copy className="h-3 w-3 text-[#666666]" />
                        )}
                      </button>
                    </td>
                    <td className="px-4 py-2.5">
                      <PatchStatusBadge status={patch.status} />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">
                      {patch.is_safe_auto_apply ? (
                        <span className="rounded-[4px] border border-[#525252] bg-[#141414] px-1.5 py-0.5 text-white">
                          SAFE
                        </span>
                      ) : (
                        <span className="rounded-[4px] border border-[#262626] bg-black px-1.5 py-0.5 text-[#666666]">
                          REVIEW
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-white">
                      {patch.quarantined_event_count}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[11px] text-[#666666]">
                      {formatRelativeTime(patch.updated_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="border-t border-[#1F1F1F] bg-[#050505] px-4 py-2 font-mono text-[11px] text-[#666666]">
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
          <div className="space-y-2 border border-[#333333] border-l-2 border-l-white bg-[#111111] p-3.5 text-[13px] text-white">
            <div>
              <span className="mr-2 rounded-[4px] bg-white px-1.5 py-px font-mono text-[10px] font-semibold uppercase tracking-wider text-black">
                APPROVED
              </span>
              Applied to <span className="font-mono font-semibold">{approveResult.applied_count}</span>{" "}
              event{approveResult.applied_count === 1 ? "" : "s"} ·{" "}
              <span className="font-mono">{approveResult.failed_count}</span> failed validation.
            </div>
            {approveResult.failed_event_ids.length > 0 ? (
              <div className="space-y-1.5 pt-1 text-[12px]">
                <p className="text-[#A1A1A1]">Failed events (remained QUARANTINED):</p>
                <div className="flex flex-wrap gap-1.5">
                  {approveResult.failed_event_ids.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onOpenEvent(id)}
                      className="inline-flex items-center gap-1 rounded-[4px] border border-[#525252] bg-black px-2 py-0.5 font-mono text-[11px] text-white hover:bg-[#1A1A1A]"
                    >
                      {truncateId(id)}
                      <ExternalLink className="h-3 w-3 text-[#A1A1A1]" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {loading && !patch ? (
          <p className="font-mono text-[12px] text-[#666666]">Loading patch details…</p>
        ) : patch ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border border-[#1F1F1F] bg-[#050505] p-3.5">
              <div className="flex flex-wrap items-center gap-3">
                <PatchStatusBadge status={patch.status} />
                <span className="font-mono text-[11px] text-[#A1A1A1]">
                  auto_apply:{" "}
                  <strong className={patch.is_safe_auto_apply ? "text-white" : "text-[#666666]"}>
                    {patch.is_safe_auto_apply ? "true" : "false"}
                  </strong>
                </span>
                <span className="font-mono text-[11px] text-[#A1A1A1]">
                  quarantined: <strong className="text-white">{patch.quarantined_event_count}</strong>
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!canReview || busy}
                  onClick={handleApprove}
                  className="inline-flex h-7 items-center gap-1.5 rounded-[6px] bg-white px-3 text-[12px] font-medium text-black transition-colors hover:bg-[#E5E5E5] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Approve &amp; Apply
                </button>
                <button
                  type="button"
                  disabled={!canReview || busy}
                  onClick={() => setConfirmRejectOpen(true)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-3 text-[12px] text-[#EDEDED] transition-colors hover:border-[#404040] hover:bg-[#141414] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Reject
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border border-[#1F1F1F] bg-[#050505] px-3.5 py-2 text-[12px]">
              <span className="text-[11px] uppercase tracking-[0.06em] text-[#666666]">
                Fingerprint
              </span>
              <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-[#EDEDED]">
                {patch.schema_fingerprint}
              </code>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyToClipboard(patch.schema_fingerprint);
                  if (ok) {
                    setFpCopied(true);
                    window.setTimeout(() => setFpCopied(false), 1500);
                  }
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[#262626] bg-black px-2 py-0.5 font-mono text-[10px] text-[#A1A1A1] hover:border-[#404040] hover:text-white"
              >
                {fpCopied ? <Check className="h-3 w-3 text-white" /> : <Copy className="h-3 w-3" />}
                {fpCopied ? "Copied" : "Copy"}
              </button>
            </div>

            {/* Numbered monospace operation pipeline */}
            <div>
              <h3 className="mb-2 text-[11px] font-medium uppercase tracking-[0.06em] text-[#666666]">
                Operations Pipeline ({patch.operations.length})
              </h3>
              {patch.operations.length === 0 ? (
                <div className="border border-[#1F1F1F] bg-[#050505] px-3.5 py-3 font-mono text-[12px] text-[#666666]">
                  No operations proposed (manual review required).
                </div>
              ) : (
                <ol className="divide-y divide-[#171717] border border-[#1F1F1F] bg-[#050505]">
                  {patch.operations.map((op, index) => {
                    const { verb, detail } = formatOperationLine(op);
                    return (
                      <li
                        key={index}
                        className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 font-mono text-[12px]"
                      >
                        <span className="w-6 shrink-0 text-[#666666]">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <span className="w-20 shrink-0 rounded-[4px] border border-[#333333] bg-[#141414] px-1.5 py-0.5 text-center text-[10px] tracking-[0.04em] text-white">
                          {verb}
                        </span>
                        <span className="min-w-0 flex-1 break-all text-[#EDEDED]">{detail}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              <JsonBlock title="field_mapping" value={patch.field_mapping} maxHeightClass="max-h-48" />
              <JsonBlock
                title="drift_report"
                value={patch.drift_report}
                accent="error"
                maxHeightClass="max-h-48"
              />
            </div>

            {/* Preview section */}
            <div className="space-y-3 border border-[#1F1F1F] bg-[#050505] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#A1A1A1]">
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
                      className="h-7 rounded-[6px] border border-[#262626] bg-black px-2 font-mono text-[11px] text-white focus:border-[#525252]"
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
                      className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[#333333] bg-[#141414] px-2.5 text-[11px] font-medium text-white hover:bg-[#1F1F1F] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Eye className="h-3 w-3" />
                      Preview
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled
                    className="inline-flex h-7 cursor-not-allowed items-center gap-1 rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-2.5 text-[11px] text-[#666666] opacity-40"
                  >
                    <Eye className="h-3 w-3" />
                    Preview
                  </button>
                )}
              </div>

              {quarantinedEvents.length === 0 ? (
                <p className="font-mono text-[12px] text-[#666666]">
                  No quarantined events left to preview.
                </p>
              ) : preview ? (
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                    <span
                      className={`rounded-[4px] border px-2 py-0.5 font-semibold ${
                        preview.valid
                          ? "border-[#525252] bg-[#141414] text-white"
                          : "border-white bg-white text-black"
                      }`}
                    >
                      {preview.valid ? "● VALID AFTER PATCH" : "■ INVALID AFTER PATCH"}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenEvent(preview.event_id)}
                      className="inline-flex items-center gap-1 text-[#A1A1A1] underline decoration-[#404040] underline-offset-2 hover:text-white"
                    >
                      event/{truncateId(preview.event_id)}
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
                    <JsonBlock
                      title="apply_errors"
                      value={preview.apply_errors}
                      accent="error"
                      maxHeightClass="max-h-40"
                    />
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
          subtitle="Halts future automatic applications for this schema fingerprint."
          onClose={() => setConfirmRejectOpen(false)}
        >
          <div className="space-y-4 text-[13px] text-[#A1A1A1]">
            <p>
              Existing <code className="text-white">QUARANTINED</code> events linked to this patch
              will remain quarantined. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2 border-t border-[#1F1F1F] pt-4">
              <button
                type="button"
                onClick={() => setConfirmRejectOpen(false)}
                className="rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-3 py-1.5 text-[12px] text-[#EDEDED] hover:border-[#333333] hover:bg-[#111111]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReject}
                className="rounded-[6px] bg-white px-3.5 py-1.5 text-[12px] font-medium text-black hover:bg-[#E5E5E5]"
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
