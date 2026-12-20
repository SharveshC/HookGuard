import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, RotateCcw } from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import { formatDateTime, formatRelativeTime, truncateId } from "../lib/format";
import type {
  EndpointResponse,
  EventDetailResponse,
  EventStatus,
  EventSummaryResponse,
} from "../types/api";
import { ErrorBanner } from "../components/ErrorBanner";
import { JsonBlock } from "../components/JsonBlock";
import { Modal } from "../components/Modal";
import { EventStatusBadge } from "../components/StatusBadge";

interface EventsPageProps {
  refreshToken: number;
  initialStatus: EventStatus | "";
  initialEndpointId: string;
  selectedEventId: string | null;
  onNavigate: (hash: string) => void;
}

const ALL_STATUSES: EventStatus[] = [
  "PENDING",
  "RETRYING",
  "DELIVERED",
  "DLQ",
  "DRIFT_DETECTED",
  "QUARANTINED",
];
const PAGE_SIZE = 25;

export function EventsPage({
  refreshToken,
  initialStatus,
  initialEndpointId,
  selectedEventId,
  onNavigate,
}: EventsPageProps) {
  const [endpoints, setEndpoints] = useState<EndpointResponse[]>([]);
  const [statusFilter, setStatusFilter] = useState<EventStatus | "">(initialStatus);
  const [endpointFilter, setEndpointFilter] = useState<string>(initialEndpointId);
  const [offset, setOffset] = useState(0);

  const [items, setItems] = useState<EventSummaryResponse[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);

  useEffect(() => {
    setStatusFilter(initialStatus);
    setOffset(0);
  }, [initialStatus]);

  useEffect(() => {
    setEndpointFilter(initialEndpointId);
    setOffset(0);
  }, [initialEndpointId]);

  useEffect(() => {
    void api
      .listEndpoints()
      .then(setEndpoints)
      .catch(() => {
        /* non-fatal for filter dropdown */
      });
  }, [refreshToken]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.listEvents({
        status: statusFilter || undefined,
        endpoint_id: endpointFilter || undefined,
        limit: PAGE_SIZE,
        offset,
      });
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, endpointFilter, offset]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const endpointNameById = new Map(
    endpoints.map((ep) => [ep.id, `${ep.name} (${ep.id.slice(0, 8)})`]),
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Events</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Inspect webhook payloads, drift reports, delivery attempt history, and replay failed events.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as EventStatus | "");
              setOffset(0);
            }}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
          >
            <option value="">All statuses</option>
            {ALL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by endpoint"
            value={endpointFilter}
            onChange={(e) => {
              setEndpointFilter(e.target.value);
              setOffset(0);
            }}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
          >
            <option value="">All endpoints</option>
            {endpoints.map((ep) => (
              <option key={ep.id} value={ep.id}>
                {ep.name} ({ep.id.slice(0, 8)})
              </option>
            ))}
          </select>
        </div>
      </div>

      {error ? (
        <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
      ) : null}

      <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/50">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-zinc-800 bg-zinc-900/90 text-[11px] uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="px-4 py-3 font-medium">Event ID</th>
                <th className="px-4 py-3 font-medium">Endpoint</th>
                <th className="px-4 py-3 font-medium">Idempotency Key</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Attempts</th>
                <th className="px-4 py-3 font-medium">Patch</th>
                <th className="px-4 py-3 font-medium">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/80">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-zinc-400">
                    Loading events…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-zinc-400">
                    No events match the current filter.
                  </td>
                </tr>
              ) : (
                items.map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() => onNavigate(`#/events/${ev.id}`)}
                    className="cursor-pointer hover:bg-zinc-900/90"
                  >
                    <td className="px-4 py-3 font-mono text-xs text-teal-300">
                      {truncateId(ev.id)}
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-200">
                      {endpointNameById.get(ev.endpoint_id) ?? truncateId(ev.endpoint_id)}
                    </td>
                    <td className="max-w-[180px] truncate px-4 py-3 font-mono text-xs text-zinc-400">
                      {ev.external_event_id}
                    </td>
                    <td className="px-4 py-3">
                      <EventStatusBadge status={ev.status} />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-zinc-300">
                      {ev.attempt_count}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {ev.schema_patch_id ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onNavigate(`#/patches/${ev.schema_patch_id}`);
                          }}
                          className="inline-flex items-center gap-1 text-purple-300 hover:text-purple-200 hover:underline"
                        >
                          {truncateId(ev.schema_patch_id)}
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-zinc-400" title={ev.created_at}>
                      {formatRelativeTime(ev.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-zinc-800 px-4 py-2.5 text-xs text-zinc-400">
          <span>
            {total === 0
              ? "0 results"
              : `Showing ${offset + 1}–${Math.min(offset + items.length, total)} of ${total}`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {selectedEventId ? (
        <EventDetailDrawer
          eventId={selectedEventId}
          refreshToken={refreshToken}
          endpointName={
            items.find((ev) => ev.id === selectedEventId)
              ? endpointNameById.get(items.find((ev) => ev.id === selectedEventId)!.endpoint_id)
              : undefined
          }
          onClose={() => onNavigate("#/events")}
          onOpenPatch={(patchId) => onNavigate(`#/patches/${patchId}`)}
          onReplayed={() => void load()}
        />
      ) : null}
    </div>
  );
}

function EventDetailDrawer({
  eventId,
  refreshToken,
  endpointName,
  onClose,
  onOpenPatch,
  onReplayed,
}: {
  eventId: string;
  refreshToken: number;
  endpointName?: string;
  onClose: () => void;
  onOpenPatch: (patchId: string) => void;
  onReplayed: () => void;
}) {
  const [detail, setDetail] = useState<EventDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [replaying, setReplaying] = useState(false);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);
  const [replayMessage, setReplayMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getEvent(eventId);
      setDetail(data);
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    setReplayMessage(null);
    void load();
  }, [load, refreshToken]);

  async function handleReplay() {
    setReplaying(true);
    setError(null);
    setReplayMessage(null);
    try {
      const resp = await api.replayEvent(eventId);
      setReplayMessage(resp.message);
      await load();
      onReplayed();
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
    } finally {
      setReplaying(false);
    }
  }

  return (
    <Modal
      title={detail ? `Event ${truncateId(detail.id)}` : "Event Details"}
      subtitle={eventId}
      onClose={onClose}
      variant="drawer"
      wide
    >
      <div className="space-y-5">
        {error ? (
          <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
        ) : null}

        {replayMessage ? (
          <div className="rounded-md border border-emerald-500/40 bg-emerald-950/40 px-3.5 py-2 text-sm text-emerald-200">
            {replayMessage}
          </div>
        ) : null}

        {loading && !detail ? (
          <p className="text-sm text-zinc-400">Loading event details…</p>
        ) : detail ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <EventStatusBadge status={detail.status} />
                <span className="font-mono text-xs text-zinc-400">
                  Endpoint: <span className="text-zinc-200">{endpointName ?? truncateId(detail.endpoint_id)}</span>
                </span>
                <span className="font-mono text-xs text-zinc-400">
                  Attempts: <span className="text-zinc-200">{detail.attempt_count}</span>
                </span>
                {detail.schema_patch_id ? (
                  <button
                    type="button"
                    onClick={() => onOpenPatch(detail.schema_patch_id!)}
                    className="inline-flex items-center gap-1 rounded border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 font-mono text-xs text-purple-200 hover:bg-purple-500/25"
                  >
                    Patch {truncateId(detail.schema_patch_id)}
                    <ExternalLink className="h-3 w-3" />
                  </button>
                ) : null}
              </div>

              <button
                type="button"
                onClick={handleReplay}
                disabled={replaying}
                className="inline-flex items-center gap-1.5 rounded bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {replaying ? "Replaying…" : "Replay Event"}
              </button>
            </div>

            <div className="grid gap-3 text-xs sm:grid-cols-3">
              <div className="rounded border border-zinc-800 bg-zinc-900/40 p-3">
                <div className="text-zinc-500">Idempotency Key</div>
                <div className="mt-1 break-all font-mono text-zinc-200">{detail.external_event_id}</div>
              </div>
              <div className="rounded border border-zinc-800 bg-zinc-900/40 p-3">
                <div className="text-zinc-500">Next Retry At</div>
                <div className="mt-1 font-mono text-zinc-200">
                  {formatDateTime(detail.next_retry_at)}
                </div>
              </div>
              <div className="rounded border border-zinc-800 bg-zinc-900/40 p-3">
                <div className="text-zinc-500">Updated At</div>
                <div className="mt-1 font-mono text-zinc-200">
                  {formatDateTime(detail.updated_at)}
                </div>
              </div>
            </div>

            {detail.last_error ? (
              <div className="rounded border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <span className="font-semibold">Last Error: </span>
                <span className="font-mono">{detail.last_error}</span>
              </div>
            ) : null}

            {/* Side-by-side raw vs patched payload */}
            <div className="grid gap-4 lg:grid-cols-2">
              <JsonBlock title="raw_payload (immutable)" value={detail.raw_payload} />
              {detail.patched_payload !== null ? (
                <JsonBlock
                  title="patched_payload (delivered)"
                  value={detail.patched_payload}
                  accent="patched"
                />
              ) : (
                <div className="flex flex-col rounded-md border border-dashed border-zinc-700 bg-zinc-900/40">
                  <div className="border-b border-zinc-800/80 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                    patched_payload
                  </div>
                  <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                    <span className="rounded border border-zinc-700 bg-zinc-800/80 px-2.5 py-1 text-xs font-medium text-zinc-200">
                      Pass-through (sent raw payload)
                    </span>
                    <p className="mt-2 max-w-xs text-xs text-zinc-500">
                      No schema patch transformation was applied to this event.
                    </p>
                  </div>
                </div>
              )}
            </div>

            <JsonBlock title="raw_headers (sanitized)" value={detail.raw_headers} maxHeightClass="max-h-48" />

            {detail.drift_report && detail.drift_report.length > 0 ? (
              <JsonBlock
                title={`drift_report (${detail.drift_report.length} finding${detail.drift_report.length === 1 ? "" : "s"})`}
                value={detail.drift_report}
                accent="error"
                maxHeightClass="max-h-56"
              />
            ) : null}

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Delivery Attempts ({detail.delivery_attempts.length})
              </h3>
              {detail.delivery_attempts.length === 0 ? (
                <div className="rounded border border-zinc-800 bg-zinc-900/40 px-4 py-4 text-xs text-zinc-500">
                  No outbound delivery attempts recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto rounded border border-zinc-800 bg-zinc-900/40">
                  <table className="w-full min-w-[600px] text-left text-xs">
                    <thead className="border-b border-zinc-800 bg-zinc-900 text-[11px] uppercase tracking-wider text-zinc-400">
                      <tr>
                        <th className="px-3 py-2 font-medium">#</th>
                        <th className="px-3 py-2 font-medium">HTTP</th>
                        <th className="px-3 py-2 font-medium">Latency</th>
                        <th className="px-3 py-2 font-medium">Error / Response Snippet</th>
                        <th className="px-3 py-2 font-medium">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/80">
                      {detail.delivery_attempts.map((a) => (
                        <tr key={a.id} className="align-top">
                          <td className="px-3 py-2 font-mono text-zinc-300">{a.attempt_number}</td>
                          <td className="px-3 py-2 font-mono">
                            {a.status_code !== null ? (
                              <span
                                className={
                                  a.status_code >= 200 && a.status_code < 300
                                    ? "text-emerald-400"
                                    : "text-rose-400"
                                }
                              >
                                {a.status_code}
                              </span>
                            ) : (
                              <span className="text-zinc-500">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-zinc-300">
                            {a.latency_ms !== null ? `${a.latency_ms} ms` : "—"}
                          </td>
                          <td className="max-w-sm px-3 py-2 font-mono text-zinc-300">
                            {a.error_message ? (
                              <div className="break-words text-rose-300">{a.error_message}</div>
                            ) : null}
                            {a.response_body_snippet ? (
                              <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950 p-1.5 text-[11px] text-zinc-400">
                                {a.response_body_snippet}
                              </pre>
                            ) : null}
                            {!a.error_message && !a.response_body_snippet ? (
                              <span className="text-zinc-500">—</span>
                            ) : null}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-zinc-400">
                            {formatDateTime(a.created_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
