import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

interface ModalProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  variant?: "drawer" | "dialog";
  wide?: boolean;
  originRect?: DOMRect | null;
  children: ReactNode;
}

export function Modal({
  title,
  subtitle,
  onClose,
  variant = "dialog",
  wide = false,
  originRect = null,
  children,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [transformOrigin, setTransformOrigin] = useState("50% 50%");

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  useLayoutEffect(() => {
    if (variant !== "dialog" || !originRect || !panelRef.current) {
      setTransformOrigin("50% 50%");
      return;
    }
    const panelRect = panelRef.current.getBoundingClientRect();
    const ox = originRect.left + originRect.width / 2 - panelRect.left;
    const oy = originRect.top + originRect.height / 2 - panelRect.top;
    setTransformOrigin(`${ox.toFixed(1)}px ${oy.toFixed(1)}px`);
  }, [originRect, variant]);

  if (variant === "drawer") {
    return (
      <div className="hg-backdrop-enter fixed inset-0 z-50 flex justify-end bg-black/75">
        <div className="flex-1" onClick={onClose} />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          className={`hg-drawer-enter flex h-full w-full flex-col border-l border-[#1F1F1F] bg-[#0A0A0A] ${
            wide ? "max-w-4xl" : "max-w-2xl"
          }`}
        >
          <div className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#1F1F1F] bg-[#050505] px-5">
            <div className="min-w-0">
              <h2 className="truncate text-[14px] font-medium tracking-[-0.015em] text-white">
                {title}
              </h2>
              {subtitle ? (
                <p className="truncate font-mono text-[11px] text-[#666666]">{subtitle}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-[4px] border border-[#262626] bg-black p-1 text-[#A1A1A1] transition-colors hover:border-[#404040] hover:text-white"
              aria-label="Close panel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-5">{children}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="hg-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="fixed inset-0" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        style={{ transformOrigin }}
        className={`hg-dialog-enter relative z-10 flex max-h-[90vh] w-full flex-col rounded-[6px] border border-[#262626] bg-[#0A0A0A] ${
          wide ? "max-w-2xl" : "max-w-lg"
        }`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#1F1F1F] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-[15px] font-medium tracking-[-0.015em] text-white">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-[12px] text-[#A1A1A1]">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[4px] border border-[#262626] bg-black p-1 text-[#A1A1A1] transition-colors hover:border-[#404040] hover:text-white"
            aria-label="Close dialog"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}
