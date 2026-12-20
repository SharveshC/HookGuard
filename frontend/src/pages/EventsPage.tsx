import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, RotateCcw } from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import { formatDateTime, formatRelativeTime, prettyJson, truncateId } from "../lib/format";
import { useGlidingIndicator } from "../lib/motion";
import type {
  EndpointResponse,
  EventDetailResponse,
  EventStatus,
  EventSummaryResponse,
} from "../types/api";
import { ErrorBanner } from "../components/ErrorBanner";
import { JsonBlock } from "../components/JsonBlock";
import { Modal } from "../components/Modal";
import {
  ActionButton,
  ExpandableSearch,
  Skeleton,
  type ActionState,
} from "../components/MotionPrimitives";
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

function JsonDiffPane({
  title,
  lines,
  otherLines,
  side,
}: {
  title: string;
  lines: string[];
  otherLines: Set<string>;
  side: "raw" | "patched";
}) {
  return (
    <div className="overflow-hidden rounded-[4px] border border-[#1F1F1F] bg-[#050505]">
      <div className="flex items-center justify-between border-b border-[#1F1F1F] bg-[#0A0A0A] px-3 py-1.5">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[#A1A1A1]">
          {title}
        </span>
        <span className="font-mono text-[10px] text-[#666666]">{lines.length}L</span>
      </div>
      <div className="max-h-72 overflow-auto py-2 font-mono text-[12px] leading-relaxed">
        {lines.map((line, idx) => {
          const trimmed = line.trim();
          const changed = Boolean(trimmed) && !otherLines.has(trimmed);
          const marker = changed ? (side === "raw" ? "−" : "+") : " ";
          const rowClass = changed
            ? side === "raw"
              ? "bg-[#111111] text-[#A1A1A1]"
              : "bg-[#1C1C1C] text-white"
            : "text-[#D4D4D4]";
          return (
            <div key={idx} className={`flex whitespace-pre px-2 ${rowClass}`}>
              <span className="w-5 shrink-0 select-none text-center text-[#666666]">{marker}</span>
              <span className="min-w-0 flex-1">{line}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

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
  const [searchQuery, setSearchQuery] = useState("");
  const [offset, setOffset] = useState(0);

  const [items, setItems] = useState<EventSummaryResponse[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);

  const tabsRef = useRef<HTMLDivElement | null>(null);
  const activeTabKey = statusFilter || "ALL";
  const pill = useGlidingIndicator(tabsRef, activeTabKey);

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

  const endpointNameById = useMemo(
    () => new Map(endpoints.map((ep) => [ep.id, `${ep.name} (${ep.id.slice(0, 8)})`])),
    [endpoints],
  );

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (ev) =>
        ev.id.toLowerCase().includes(q) ||
        ev.external_event_id.toLowerCase().includes(q) ||
        (endpointNameById.get(ev.endpoint_id) ?? "").toLowerCase().includes(q),
    );
  }, [items, searchQuery, endpointNameById]);

  const initialLoading = loading && items.length === 0;

  return (
    <div className="space-y-5">
      <div className="border-b border-[#1F1F1F] pb-4">
        <h1 className="text-[22px] font-medium tracking-[-0.025em] text-white">Events</h1>
        <p className="mt-1 text-[13px] text-[#A1A1A1]">
          Inspect inbound payloads, drift reports, patch diffs, delivery timelines, and replay events.
        </p>
      </div>

      {/* Single-row toolbar: gliding status tabs left, search & endpoint select right */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-full overflow-x-auto">
          <div
            ref={tabsRef}
            className="relative inline-flex items-center border border-[#1F1F1F] bg-[#0A0A0A] p-0.5"
          >
            {pill.visible ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-0 top-0 bg-white"
                style={{
                  width: `${pill.width}px`,
                  height: `${pill.height}px`,
                  transform: `translate3d(${pill.x}px, ${pill.y}px, 0)`,
                  transition: pill.ready
                    ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), width 220ms cubic-bezier(0.22, 1, 0.36, 1)"
                    : "none",
                }}
              />
            ) : null}
            <button
              type="button"
              data-glide-key="ALL"
              onClick={() => {
                setStatusFilter("");
                setOffset(0);
              }}
              className={`relative z-10 whitespace-nowrap px-2.5 py-1 font-mono text-[11px] transition-colors ${
                statusFilter === ""
                  ? "font-medium text-black"
                  : "text-[#A1A1A1] hover:text-white"
              }`}
            >
              ALL
            </button>
            {ALL_STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                data-glide-key={s}
                onClick={() => {
                  setStatusFilter(s);
                  setOffset(0);
                }}
                className={`relative z-10 whitespace-nowrap px-2.5 py-1 font-mono text-[11px] transition-colors ${
                  statusFilter === s
                    ? "font-medium text-black"
                    : "text-[#A1A1A1] hover:text-white"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ExpandableSearch
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Filter page by ID or key…"
            ariaLabel="Search events"
          />

          <select
            aria-label="Filter by endpoint"
            value={endpointFilter}
            onChange={(e) => {
              setEndpointFilter(e.target.value);
              setOffset(0);
            }}
            className="h-8 rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-2.5 font-mono text-[12px] text-[#EDEDED] focus:border-[#525252]"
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

      <div className="overflow-hidden border border-[#1F1F1F] bg-[#0A0A0A]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-[13px]">
            <thead className="border-b border-[#1F1F1F] bg-[#050505] text-[10px] uppercase tracking-[0.06em] text-[#8A8A8A]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Event ID</th>
                <th className="px-4 py-2.5 font-medium">Endpoint</th>
                <th className="px-4 py-2.5 font-medium">Idempotency Key</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Attempts</th>
                <th className="px-4 py-2.5 font-medium">Patch</th>
                <th className="px-4 py-2.5 text-right font-medium">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#171717]">
              {initialLoading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i}>
                    <td className="px-4 py-3">
                      <Skeleton className="h-3.5 w-24" />
                    </td>
                    <td className="px-4 py-3">
                      <Skeleton className="h-3.5 w-32" />
                    </td>
                    <td className="px-4 py-3">
                      <Skeleton className="h-3.5 w-36" />
                    </td>
                    <td className="px-4 py-3">
                      <Skeleton className="h-4 w-24" />
                    </td>
                    <td className="px-4 py-3">
                      <Skeleton className="h-3.5 w-6" />
                    </td>
                    <td className="px-4 py-3">
                      <Skeleton className="h-3.5 w-20" />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Skeleton className="ml-auto h-3.5 w-14" />
                    </td>
                  </tr>
                ))
              ) : visibleItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[13px] text-[#666666]">
                    No events match the current filter.
                  </td>
                </tr>
              ) : (
                visibleItems.map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() => onNavigate(`#/events/${ev.id}`)}
                    className="hg-fade-in cursor-pointer transition-colors hover:bg-[#111111]"
                  >
                    <td className="px-4 py-2.5 font-mono text-[12px] text-white">
                      {truncateId(ev.id)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-[#A1A1A1]">
                      {endpointNameById.get(ev.endpoint_id) ?? truncateId(ev.endpoint_id)}
                    </td>
                    <td
                      className="max-w-[200px] truncate px-4 py-2.5 font-mono text-[12px] text-[#A1A1A1]"
                      title={ev.external_event_id}
                    >
                      {ev.external_event_id}
                    </td>
                    <td className="px-4 py-2.5">
                      <EventStatusBadge status={ev.status} />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-[#D4D4D4]">
                      {ev.attempt_count}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[12px]">
                      {ev.schema_patch_id ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onNavigate(`#/patches/${ev.schema_patch_id}`);
                          }}
                          className="inline-flex items-center gap-1 text-[#EDEDED] underline decoration-[#404040] underline-offset-2 hover:decoration-white"
                        >
                          {truncateId(ev.schema_patch_id)}
                          <ExternalLink className="h-3 w-3 text-[#666666]" />
                        </button>
                      ) : (
                        <span className="text-[#737373]">—</span>
                      )}
                    </td>
                    <td
                      className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-[11px] text-[#8A8A8A]"
                      title={ev.created_at}
                    >
                      {formatRelativeTime(ev.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-[#1F1F1F] bg-[#050505] px-4 py-2 font-mono text-[11px] text-[#8A8A8A]">
          <span>
            {total === 0
              ? "0 events"
              : searchQuery.trim()
                ? `${visibleItems.length} shown · ${total} total event${total === 1 ? "" : "s"}`
                : `Showing ${offset + 1}–${Math.min(offset + items.length, total)} of ${total} event${total === 1 ? "" : "s"}`}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#262626] bg-[#0A0A0A] px-2 py-1 text-[#EDEDED] hover:border-[#404040] hover:bg-[#141414] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft className="h-3 w-3" />
              Prev
            </button>
            <button
              type="button"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#262626] bg-[#0A0A0A] px-2 py-1 text-[#EDEDED] hover:border-[#404040] hover:bg-[#141414] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-3 w-3" />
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
  const [replayState, setReplayState] = useState<ActionState>("idle");
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);
  const [replayMessage, setReplayMessage] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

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
    setReplayState("idle");
    void load();
  }, [load, refreshToken]);

  async function handleReplay() {
    setReplayState("loading");
    setError(null);
    setReplayMessage(null);
    try {
      const resp = await api.replayEvent(eventId);
      setReplayState("success");
      setReplayMessage(resp.message);
      await load();
      onReplayed();
    } catch (err) {
      const info = getErrorMessage(err);
      if (info.status !== 401) setError(info);
      setReplayState("error");
    } finally {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setReplayState("idle"), 1200);
    }
  }

  const rawLines = useMemo(
    () => (detail ? prettyJson(detail.raw_payload).split("\n") : []),
    [detail],
  );
  const patchedLines = useMemo(
    () =>
      detail?.patched_payload !== null && detail
        ? prettyJson(detail.patched_payload).split("\n")
        : [],
    [detail],
  );
  const rawSet = useMemo(() => new Set(rawLines.map((l) => l.trim())), [rawLines]);
  const patchedSet = useMemo(() => new Set(patchedLines.map((l) => l.trim())), [patchedLines]);
  const headerEntries = detail ? Object.entries(detail.raw_headers ?? {}) : [];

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
          <div className="hg-fade-in border border-[#333333] border-l-2 border-l-white bg-[#111111] px-3.5 py-2 text-[12px] text-white">
            <span className="mr-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#A1A1A1]">
              QUEUED
            </span>
            {replayMessage}
          </div>
        ) : null}

        {loading && !detail ? (
          <div className="space-y-4">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-36 w-full" />
            <div className="grid gap-3 lg:grid-cols-2">
              <Skeleton className="h-48 w-full" />
              <Skeleton className="h-48 w-full" />
            </div>
            <Skeleton className="h-28 w-full" />
          </div>
        ) : detail ? (
          <div className="hg-fade-in space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border border-[#1F1F1F] bg-[#050505] p-3.5">
              <div className="flex flex-wrap items-center gap-3">
                <EventStatusBadge status={detail.status} />
                {detail.schema_patch_id ? (
                  <button
                    type="button"
                    onClick={() => onOpenPatch(detail.schema_patch_id!)}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#141414] px-2 py-0.5 font-mono text-[11px] text-white hover:border-[#525252]"
                  >
                    patch/{truncateId(detail.schema_patch_id)}
                    <ExternalLink className="h-3 w-3 text-[#A1A1A1]" />
                  </button>
                ) : null}
              </div>

              <ActionButton
                type="button"
                magnetic
                variant="primary"
                state={replayState}
                loadingLabel="Replaying…"
                successLabel="Re-queued"
                errorLabel="Blocked"
                onClick={handleReplay}
                className="h-7 min-w-[122px] px-3 text-[12px]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Replay Event
              </ActionButton>
            </div>

            {/* Structured metadata rows */}
            <dl className="divide-y divide-[#171717] border border-[#1F1F1F] bg-[#050505] text-[12px]">
              {[
                { label: "Endpoint", value: endpointName ?? detail.endpoint_id },
                { label: "Idempotency Key", value: detail.external_event_id },
                { label: "Attempt Count", value: String(detail.attempt_count) },
                { label: "Next Retry At", value: formatDateTime(detail.next_retry_at) },
                { label: "Received At", value: formatDateTime(detail.created_at) },
                { label: "Updated At", value: formatDateTime(detail.updated_at) },
              ].map((row) => (
                <div key={row.label} className="grid grid-cols-[150px_1fr] gap-4 px-3.5 py-2">
                  <dt className="text-[11px] uppercase tracking-[0.06em] text-[#666666]">
                    {row.label}
                  </dt>
                  <dd className="break-all font-mono text-[#EDEDED]">{row.value}</dd>
                </div>
              ))}
            </dl>

            {detail.last_error ? (
              <div className="border border-[#333333] border-l-2 border-l-white bg-[#0D0D0D] px-3.5 py-2 text-[12px]">
                <span className="mr-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-white">
                  LAST ERROR
                </span>
                <span className="font-mono text-[#D4D4D4]">{detail.last_error}</span>
              </div>
            ) : null}

            {/* Side-by-side raw vs patched payload */}
            <div className="grid gap-3 lg:grid-cols-2">
              {detail.patched_payload !== null ? (
                <>
                  <JsonDiffPane
                    title="raw_payload (immutable)"
                    lines={rawLines}
                    otherLines={patchedSet}
                    side="raw"
                  />
                  <JsonDiffPane
                    title="patched_payload (delivered)"
                    lines={patchedLines}
                    otherLines={rawSet}
                    side="patched"
                  />
                </>
              ) : (
                <>
                  <JsonBlock title="raw_payload (immutable)" value={detail.raw_payload} />
                  <div className="flex flex-col rounded-[4px] border border-dashed border-[#333333] bg-[#050505]">
                    <div className="border-b border-[#1F1F1F] bg-[#0A0A0A] px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[#A1A1A1]">
                      patched_payload
                    </div>
                    <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                      <span className="rounded-[4px] border border-[#262626] bg-[#141414] px-2.5 py-1 font-mono text-[11px] text-white">
                        Pass-through (sent raw payload)
                      </span>
                      <p className="mt-2 max-w-xs text-[12px] text-[#666666]">
                        No schema patch transformation was applied to this event.
                      </p>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Sanitized Headers KV Table */}
            <div>
              <h3 className="mb-2 text-[11px] font-medium uppercase tracking-[0.06em] text-[#666666]">
                Sanitized Headers ({headerEntries.length})
              </h3>
              {headerEntries.length === 0 ? (
                <div className="border border-[#1F1F1F] bg-[#050505] px-3.5 py-3 font-mono text-[12px] text-[#666666]">
                  No headers recorded.
                </div>
              ) : (
                <div className="max-h-48 overflow-auto border border-[#1F1F1F] bg-[#050505]">
                  <table className="w-full border-collapse text-left font-mono text-[12px]">
                    <tbody className="divide-y divide-[#171717]">
                      {headerEntries.map(([k, v]) => (
                        <tr key={k}>
                          <td className="w-56 px-3 py-1.5 align-top text-[#A1A1A1]">{k}</td>
                          <td className="break-all px-3 py-1.5 text-[#EDEDED]">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {detail.drift_report && detail.drift_report.length > 0 ? (
              <JsonBlock
                title={`drift_report (${detail.drift_report.length} finding${detail.drift_report.length === 1 ? "" : "s"})`}
                value={detail.drift_report}
                accent="error"
                maxHeightClass="max-h-56"
              />
            ) : null}

            {/* Vertical Delivery Attempts Timeline */}
            <div>
              <h3 className="mb-2.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[#666666]">
                Delivery Attempts ({detail.delivery_attempts.length})
              </h3>
              {detail.delivery_attempts.length === 0 ? (
                <div className="border border-[#1F1F1F] bg-[#050505] px-3.5 py-4 font-mono text-[12px] text-[#666666]">
                  No outbound delivery attempts recorded yet.
                </div>
              ) : (
                <ol className="relative ml-2 space-y-3 border-l border-[#262626] pl-5">
                  {detail.delivery_attempts.map((a) => {
                    const isSuccess = a.status_code !== null && a.status_code >= 200 && a.status_code < 300;
                    return (
                      <li key={a.id} className="relative border border-[#1F1F1F] bg-[#050505] p-3">
                        <span
                          aria-hidden="true"
                          className={`absolute -left-[25px] top-3.5 h-2 w-2 rounded-full border ${
                            isSuccess
                              ? "border-white bg-white"
                              : "border-[#A1A1A1] bg-black"
                          }`}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                          <div className="flex items-center gap-2.5">
                            <span className="text-white">#{a.attempt_number}</span>
                            {a.status_code !== null ? (
                              <span
                                className={`rounded-[4px] px-1.5 py-px text-[10px] font-semibold ${
                                  isSuccess
                                    ? "border border-[#333333] bg-[#141414] text-white"
                                    : "bg-white text-black"
                                }`}
                              >
                                HTTP {a.status_code}
                              </span>
                            ) : (
                              <span className="text-[#666666]">NO_RESPONSE</span>
                            )}
                            <span className="text-[#A1A1A1]">
                              {a.latency_ms !== null ? `${a.latency_ms}ms` : "—"}
                            </span>
                          </div>
                          <span className="text-[#666666]">{formatDateTime(a.created_at)}</span>
                        </div>
                        {a.error_message ? (
                          <div className="mt-2 break-words font-mono text-[12px] text-[#E5E5E5]">
                            {a.error_message}
                          </div>
                        ) : null}
                        {a.response_body_snippet ? (
                          <pre className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-[4px] border border-[#171717] bg-black p-2 font-mono text-[11px] text-[#A1A1A1]">
                            {a.response_body_snippet}
                          </pre>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
