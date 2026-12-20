import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ArrowRight,
  GitPullRequest,
  Webhook,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ShieldAlert,
  RotateCcw,
} from "lucide-react";
import { api, getErrorMessage } from "../lib/api";
import type { EventStatus, HealthResponse, StatsResponse } from "../types/api";
import { ErrorBanner } from "../components/ErrorBanner";

interface OverviewPageProps {
  refreshToken: number;
  health: HealthResponse | null;
  onNavigate: (hash: string) => void;
}

const STATUS_CARDS: Array<{
  status: EventStatus;
  label: string;
  accent: string;
  icon: typeof Clock;
}> = [
  { status: "PENDING", label: "Pending", accent: "text-sky-400", icon: Clock },
  { status: "RETRYING", label: "Retrying", accent: "text-amber-400", icon: RotateCcw },
  { status: "DELIVERED", label: "Delivered", accent: "text-emerald-400", icon: CheckCircle2 },
  { status: "DLQ", label: "DLQ", accent: "text-rose-400", icon: AlertTriangle },
  { status: "DRIFT_DETECTED", label: "Drift Detected", accent: "text-orange-400", icon: Activity },
  { status: "QUARANTINED", label: "Quarantined", accent: "text-purple-400", icon: ShieldAlert },
];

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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Overview</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Real-time operational snapshot across ingestion, delivery, and schema drift queues.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-zinc-300">
            Postgres:{" "}
            <strong className={health?.postgres ? "text-emerald-400" : "text-rose-400"}>
              {health ? (health.postgres ? "up" : "down") : "—"}
            </strong>
          </span>
          <span className="rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-zinc-300">
            Redis:{" "}
            <strong className={health?.redis ? "text-emerald-400" : "text-rose-400"}>
              {health ? (health.redis ? "up" : "down") : "—"}
            </strong>
          </span>
        </div>
      </div>

      {error ? (
        <ErrorBanner status={error.status} message={error.message} onDismiss={() => setError(null)} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <button
          type="button"
          onClick={() => onNavigate("#/patches?status=PENDING_REVIEW")}
          className="group flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-950/20 p-4 text-left transition hover:border-amber-500/60"
        >
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-amber-300/80">
              Pending Schema Patches
            </p>
            <p className="mt-2 font-mono text-3xl font-semibold text-amber-200">
              {loading && !stats ? "—" : (stats?.pending_review_patches ?? 0)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <GitPullRequest className="h-5 w-5 text-amber-400" />
            <span className="inline-flex items-center gap-1 text-xs text-amber-300 opacity-80 group-hover:opacity-100">
              Review <ArrowRight className="h-3 w-3" />
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("#/endpoints")}
          className="group flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/70 p-4 text-left transition hover:border-zinc-700"
        >
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Active Endpoints
            </p>
            <p className="mt-2 font-mono text-3xl font-semibold text-zinc-100">
              {loading && !stats ? "—" : (stats?.active_endpoints ?? 0)}
              <span className="ml-1.5 text-sm font-normal text-zinc-500">
                / {stats?.total_endpoints ?? 0}
              </span>
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <Webhook className="h-5 w-5 text-zinc-400" />
            <span className="inline-flex items-center gap-1 text-xs text-zinc-400 group-hover:text-zinc-200">
              Manage <ArrowRight className="h-3 w-3" />
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("#/events")}
          className="group flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/70 p-4 text-left transition hover:border-zinc-700"
        >
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Total Events
            </p>
            <p className="mt-2 font-mono text-3xl font-semibold text-zinc-100">
              {loading && !stats ? "—" : (stats?.total_events ?? 0)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <Activity className="h-5 w-5 text-zinc-400" />
            <span className="inline-flex items-center gap-1 text-xs text-zinc-400 group-hover:text-zinc-200">
              Inspect <ArrowRight className="h-3 w-3" />
            </span>
          </div>
        </button>
      </div>

      <div>
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Events by Status
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {STATUS_CARDS.map(({ status, label, accent, icon: Icon }) => {
            const count = stats?.events_by_status[status] ?? 0;
            return (
              <button
                key={status}
                type="button"
                onClick={() => onNavigate(`#/events?status=${status}`)}
                className="group rounded-lg border border-zinc-800 bg-zinc-900/60 p-4 text-left transition hover:border-zinc-700 hover:bg-zinc-900"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-400">{label}</span>
                  <Icon className={`h-4 w-4 ${accent}`} />
                </div>
                <div className="mt-2 flex items-baseline justify-between">
                  <span className="font-mono text-2xl font-semibold text-zinc-100">
                    {loading && !stats ? "—" : count}
                  </span>
                  <span className="font-mono text-[11px] text-zinc-500 group-hover:text-zinc-300">
                    {status} →
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
