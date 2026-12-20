import { AlertCircle, X } from "lucide-react";

interface ErrorBannerProps {
  status?: number | null;
  message: string;
  onDismiss?: () => void;
}

export function ErrorBanner({ status, message, onDismiss }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-md border border-rose-500/40 bg-rose-950/50 px-3.5 py-2.5 text-sm text-rose-200"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
      <div className="min-w-0 flex-1 break-words">
        {status ? (
          <span className="mr-2 rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-xs font-semibold text-rose-300">
            HTTP {status}
          </span>
        ) : null}
        <span>{message}</span>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20 hover:text-rose-100"
          aria-label="Dismiss error"
        >
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}
