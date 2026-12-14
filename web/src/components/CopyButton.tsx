"use client";

import { useState } from "react";
import { type AnalyticsProperties, trackEvent } from "@/lib/analytics";

export function CopyButton({
  text,
  label = "Copy",
  analyticsEvent = "copy_clicked",
  analyticsProperties,
}: {
  text: string;
  label?: string;
  analyticsEvent?: string;
  analyticsProperties?: AnalyticsProperties;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      trackEvent(analyticsEvent, analyticsProperties);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="rounded-[3px] border border-[var(--line)] bg-[var(--paper-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-2)] hover:border-[var(--forest)] hover:bg-[var(--paper-note)] hover:text-[var(--forest)]"
    >
      {copied ? "Copied" : label}
    </button>
  );
}
