import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { copyToClipboard, prettyJson } from "../lib/format";
import { ActionButton, type ActionState } from "./MotionPrimitives";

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
  const [copyState, setCopyState] = useState<ActionState>("idle");
  const timerRef = useRef<number | null>(null);
  const formatted = prettyJson(value);
  const lineCount = formatted ? formatted.split("\n").length : 0;
  const byteCount = new TextEncoder().encode(formatted).length;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const frameClass =
    accent === "patched"
      ? "border-[#333333] border-l-2 border-l-white bg-[#050505]"
      : accent === "error"
        ? "border-dashed border-[#525252] bg-[#050505]"
        : "border-[#1F1F1F] bg-[#050505]";

  async function handleCopy() {
    const ok = await copyToClipboard(formatted);
    setCopyState(ok ? "success" : "error");
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopyState("idle"), 1200);
  }

  return (
    <div className={`overflow-hidden rounded-[4px] border ${frameClass}`}>
      <div className="flex items-center justify-between gap-2 border-b border-[#1F1F1F] bg-[#0A0A0A] px-3 py-1.5">
        <span className="truncate font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-[#A1A1A1]">
          {title ?? "JSON"}
        </span>
        <div className="flex shrink-0 items-center gap-2.5">
          <span className="font-mono text-[10px] text-[#666666]">
            {lineCount}L · {byteCount}B
          </span>
          <ActionButton
            type="button"
            variant="subtle"
            state={copyState}
            successLabel="Copied"
            errorLabel="Failed"
            onClick={handleCopy}
            className="min-w-[64px] rounded-[4px] px-1.5 py-0.5 font-mono text-[10px]"
          >
            <Copy className="h-3 w-3" />
            Copy
          </ActionButton>
        </div>
      </div>
      <pre
        className={`${maxHeightClass} overflow-auto p-3 font-mono text-[12px] leading-relaxed text-[#E5E5E5]`}
      >
        {formatted}
      </pre>
    </div>
  );
}
