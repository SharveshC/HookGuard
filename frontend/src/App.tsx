import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  GitPullRequest,
  LayoutDashboard,
  RefreshCw,
  ShieldCheck,
  Webhook,
} from "lucide-react";
import { api } from "./lib/api";
import type { EventStatus, HealthResponse, SchemaPatchStatus } from "./types/api";
import { EndpointsPage } from "./pages/EndpointsPage";
import { EventsPage } from "./pages/EventsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SchemaPatchesPage } from "./pages/SchemaPatchesPage";

type RouteState =
  | { page: "overview" }
  | { page: "endpoints" }
  | {
      page: "events";
      status: EventStatus | "";
      endpointId: string;
      selectedId: string | null;
    }
  | {
      page: "patches";
      status: SchemaPatchStatus | "";
      selectedId: string | null;
    };

function parseHash(hash: string): RouteState {
  const cleaned = hash.replace(/^#\/?/, "");
  const [pathPart, queryPart = ""] = cleaned.split("?");
  const segments = pathPart.split("/").filter(Boolean);
  const params = new URLSearchParams(queryPart);

  if (segments[0] === "endpoints") {
    return { page: "endpoints" };
  }
  if (segments[0] === "events") {
    return {
      page: "events",
      status: (params.get("status") as EventStatus | null) ?? "",
      endpointId: params.get("endpoint_id") ?? "",
      selectedId: segments[1] ?? null,
    };
  }
  if (segments[0] === "patches") {
    return {
      page: "patches",
      status: (params.get("status") as SchemaPatchStatus | null) ?? "",
      selectedId: segments[1] ?? null,
    };
  }
  return { page: "overview" };
}

const NAV_ITEMS = [
  { key: "overview", label: "Overview", hash: "#/overview", icon: LayoutDashboard },
  { key: "endpoints", label: "Endpoints", hash: "#/endpoints", icon: Webhook },
  { key: "events", label: "Events", hash: "#/events", icon: Activity },
  { key: "patches", label: "Schema Patches", hash: "#/patches", icon: GitPullRequest },
] as const;

export default function App() {
  const [route, setRoute] = useState<RouteState>(() => parseHash(window.location.hash));
  const [refreshToken, setRefreshToken] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);

  const navigate = useCallback((hash: string) => {
    window.location.hash = hash;
    setRoute(parseHash(hash));
  }, []);

  useEffect(() => {
    function onHashChange() {
      setRoute(parseHash(window.location.hash));
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const triggerRefresh = useCallback(() => {
    setRefreshToken((n) => n + 1);
  }, []);

  useEffect(() => {
    void api
      .getHealth()
      .then(setHealth)
      .catch(() => setHealth({ status: "degraded", postgres: false, redis: false }));
  }, [refreshToken]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(triggerRefresh, 5000);
    return () => window.clearInterval(id);
  }, [autoRefresh, triggerRefresh]);

  const healthOk = health?.status === "ok";

  return (
    <div className="flex min-h-screen bg-zinc-950 text-zinc-100">
      {/* Sidebar */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
        <div className="flex items-center gap-2.5 border-b border-zinc-800 px-5 py-4">
          <ShieldCheck className="h-5 w-5 text-teal-400" />
          <div>
            <div className="text-sm font-semibold tracking-tight text-zinc-100">HookGuard</div>
            <div className="text-[11px] text-zinc-500">Operator Dashboard</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map(({ key, label, hash, icon: Icon }) => {
            const active = route.page === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => navigate(hash)}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition ${
                  active
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? "text-teal-400" : "text-zinc-500"}`} />
                {label}
              </button>
            );
          })}
        </nav>

        <div className="space-y-2 border-t border-zinc-800 p-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-zinc-500">Backend</span>
            <span
              className={`inline-flex items-center gap-1.5 font-mono font-medium ${
                health === null
                  ? "text-zinc-500"
                  : healthOk
                    ? "text-emerald-400"
                    : "text-rose-400"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  health === null ? "bg-zinc-600" : healthOk ? "bg-emerald-400" : "bg-rose-400"
                }`}
              />
              {health === null ? "checking" : health.status}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-end gap-3 border-b border-zinc-800 bg-zinc-950/90 px-6 py-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="h-3.5 w-3.5 accent-teal-500"
            />
            Auto-refresh (5s)
          </label>
          <button
            type="button"
            onClick={triggerRefresh}
            className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-6">
          {route.page === "overview" ? (
            <OverviewPage
              refreshToken={refreshToken}
              health={health}
              onNavigate={navigate}
            />
          ) : null}
          {route.page === "endpoints" ? (
            <EndpointsPage
              refreshToken={refreshToken}
              onEndpointsChanged={triggerRefresh}
            />
          ) : null}
          {route.page === "events" ? (
            <EventsPage
              refreshToken={refreshToken}
              initialStatus={route.status}
              initialEndpointId={route.endpointId}
              selectedEventId={route.selectedId}
              onNavigate={navigate}
            />
          ) : null}
          {route.page === "patches" ? (
            <SchemaPatchesPage
              refreshToken={refreshToken}
              initialStatus={route.status}
              selectedPatchId={route.selectedId}
              onNavigate={navigate}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}
