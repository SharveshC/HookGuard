import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyToClipboard, prettyJson } from "../lib/format";

interface JsonBlockProps {
  title?: string;
  value: unknown;
  accent?: "default" | "patched" | "error";
  maxHeightClass?: string;
}

export function JsonBlock({
  title,
  value,
  accent = "default",
  maxHeightClass = "max-h-72",
}: JsonBlockProps) {
  const [copied, setCopied] = useState(false);
  const formatted = prettyJson(value);

  const borderClass =
    accent === "patched"
      ? "border-teal-500/40 bg-teal-950/20"
      : accent === "error"
        ? "border-rose-500/40 bg-rose-950/20"
        : "border-zinc-800 bg-zinc-900/80";

  async function handleCopy() {
    const ok = await copyToClipboard(formatted);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  return (
    <div className={`overflow-hidden rounded-md border ${borderClass}`}>
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-3 py-1.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
          {title ?? "JSON"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className={`${maxHeightClass} overflow-auto p-3 text-xs leading-relaxed text-zinc-200`}>
        {formatted}
      </pre>
    </div>
  );
}
