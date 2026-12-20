import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { Check, Loader2, Search, X } from "lucide-react";
import { useMagnetic, usePrefersReducedMotion } from "../lib/motion";

/* -------------------------------------------------------------------------- */
/* 1. SquashSwitch                                                            */
/* -------------------------------------------------------------------------- */

interface SquashSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  ariaLabel?: string;
}

export function SquashSwitch({ checked, onChange, label, ariaLabel }: SquashSwitchProps) {
  const [squashing, setSquashing] = useState(false);
  const timerRef = useRef<number | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  function handleToggle() {
    if (!reducedMotion) {
      setSquashing(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setSquashing(false), 180);
    }
    onChange(!checked);
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? label}
      onClick={handleToggle}
      className="group inline-flex h-7 items-center gap-2 rounded-[6px] border border-[#262626] bg-[#0A0A0A] px-2.5 text-[12px] text-[#A1A1A1] transition-colors hover:border-[#333333] hover:text-white"
    >
      <span
        aria-hidden="true"
        className={`relative inline-flex h-3.5 w-6 items-center rounded-full border transition-colors duration-150 ${
          checked ? "border-white bg-white" : "border-[#333333] bg-[#141414]"
        }`}
      >
        <span
          className={`hg-switch-thumb h-2.5 w-2.5 rounded-full ${
            checked ? "bg-black" : "bg-[#737373] group-hover:bg-[#A1A1A1]"
          }`}
          data-checked={checked ? "true" : "false"}
          data-squash={squashing ? "true" : "false"}
        />
      </span>
      {label ? <span className="font-mono text-[11px]">{label}</span> : null}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. HoldToConfirmButton                                                     */
/* -------------------------------------------------------------------------- */

interface HoldToConfirmButtonProps {
  label: string;
  holdingLabel?: string;
  durationMs?: number;
  disabled?: boolean;
  onConfirm: () => void;
  className?: string;
}

export function HoldToConfirmButton({
  label,
  holdingLabel,
  durationMs = 850,
  disabled = false,
  onConfirm,
  className = "",
}: HoldToConfirmButtonProps) {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const rafRef = useRef(0);
  const startRef = useRef(0);
  const completedRef = useRef(false);
  const activeRef = useRef(false);

  const cancel = useCallback(() => {
    activeRef.current = false;
    completedRef.current = false;
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    setHolding(false);
    setProgress(0);
  }, []);

  const step = useCallback(
    (now: number) => {
      if (!activeRef.current) return;
      const elapsed = now - startRef.current;
      const ratio = Math.min(1, elapsed / durationMs);
      setProgress(ratio);
      if (ratio >= 1 && !completedRef.current) {
        completedRef.current = true;
        activeRef.current = false;
        rafRef.current = 0;
        setHolding(false);
        setProgress(0);
        onConfirm();
        return;
      }
      rafRef.current = window.requestAnimationFrame(step);
    },
    [durationMs, onConfirm],
  );

  const begin = useCallback(() => {
    if (disabled || activeRef.current) return;
    activeRef.current = true;
    completedRef.current = false;
    startRef.current = performance.now();
    setHolding(true);
    rafRef.current = window.requestAnimationFrame(step);
  }, [disabled, step]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) cancel();
    };
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", onVisibility);
      cancel();
    };
  }, [cancel]);

  useEffect(() => {
    if (disabled) cancel();
  }, [disabled, cancel]);

  const text = holding ? (holdingLabel ?? label) : label;

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        begin();
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onBlur={cancel}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          if (e.repeat) return;
          begin();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          cancel();
        }
      }}
      className={`relative inline-flex h-7 select-none items-center justify-center overflow-hidden rounded-[6px] border border-[#262626] bg-black px-3 text-[12px] font-medium text-[#EDEDED] transition-colors hover:border-[#525252] disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
    >
      <span className="relative z-10 whitespace-nowrap">{text}</span>
      {/* Solid #FFFFFF sweep layer with duplicated #000000 label clipped in lockstep */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-white text-black"
        style={{ clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)` }}
      >
        <span className="whitespace-nowrap">{text}</span>
      </span>
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* 3 & 6. ActionButton (Magnetic optional + Button-to-Progress states)        */
/* -------------------------------------------------------------------------- */

export type ActionState = "idle" | "loading" | "success" | "error";

interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  state?: ActionState;
  variant?: "primary" | "secondary" | "subtle";
  magnetic?: boolean;
  loadingLabel?: string;
  successLabel?: string;
  errorLabel?: string;
  children: ReactNode;
}

