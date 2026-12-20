import type { DriftMode, EventStatus, SchemaPatchStatus } from "../types/api";

const EVENT_STATUS_STYLES: Record<EventStatus, string> = {
  PENDING: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  RETRYING: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  DELIVERED: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  DLQ: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  DRIFT_DETECTED: "bg-orange-500/15 text-orange-300 border-orange-500/30",
  QUARANTINED: "bg-purple-500/15 text-purple-300 border-purple-500/30",
};

const PATCH_STATUS_STYLES: Record<SchemaPatchStatus, string> = {
  PENDING_REVIEW: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  APPROVED: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  REJECTED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
};

const DRIFT_MODE_STYLES: Record<DriftMode, string> = {
  AUTO_APPLY: "bg-teal-500/15 text-teal-300 border-teal-500/30",
  QUARANTINE: "bg-zinc-700/40 text-zinc-200 border-zinc-600/50",
};

export function EventStatusBadge({ status }: { status: EventStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium tracking-wide ${EVENT_STATUS_STYLES[status]}`}
    >
      {status}
    </span>
  );
}

export function PatchStatusBadge({ status }: { status: SchemaPatchStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium tracking-wide ${PATCH_STATUS_STYLES[status]}`}
    >
      {status}
    </span>
  );
}

export function DriftModeBadge({ mode }: { mode: DriftMode }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium tracking-wide ${DRIFT_MODE_STYLES[mode]}`}
    >
      {mode}
    </span>
  );
}

export function ActiveBadge({ active }: { active: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium ${
        active
          ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
          : "border-zinc-700 bg-zinc-800 text-zinc-400"
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${active ? "bg-emerald-400" : "bg-zinc-500"}`} />
      {active ? "Active" : "Inactive"}
    </span>
  );
}
