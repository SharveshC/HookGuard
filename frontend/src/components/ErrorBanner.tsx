import { X } from "lucide-react";

interface ErrorBannerProps {
  status?: number | null;
  message: string;
  onDismiss?: () => void;
}

export function ErrorBanner({ status, message, onDismiss }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="flex items-start gap-3 border border-[#262626] border-l-2 border-l-white bg-[#0D0D0D] px-3.5 py-2.5 text-[13px] text-[#EDEDED]"
    >
      <div className="min-w-0 flex-1 break-words leading-relaxed">
        <span className="mr-2 inline-block rounded-[4px] bg-white px-1.5 py-px font-mono text-[10px] font-semibold uppercase tracking-wider text-black">
          {status ? `HTTP ${status}` : "ERROR"}
        </span>
        <span>{message}</span>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-[4px] p-0.5 text-[#737373] transition-colors hover:bg-[#171717] hover:text-white"
          aria-label="Dismiss error"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}
