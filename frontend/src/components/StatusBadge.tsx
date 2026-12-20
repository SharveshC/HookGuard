import type { DriftMode, EventStatus, SchemaPatchStatus } from "../types/api";

const EVENT_STATUS_META: Record<
  EventStatus,
  { glyph: string; className: string; glyphClass: string }
> = {
  DELIVERED: {
    glyph: "●",
    className: "border-transparent bg-transparent px-0 text-white",
    glyphClass: "text-white",
  },
  PENDING: {
    glyph: "○",
    className: "border-[#1F1F1F] bg-black text-[#A1A1A1]",
    glyphClass: "text-[#A1A1A1]",
  },
  RETRYING: {
    glyph: "◐",
    className: "border-[#333333] bg-[#0A0A0A] text-[#D4D4D4]",
    glyphClass: "text-[#D4D4D4]",
  },
  DRIFT_DETECTED: {
    glyph: "◇",
    className: "border-dashed border-[#525252] bg-black text-[#D4D4D4]",
    glyphClass: "text-[#D4D4D4]",
  },
  QUARANTINED: {
    glyph: "▪",
    className: "border-[#525252] bg-[#141414] text-white",
    glyphClass: "text-white",
  },
  DLQ: {
    glyph: "■",
    className: "border-white bg-white font-semibold text-black",
    glyphClass: "text-black",
  },
};

const PATCH_STATUS_META: Record<
  SchemaPatchStatus,
  { glyph: string; className: string }
> = {
  PENDING_REVIEW: {
    glyph: "○",
    className: "border-white bg-black text-white",
  },
  APPROVED: {
    glyph: "●",
    className: "border-[#333333] bg-[#141414] text-[#E5E5E5]",
  },
  REJECTED: {
    glyph: "×",
    className: "border-dashed border-[#333333] bg-black text-[#737373]",
  },
};

const DRIFT_MODE_META: Record<DriftMode, string> = {
  AUTO_APPLY: "border-[#525252] bg-[#141414] text-white",
  QUARANTINE: "border-[#262626] bg-[#0A0A0A] text-[#A1A1A1]",
};

export function EventStatusBadge({ status }: { status: EventStatus }) {
  const meta = EVENT_STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] tracking-[0.04em] ${meta.className}`}
    >
      <span aria-hidden="true" className={`leading-none ${meta.glyphClass}`}>
        {meta.glyph}
      </span>
      <span>{status}</span>
    </span>
  );
}

export function PatchStatusBadge({ status }: { status: SchemaPatchStatus }) {
  const meta = PATCH_STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] tracking-[0.04em] ${meta.className}`}
    >
      <span aria-hidden="true" className="leading-none">
        {meta.glyph}
      </span>
      <span>{status}</span>
    </span>
  );
}

export function DriftModeBadge({ mode }: { mode: DriftMode }) {
  return (
    <span
      className={`inline-flex items-center rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] tracking-[0.04em] ${DRIFT_MODE_META[mode]}`}
    >
      {mode}
    </span>
  );
}

export function ActiveBadge({ active }: { active: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-mono text-[11px] ${
        active ? "text-white" : "text-[#8A8A8A]"
      }`}
    >
      <span aria-hidden="true" className="leading-none">
        {active ? "●" : "○"}
      </span>
      <span>{active ? "Active" : "Inactive"}</span>
    </span>
  );
}
