import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import { useVelocityTilt } from "../lib/motion";
import type { EventStatus, HealthResponse, StatsResponse } from "../types/api";
import { ErrorBanner } from "../components/ErrorBanner";
import { Skeleton } from "../components/MotionPrimitives";

interface OverviewPageProps {
  refreshToken: number;
  health: HealthResponse | null;
  onNavigate: (hash: string) => void;
}

const EVENT_STATUSES: Array<{ status: EventStatus; label: string }> = [
  { status: "DELIVERED", label: "Delivered" },
  { status: "PENDING", label: "Pending" },
  { status: "RETRYING", label: "Retrying" },
  { status: "QUARANTINED", label: "Quarantined" },
  { status: "DRIFT_DETECTED", label: "Drift Detected" },
  { status: "DLQ", label: "DLQ" },
];

function KpiTiltCell({
  label,
  value,
  meta,
  loading,
  onClick,
}: {
  label: string;
  value: string;
  meta: string;
  loading: boolean;
  onClick: () => void;
}) {
  const tilt = useVelocityTilt<HTMLButtonElement>(1.5);

  return (
    <button
      ref={tilt.ref}
      type="button"
      onClick={onClick}
      onPointerMove={tilt.onPointerMove}
      onPointerLeave={tilt.onPointerLeave}
      className="group relative flex flex-col justify-between bg-[#0A0A0A] p-4 text-left transition-colors hover:z-10 hover:bg-[#111111]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#8A8A8A]">
          {label}
        </span>
        <ArrowUpRight className="h-3 w-3 shrink-0 text-[#404040] transition-colors group-hover:text-white" />
      </div>
      <div className="mt-3 flex min-h-[24px] items-baseline justify-between gap-2">
        {loading ? (
          <>
            <Skeleton className="h-6 w-10" />
            <Skeleton className="h-3 w-12" />
          </>
        ) : (
          <div className="hg-fade-in flex w-full items-baseline justify-between gap-2">
            <span className="font-mono text-[24px] font-medium leading-none tracking-[-0.02em] text-white">
              {value}
            </span>
            <span className="truncate font-mono text-[10px] text-[#8A8A8A]">{meta}</span>
          </div>
        )}
      </div>
    </button>
  );
}

