import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  GitPullRequest,
  KeyRound,
  LayoutDashboard,
  Menu,
  RefreshCw,
  Webhook,
  X,
} from "lucide-react";
import {
  api,
  getAdminApiKey,
  setAdminApiKey,
  setUnauthorizedHandler,
} from "./lib/api";
import { useGlidingIndicator } from "./lib/motion";
import type { EventStatus, HealthResponse, SchemaPatchStatus } from "./types/api";
import { Modal } from "./components/Modal";
import {
  ActionButton,
  HoldToConfirmButton,
  SquashSwitch,
  type ActionState,
} from "./components/MotionPrimitives";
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

const PAGE_TITLES: Record<RouteState["page"], string> = {
  overview: "Overview",
  endpoints: "Endpoints",
  events: "Events",
  patches: "Schema Patches",
};

function ServiceHealthRow({ label, up }: { label: string; up: boolean | null }) {
  return (
    <div className="flex items-center justify-between text-[12px]">
      <span className="text-[#A1A1A1]">{label}</span>
      {up === null ? (
        <span className="font-mono text-[11px] text-[#666666]">—</span>
      ) : up ? (
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-white">
          <span aria-hidden="true">●</span>
          <span>OK</span>
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
          <span className="text-[#A1A1A1]" aria-hidden="true">
            ○
          </span>
          <span className="rounded-[4px] bg-white px-1.5 py-px text-[10px] font-semibold tracking-wider text-black">
            DOWN
          </span>
        </span>
      )}
    </div>
  );
}

