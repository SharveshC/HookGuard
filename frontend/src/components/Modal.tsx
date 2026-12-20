import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

interface ModalProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  variant?: "drawer" | "dialog";
  wide?: boolean;
  children: ReactNode;
}

export function Modal({
  title,
  subtitle,
  onClose,
  variant = "dialog",
  wide = false,
  children,
}: ModalProps) {
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  if (variant === "drawer") {
    return (
      <div className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-[1px]">
        <div className="flex-1" onClick={onClose} />
        <div
          role="dialog"
          aria-modal="true"
          className={`flex h-full w-full flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl ${
            wide ? "max-w-4xl" : "max-w-2xl"
          }`}
        >
          <div className="flex items-start justify-between gap-4 border-b border-zinc-800 px-5 py-4">
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-zinc-100">{title}</h2>
              {subtitle ? (
                <p className="mt-0.5 truncate font-mono text-xs text-zinc-400">{subtitle}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close panel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-5">{children}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        className={`relative z-10 flex max-h-[90vh] w-full flex-col rounded-lg border border-zinc-800 bg-zinc-950 shadow-2xl ${
          wide ? "max-w-2xl" : "max-w-lg"
        }`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-zinc-800 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-zinc-100">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-xs text-zinc-400">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}