export function OverviewPage({ refreshToken, health, onNavigate }: OverviewPageProps) {
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number | null; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getStats();
      setStats(data);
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

  const initialLoading = loading && !stats;
  const totalEvents = stats?.total_events ?? 0;
  const delivered = stats?.events_by_status.DELIVERED ?? 0;
  const dlq = stats?.events_by_status.DLQ ?? 0;
  const quarantined = stats?.events_by_status.QUARANTINED ?? 0;
  const pendingPatches = stats?.pending_review_patches ?? 0;

  const kpis = [
    {
      label: "Active Endpoints",
      value: String(stats?.active_endpoints ?? 0),
      meta: stats ? `/ ${stats.total_endpoints} total` : "",
      hash: "#/endpoints",
    },
    {
      label: "Total Events",
      value: String(totalEvents),
      meta: "all states",
      hash: "#/events",
    },
    {
      label: "Delivered",
      value: String(delivered),
      meta: totalEvents > 0 ? `${Math.round((delivered / totalEvents) * 100)}%` : "0%",
      hash: "#/events?status=DELIVERED",
    },
    {
      label: "DLQ",
      value: String(dlq),
      meta: dlq > 0 ? "needs action" : "clear",
      hash: "#/events?status=DLQ",
    },
    {
      label: "Quarantined",
      value: String(quarantined),
      meta: quarantined > 0 ? "awaiting patch" : "clear",
      hash: "#/events?status=QUARANTINED",
    },
    {
      label: "Pending Patches",
      value: String(pendingPatches),
      meta: pendingPatches > 0 ? "needs review" : "clear",
      hash: "#/patches?status=PENDING_REVIEW",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1F1F1F] pb-4">
        <div>
          <h1 className="text-[22px] font-medium tracking-[-0.025em] text-white">Overview</h1>
          <p className="mt-1 text-[13px] text-[#A1A1A1]">
            Operational snapshot across ingestion, delivery retries, and deterministic schema drift.
          </p>
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span className="text-[#8A8A8A]">SYSTEM</span>
          {health === null ? (
            <span className="rounded-[4px] border border-[#262626] px-1.5 py-0.5 text-[#A1A1A1]">
              CHECKING
            </span>
          ) : health.status === "ok" ? (
            <span className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#262626] bg-[#0A0A0A] px-2 py-0.5 text-white">
              <span aria-hidden="true">●</span>
              HEALTHY
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-[4px] bg-white px-2 py-0.5 font-semibold text-black">
              <span aria-hidden="true">○</span>
              DEGRADED
            </span>
          )}
        </div>
      </div>

      {error ? (
        <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
      ) : null}

      {/* Single collapsed hairline KPI grid with subtle ±1.5° velocity tilt */}
      <section className="grid grid-cols-2 gap-px border border-[#1F1F1F] bg-[#1F1F1F] sm:grid-cols-3 lg:grid-cols-6">
        {kpis.map((item) => (
          <KpiTiltCell
            key={item.label}
            label={item.label}
            value={item.value}
            meta={item.meta}
            loading={initialLoading}
            onClick={() => onNavigate(item.hash)}
          />
        ))}
      </section>

      {/* 2-column split: Event Distribution & System Telemetry */}
      <section className="grid gap-px border border-[#1F1F1F] bg-[#1F1F1F] lg:grid-cols-2">
        <div className="flex flex-col bg-[#0A0A0A] p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#8A8A8A]">
              Event Distribution
            </h2>
            <span className="font-mono text-[11px] text-[#8A8A8A]">
              {initialLoading ? "—" : `${totalEvents} total`}
            </span>
          </div>
          {initialLoading ? (
            <div className="flex flex-1 flex-col justify-between gap-3.5">
              {EVENT_STATUSES.map(({ status }) => (
                <div key={status} className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Skeleton className="h-3 w-28" />
                    <Skeleton className="h-3 w-12" />
                  </div>
                  <Skeleton className="h-1.5 w-full rounded-none" />
                </div>
              ))}
            </div>
          ) : (
            <div className="hg-fade-in flex flex-1 flex-col justify-between gap-3">
              {EVENT_STATUSES.map(({ status, label }) => {
                const count = stats?.events_by_status[status] ?? 0;
                const pct = totalEvents > 0 ? Math.round((count / totalEvents) * 100) : 0;
                const widthPct = count > 0 ? Math.max(pct, 2) : 0;
                return (
                  <button
                    key={status}
                    type="button"
                    onClick={() => onNavigate(`#/events?status=${status}`)}
                    className="group block w-full text-left"
                  >
                    <div className="mb-1.5 flex items-center justify-between text-[12px]">
                      <span className="text-[#A1A1A1] transition-colors group-hover:text-white">
                        {label}
                      </span>
                      <span className="font-mono text-[12px] text-white">
                        {count}{" "}
                        <span className="inline-block w-9 text-right text-[10px] text-[#8A8A8A]">
                          {pct}%
                        </span>
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden bg-[#141414]">
                      <div
                        className="h-full bg-white transition-all duration-300"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-col bg-[#0A0A0A]">
          <div className="border-b border-[#1F1F1F] p-5">
            <h2 className="mb-3 text-[11px] font-medium uppercase tracking-[0.06em] text-[#8A8A8A]">
              System Telemetry
            </h2>
            <div className="divide-y divide-[#171717] border border-[#1F1F1F] bg-black">
              <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
                <span className="text-[#A1A1A1]">Postgres</span>
                {health === null ? (
                  <span className="font-mono text-[11px] text-[#8A8A8A]">—</span>
                ) : health.postgres ? (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-white">
                    <span aria-hidden="true">●</span>
                    <span>OK</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                    <span className="text-[#A1A1A1]" aria-hidden="true">○</span>
                    <span className="rounded-[4px] bg-white px-1.5 py-px text-[10px] font-semibold tracking-wider text-black">
                      DOWN
                    </span>
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
                <span className="text-[#A1A1A1]">Redis</span>
                {health === null ? (
                  <span className="font-mono text-[11px] text-[#8A8A8A]">—</span>
                ) : health.redis ? (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-white">
                    <span aria-hidden="true">●</span>
                    <span>OK</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                    <span className="text-[#A1A1A1]" aria-hidden="true">○</span>
                    <span className="rounded-[4px] bg-white px-1.5 py-px text-[10px] font-semibold tracking-wider text-black">
                      DOWN
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex-1 p-5">
            <h2 className="mb-3 text-[11px] font-medium uppercase tracking-[0.06em] text-[#8A8A8A]">
              Quick Actions
            </h2>
            <div className="divide-y divide-[#171717] border border-[#1F1F1F] bg-black">
              {[
                { label: "Inspect DLQ events", count: dlq, hash: "#/events?status=DLQ" },
                {
                  label: "Review pending schema patches",
                  count: pendingPatches,
                  hash: "#/patches?status=PENDING_REVIEW",
                },
                {
                  label: "View quarantined events",
                  count: quarantined,
                  hash: "#/events?status=QUARANTINED",
                },
                {
                  label: "Manage webhook endpoints",
                  count: stats?.total_endpoints ?? 0,
                  hash: "#/endpoints",
                },
              ].map((row) => (
                <button
                  key={row.label}
                  type="button"
                  onClick={() => onNavigate(row.hash)}
                  className="group flex w-full items-center justify-between px-3.5 py-2.5 text-[13px] text-[#EDEDED] transition-colors hover:bg-[#111111]"
                >
                  <span>{row.label}</span>
                  <span className="inline-flex items-center gap-2 font-mono text-[11px] text-[#A1A1A1] group-hover:text-white">
                    <span>{initialLoading ? "—" : row.count}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-[#525252] group-hover:text-white" />
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