export function ActionButton({
  state = "idle",
  variant = "secondary",
  magnetic = false,
  loadingLabel,
  successLabel,
  errorLabel,
  className = "",
  disabled,
  children,
  onPointerMove,
  onPointerLeave,
  ...rest
}: ActionButtonProps) {
  const mag = useMagnetic<HTMLButtonElement>(3);

  const variantClass =
    variant === "primary"
      ? "bg-white text-black border border-white hover:bg-[#E5E5E5]"
      : variant === "subtle"
        ? "bg-black text-[#A1A1A1] border border-[#262626] hover:border-[#404040] hover:text-white"
        : "bg-[#0A0A0A] text-[#EDEDED] border border-[#262626] hover:border-[#404040] hover:bg-[#141414]";

  const isDisabled = disabled || state === "loading";

  return (
    <button
      ref={magnetic ? mag.ref : undefined}
      disabled={isDisabled}
      onPointerMove={(e) => {
        if (magnetic) mag.onPointerMove(e);
        onPointerMove?.(e);
      }}
      onPointerLeave={(e) => {
        if (magnetic) mag.onPointerLeave();
        onPointerLeave?.(e);
      }}
      className={`relative inline-flex items-center justify-center gap-1.5 overflow-hidden rounded-[6px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${variantClass} ${className}`}
      {...rest}
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        {state === "loading" ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{loadingLabel ?? children}</span>
          </>
        ) : state === "success" ? (
          <>
            <Check className="h-3.5 w-3.5 hg-pop-in" />
            <span>{successLabel ?? children}</span>
          </>
        ) : state === "error" ? (
          <>
            <X className="h-3.5 w-3.5 hg-pop-in" />
            <span>{errorLabel ?? children}</span>
          </>
        ) : (
          children
        )}
      </span>
      {state === "loading" ? (
        <span
          aria-hidden="true"
          className={`hg-btn-progress pointer-events-none absolute inset-x-0 bottom-0 h-[2px] ${
            variant === "primary" ? "bg-black" : "bg-white"
          }`}
        />
      ) : null}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Skeleton                                                                */
/* -------------------------------------------------------------------------- */

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`hg-skeleton rounded-[4px] ${className}`} />;
}

/* -------------------------------------------------------------------------- */
/* 8. ExpandableSearch                                                        */
/* -------------------------------------------------------------------------- */

interface ExpandableSearchProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  enableShortcut?: boolean;
}

export function ExpandableSearch({
  value,
  onChange,
  placeholder,
  ariaLabel,
  enableShortcut = true,
}: ExpandableSearchProps) {
  const [expanded, setExpanded] = useState(Boolean(value));
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (value) setExpanded(true);
  }, [value]);

  useEffect(() => {
    if (!enableShortcut) return;
    function onGlobalKeyDown(event: KeyboardEvent) {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      setExpanded(true);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [enableShortcut]);

  function openAndFocus() {
    setExpanded(true);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }

  return (
    <div
      className={`hg-search-shell relative flex h-8 items-center overflow-hidden rounded-[6px] border bg-[#0A0A0A] transition-colors ${
        expanded
          ? "w-64 border-[#333333] sm:w-72"
          : "w-8 border-[#262626] hover:border-[#404040]"
      }`}
    >
      <button
        type="button"
        onClick={openAndFocus}
        aria-label={ariaLabel}
        title={`${ariaLabel} (/)`}
        className="flex h-full w-8 shrink-0 items-center justify-center text-[#A1A1A1] hover:text-white"
      >
        <Search className="h-3.5 w-3.5" />
      </button>
      <input
        ref={inputRef}
        type="text"
        value={value}
        tabIndex={expanded ? 0 : -1}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => {
          if (!value.trim()) setExpanded(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            if (value) {
              onChange("");
            } else {
              setExpanded(false);
              inputRef.current?.blur();
            }
          }
        }}
        className={`h-full min-w-0 flex-1 bg-transparent pr-2 font-mono text-[12px] text-white placeholder-[#525252] focus:outline-none ${
          expanded ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      {expanded && value ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
          aria-label="Clear search"
          className="flex h-full w-6 shrink-0 items-center justify-center text-[#666666] hover:text-white"
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 10. LiquidHeartButton (Pure Monochrome SVG + Scoped Goo Filter)            */
/* -------------------------------------------------------------------------- */

interface LiquidHeartButtonProps {
  active: boolean;
  onToggle: () => void;
}

export function LiquidHeartButton({ active, onToggle }: LiquidHeartButtonProps) {
  const reactId = useId();
  const filterId = `hg-goo-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [bursting, setBursting] = useState(false);
  const reducedMotion = usePrefersReducedMotion();

  function handleClick() {
    if (!active && !reducedMotion) {
      setBursting(true);
      window.setTimeout(() => setBursting(false), 520);
    }
    onToggle();
  }

  const label = active ? "Unpin endpoint" : "Pin endpoint";

  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      title={label}
      onClick={handleClick}
      className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] border border-transparent text-[#666666] transition-colors hover:border-[#262626] hover:bg-[#141414] hover:text-white"
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 28 28"
        fill="none"
        className="overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <filter id={filterId}>
            <feGaussianBlur in="SourceGraphic" stdDeviation="1.4" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7"
              result="goo"
            />
            <feComposite in="SourceGraphic" in2="goo" operator="atop" />
          </filter>
        </defs>

        <g filter={bursting ? `url(#${filterId})` : undefined}>
          {bursting ? (
            <>
              <circle cx="14" cy="14" r="2.2" fill="#FFFFFF" className="hg-drop-1" />
              <circle cx="14" cy="14" r="2" fill="#FFFFFF" className="hg-drop-2" />
              <circle cx="14" cy="14" r="1.8" fill="#FFFFFF" className="hg-drop-3" />
              <circle cx="14" cy="14" r="1.8" fill="#FFFFFF" className="hg-drop-4" />
            </>
          ) : null}

          <path
            d="M14 22.2c-.3 0-.6-.1-.8-.3l-6.1-5.8C5 14.1 5 10.7 7.1 8.8c1.9-1.8 4.9-1.5 6.6.6l.3.4.3-.4c1.7-2.1 4.7-2.4 6.6-.6 2.1 1.9 2.1 5.3 0 7.3l-6.1 5.8c-.2.2-.5.3-.8.3Z"
            fill={active ? "#FFFFFF" : "transparent"}
            stroke={active ? "#FFFFFF" : "currentColor"}
            strokeWidth="1.6"
            className={active ? "hg-heart-pop" : ""}
          />
        </g>
      </svg>
    </button>
  );
}