function SidebarNav({
  activeKey,
  onNavigate,
}: {
  activeKey: RouteState["page"];
  onNavigate: (hash: string) => void;
}) {
  const navRef = useRef<HTMLDivElement | null>(null);
  const indicator = useGlidingIndicator(navRef, activeKey);

  return (
    <nav className="flex-1 px-2 py-3" aria-label="Primary navigation">
      <div className="mb-2 px-2.5 text-[10px] font-medium uppercase tracking-[0.06em] text-[#666666]">
        Console
      </div>
      <div ref={navRef} className="relative space-y-0.5">
        {/* Gliding 2px white left indicator */}
        {indicator.visible ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 z-10 w-[2px] bg-white"
            style={{
              height: `${Math.max(16, indicator.height - 8)}px`,
              transform: `translate3d(0, ${indicator.y + 4}px, 0)`,
              transition: indicator.ready
                ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), height 220ms cubic-bezier(0.22, 1, 0.36, 1)"
                : "none",
            }}
          />
        ) : null}

        {NAV_ITEMS.map(({ key, label, hash, icon: Icon }) => {
          const active = activeKey === key;
          return (
            <button
              key={key}
              type="button"
              data-glide-key={key}
              onClick={() => onNavigate(hash)}
              className={`relative flex w-full items-center gap-2.5 rounded-[4px] px-2.5 py-1.5 text-[13px] transition-colors ${
                active
                  ? "bg-[#111111] font-medium text-white"
                  : "text-[#A1A1A1] hover:bg-[#0D0D0D] hover:text-white"
              }`}
            >
              <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? "text-white" : "text-[#666666]"}`} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

export default function App() {
  const [route, setRoute] = useState<RouteState>(() => parseHash(window.location.hash));
  const [refreshToken, setRefreshToken] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authOriginRect, setAuthOriginRect] = useState<DOMRect | null>(null);
  const [authReason, setAuthReason] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState(() => getAdminApiKey());
  const [hasSavedKey, setHasSavedKey] = useState(() => Boolean(getAdminApiKey()));
  const [saveKeyState, setSaveKeyState] = useState<ActionState>("idle");
  const saveTimerRef = useRef<number | null>(null);

  const navigate = useCallback((hash: string) => {
    window.location.hash = hash;
    setRoute(parseHash(hash));
    setMobileNavOpen(false);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler((detail) => {
      setAuthReason(detail);
      setApiKeyDraft(getAdminApiKey());
      setAuthOriginRect(null);
      setAuthModalOpen(true);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    function onHashChange() {
      setRoute(parseHash(window.location.hash));
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const triggerRefresh = useCallback(() => {
    setRefreshToken((n) => n + 1);
  }, []);

  function openAuthModal(triggerEl?: HTMLElement | null) {
    setAuthReason(null);
    setSaveKeyState("idle");
    setApiKeyDraft(getAdminApiKey());
    setAuthOriginRect(triggerEl ? triggerEl.getBoundingClientRect() : null);
    setAuthModalOpen(true);
    setMobileNavOpen(false);
  }

  function handleSaveApiKey(event: FormEvent) {
    event.preventDefault();
    setSaveKeyState("loading");
    setAdminApiKey(apiKeyDraft);
    setHasSavedKey(Boolean(apiKeyDraft.trim()));
    setAuthReason(null);
    setSaveKeyState("success");
    triggerRefresh();
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      setSaveKeyState("idle");
      setAuthModalOpen(false);
    }, 360);
  }

  function handleClearApiKey() {
    setAdminApiKey("");
    setApiKeyDraft("");
    setHasSavedKey(false);
    setAuthReason(null);
    setSaveKeyState("idle");
    setAuthModalOpen(false);
    triggerRefresh();
  }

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

  const breadcrumbSuffix =
    route.page === "events" && route.selectedId
      ? route.selectedId.slice(0, 8)
      : route.page === "patches" && route.selectedId
        ? route.selectedId.slice(0, 8)
        : null;

  const renderSidebarContent = () => (
    <>
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#1F1F1F] px-4">
        <button
          type="button"
          onClick={() => navigate("#/overview")}
          className="flex items-center gap-2 text-left"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-4 w-4 items-center justify-center border border-white bg-black"
          >
            <span className="h-1.5 w-1.5 bg-white" />
          </span>
          <span className="text-[13px] font-semibold tracking-[-0.02em] text-white">
            HookGuard
          </span>
          <span className="rounded-[4px] border border-[#262626] bg-[#0A0A0A] px-1.5 py-px font-mono text-[10px] text-[#A1A1A1]">
            v0.6.0
          </span>
        </button>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="rounded-[4px] p-1 text-[#A1A1A1] hover:bg-[#111111] hover:text-white lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <SidebarNav activeKey={route.page} onNavigate={navigate} />

      <div className="shrink-0 border-t border-[#1F1F1F] p-3.5">
        <div className="mb-2.5 text-[10px] font-medium uppercase tracking-[0.06em] text-[#666666]">
          Infrastructure
        </div>
        <div className="space-y-1.5">
          <ServiceHealthRow label="Postgres" up={health ? health.postgres : null} />
          <ServiceHealthRow label="Redis" up={health ? health.redis : null} />
        </div>

        <button
          type="button"
          onClick={(e) => openAuthModal(e.currentTarget)}
          className={`mt-3.5 flex w-full items-center justify-between rounded-[6px] border px-2.5 py-1.5 text-[12px] transition-colors ${
            hasSavedKey
              ? "border-[#525252] bg-[#141414] text-white hover:bg-[#1A1A1A]"
              : "border-[#262626] bg-[#0A0A0A] text-[#A1A1A1] hover:border-[#333333] hover:text-white"
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <KeyRound className="h-3.5 w-3.5" />
            API Key
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#666666]">
            {hasSavedKey ? "SET" : "OFF"}
          </span>
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-black text-white">
      {/* Desktop fixed 220px sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[220px] flex-col border-r border-[#1F1F1F] bg-[#050505] lg:flex">
        {renderSidebarContent()}
      </aside>

      {/* Mobile slide-in sidebar */}
      {mobileNavOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="hg-backdrop-enter fixed inset-0 bg-black/75" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative z-10 flex w-[220px] flex-col border-r border-[#1F1F1F] bg-[#050505]">
            {renderSidebarContent()}
          </aside>
        </div>
      ) : null}

      {/* Main area */}
      <div className="flex min-h-screen min-w-0 flex-col lg:pl-[220px]">
        <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between border-b border-[#1F1F1F] bg-black px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-[4px] border border-[#262626] bg-[#0A0A0A] p-1 text-[#A1A1A1] hover:text-white lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-[13px]">
              <span className="text-[#666666]">HookGuard</span>
              <span className="text-[#333333]">/</span>
              <span className="truncate font-medium text-white">{PAGE_TITLES[route.page]}</span>
              {breadcrumbSuffix ? (
                <>
                  <span className="text-[#333333]">/</span>
                  <span className="font-mono text-[12px] text-[#A1A1A1]">{breadcrumbSuffix}</span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <SquashSwitch
              checked={autoRefresh}
              onChange={setAutoRefresh}
              label="5s"
              ariaLabel="Toggle 5 second auto-refresh"
            />

            <button
              type="button"
              onClick={(e) => openAuthModal(e.currentTarget)}
              title={hasSavedKey ? "Admin API key configured" : "Set Admin API key"}
              className={`inline-flex h-7 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] transition-colors ${
                hasSavedKey
                  ? "border-[#525252] bg-[#141414] text-white hover:bg-[#1F1F1F]"
                  : "border-[#262626] bg-[#0A0A0A] text-[#EDEDED] hover:border-[#333333] hover:bg-[#111111]"
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Key</span>
            </button>

            <ActionButton
              type="button"
              magnetic
              variant="secondary"
              onClick={triggerRefresh}
              className="h-7 px-2.5 text-[12px]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Refresh</span>
            </ActionButton>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6">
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

      {authModalOpen ? (
        <Modal
          title="Admin API Key"
          subtitle="Stored in sessionStorage for this tab only and sent as X-API-Key on /api/* requests."
          originRect={authOriginRect}
          onClose={() => setAuthModalOpen(false)}
        >
          <form onSubmit={handleSaveApiKey} className="space-y-4">
            {authReason ? (
              <div className="border-l-2 border-white bg-[#0D0D0D] px-3 py-2 text-[12px] text-[#E5E5E5]">
                <span className="mr-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-white">
                  401 AUTH
                </span>
                {authReason}
              </div>
            ) : null}
            <label className="block text-[12px] text-[#A1A1A1]">
              <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.06em] text-[#666666]">
                X-API-Key
              </span>
              <input
                type="password"
                autoFocus
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder="Enter ADMIN_API_KEY (leave blank if auth is disabled)"
                className="w-full rounded-[6px] border border-[#262626] bg-black px-3 py-2 font-mono text-[12px] text-white placeholder-[#525252] focus:border-[#525252]"
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1F1F1F] pt-4">
              <HoldToConfirmButton
                label="Hold to Clear"
                holdingLabel="Keep holding…"
                disabled={!hasSavedKey}
                onConfirm={handleClearApiKey}
                className="min-w-[116px]"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(false)}
                  className="rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-3 py-1.5 text-[12px] text-[#EDEDED] hover:border-[#333333] hover:bg-[#111111]"
                >
                  Cancel
                </button>
                <ActionButton
                  type="submit"
                  variant="primary"
                  state={saveKeyState}
                  loadingLabel="Saving…"
                  successLabel="Saved"
                  className="h-7 min-w-[116px] px-3.5 text-[12px]"
                >
                  Save &amp; Reload
                </ActionButton>
              </div>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
