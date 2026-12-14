"use client";

import { forwardRef, useEffect, useId, useMemo, useRef, useState } from "react";
import { externalLinkRel } from "@/lib/client-info";
import { shortlistSizePayload, trackDiscovery } from "@/lib/discovery-analytics";
import {
  buildPromptPacket,
  PROMPT_STYLES,
  RESEARCH_LABEL,
  type ChecklistItem,
  type PromptStyle,
} from "@/lib/discovery-prompt";
import type { DiscoverySchool, DiscoveryWeights, NetPriceBracket } from "@/lib/discovery-types";
import { RadioSegment } from "./controls";

/** Chart income ranges, average first: the default unless the family switched on Lower net price. */
const INCOME_OPTIONS: { id: NetPriceBracket; label: string }[] = [
  { id: "avg", label: "Average" },
  { id: "0_48k", label: "$0–48k" },
  { id: "48_75k", label: "$48–75k" },
  { id: "75_110k", label: "$75–110k" },
  { id: "110k_plus", label: "$110k+" },
];

export const RESEARCH_TOPICS: { id: ChecklistItem; label: string; what: string }[] = [
  {
    id: "jewish_life",
    label: "Jewish campus life",
    what: "Your AI looks up every school on the Hillel College Guide: Jewish student numbers, kosher dining, Shabbat and holiday life, Hillel and Chabad.",
  },
  {
    id: "lgbtq_life",
    label: "LGBTQ+ campus life",
    what: "Your AI looks up every school on the Campus Pride Index: rating, housing and health-care policies, student centers.",
  },
  {
    id: "campus_vibe",
    label: "Campus vibe & student experience",
    what: "Your AI reads student newspapers and campus reporting to contrast the social scene, academic pressure and residential feel.",
  },
];

const LAUNCHERS = [
  { href: "https://claude.ai/new", label: "Open Claude" },
  { href: "https://chatgpt.com/", label: "Open ChatGPT" },
  { href: "https://gemini.google.com/app", label: "Open Gemini" },
];

/**
 * PRD 049 AI Prompt Studio. The family picks what they want back (a visual
 * deck by default), which outside topics the assistant should research, and
 * adds private notes; the studio builds the packet in this tab and copies it.
 * Nothing here is sent to Quadfile, and the style and topics never reach
 * analytics (only the coarse shortlist size does, on copy).
 */
export const AiPromptStudio = forwardRef<
  HTMLHeadingElement,
  {
    id: string;
    open: boolean;
    schools: readonly DiscoverySchool[];
    weights: DiscoveryWeights;
    checklist: readonly ChecklistItem[];
    onChecklistChange: (next: ChecklistItem[]) => void;
    notes: string;
    onNotesChange: (notes: string) => void;
    /** A shared link is on screen: "this list", not "your shortlist". */
    isShared?: boolean;
  }
>(function AiPromptStudio(
  { id, open, schools, weights, checklist, onChecklistChange, notes, onNotesChange, isShared = false },
  headingRef,
) {
  const [style, setStyle] = useState<PromptStyle>("deck");
  // The family's income range carries over only when it is actually ordering
  // the list (Lower net price on); otherwise charts use the overall average.
  const [income, setIncome] = useState<NetPriceBracket>(() => (weights.netPrice !== "off" ? weights.netPriceBracket : "avg"));
  const [status, setStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const timer = useRef<number | null>(null);
  const notesId = useId();
  const notesHint = useId();
  const styleName = useId();
  const headingId = `${id}-heading`;

  const packet = useMemo(
    () =>
      buildPromptPacket(schools, {
        groups: weights.groups,
        familyNote: notes,
        checklist,
        style,
        incomeBracket: income,
      }),
    [schools, weights.groups, income, notes, checklist, style],
  );

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  async function copyPacket() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    try {
      await navigator.clipboard.writeText(packet);
      setStatus({ text: "Copied! Paste it into Claude, ChatGPT or Gemini (Cmd+V or Ctrl+V).", error: false });
      timer.current = window.setTimeout(() => setStatus({ text: "", error: false }), 6000);
      trackDiscovery("discovery_copy_prompt", shortlistSizePayload(schools.length));
    } catch {
      setStatus({ text: "Couldn’t copy. Your browser blocked the clipboard; select the preview text instead.", error: true });
    }
  }

  function downloadPacketTxt() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const blob = new Blob([packet], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "quadfile-shortlist-prompt.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatus({ text: "Downloaded quadfile-shortlist-prompt.txt. Everything stayed on this device.", error: false });
    timer.current = window.setTimeout(() => setStatus({ text: "", error: false }), 6000);
  }

  return (
    <section id={id} className="dsc-ai" aria-labelledby={headingId} hidden={!open}>
      <h2 id={headingId} className="dsc-h2" tabIndex={-1} ref={headingRef}>
        AI Prompt Studio
      </h2>
      <p className="dsc-hint dsc-ai__lede">
        Choose what you want back. We build a prompt with{" "}
        {isShared ? "this list’s verified figures, in the list’s order," : "your shortlist’s verified figures, in your order,"} that
        you paste into your own AI assistant. It is put together in this tab and nothing is sent to Quadfile.
      </p>

      <fieldset className="dsc-fieldset dsc-ai__step">
        <legend className="dsc-ai__legend">
          <span className="dsc-ai__num nums">1</span> What should your AI make?
        </legend>
        <div className="dsc-ai__styles">
          {PROMPT_STYLES.map((s) => (
            <label key={s.id} className="dsc-ai__style">
              <input type="radio" name={styleName} value={s.id} checked={style === s.id} onChange={() => setStyle(s.id)} />
              <span className="dsc-ai__style-body">
                <span className="dsc-ai__style-label">{s.label}</span>
                <span className="dsc-ai__style-blurb">{s.blurb}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="dsc-ai__income">
          <RadioSegment<NetPriceBracket>
            legend="Family income range for charts"
            value={income}
            options={INCOME_OPTIONS}
            layout="wrap"
            onChange={setIncome}
            hint={
              income === "avg"
                ? "Charts use the overall average, not one income range, and your AI adds a table comparing every income range."
                : "Charts use the net price for this income range."
            }
          />
        </div>
      </fieldset>

      <fieldset className="dsc-fieldset dsc-ai__step">
        <legend className="dsc-ai__legend">
          <span className="dsc-ai__num nums">2</span> Outside topics for your AI to research
        </legend>
        <p className="dsc-hint">
          Federal records don’t cover these, so your AI researches them for every school on your list and labels the findings
          separately from Quadfile’s figures.
        </p>
        <div className="dsc-checks dsc-ai__topics">
          {RESEARCH_TOPICS.map((t) => {
            const on = checklist.includes(t.id);
            return (
              <div key={t.id}>
                <label className="dsc-check">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onChecklistChange(on ? checklist.filter((x) => x !== t.id) : [...checklist, t.id])}
                  />
                  <span>{t.label}</span>
                </label>
                {on ? (
                  <p className="dsc-ai__research" data-testid={`dsc-research-${t.id}`}>
                    {t.what} Findings go under “{RESEARCH_LABEL[t.id]}”.
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      </fieldset>

      <div className="dsc-ai__step dsc-notes">
        <label htmlFor={notesId} className="dsc-ai__legend">
          <span className="dsc-ai__num nums">3</span> Personal notes for your AI (never sent to Quadfile)
        </label>
        <textarea
          id={notesId}
          className="dsc-input dsc-notes__box"
          rows={3}
          maxLength={2000}
          value={notes}
          placeholder="e.g., Loves sports analytics, wants warm weather, active Jewish life with kosher dining, budget around $35k a year, prefers mid-size campuses…"
          aria-describedby={notesHint}
          onChange={(e) => onNotesChange(e.target.value)}
        />
        <p id={notesHint} className="dsc-hint">
          Stays in this browser tab, including when you go back to Discovery. It is added only to the text you copy, and only you
          decide where to paste it.
        </p>
      </div>

      <div className="dsc-ai__copy">
        <button type="button" className="cd-btn dsc-btn-forest" onClick={copyPacket} disabled={schools.length === 0}>
          Copy personalized prompt & data
        </button>
        <button type="button" className="cd-btn cd-btn--ghost" onClick={downloadPacketTxt} disabled={schools.length === 0}>
          Download .txt
        </button>
        <ul className="dsc-ai__launch" aria-label="Open an AI assistant">
          {LAUNCHERS.map((l) => (
            <li key={l.href}>
              <a href={l.href} target="_blank" rel={externalLinkRel(l.href)}>
                {l.label} <span aria-hidden="true">↗</span>
                <span className="sr-only"> (opens in new tab)</span>
              </a>
            </li>
          ))}
        </ul>
        <p className={`dsc-actions__status${status.error ? " dsc-error" : ""}`} role="status" aria-live="polite">
          {status.text}
        </p>
      </div>
      <p className="dsc-hint dsc-ai__coach">
        For an interactive visual deck, turn on Artifacts and web search in Claude, or use Canvas with search in ChatGPT.
      </p>
      <p className="dsc-hint">
        If you paste the prompt into an AI assistant, that company receives it under its own terms.
      </p>

      <details className="dsc-ai__preview">
        <summary>Preview prompt before copying</summary>
        <pre className="dsc-ai__pre" data-testid="dsc-prompt-preview" tabIndex={0} role="region" aria-label="Prompt preview">
          {packet}
        </pre>
      </details>
    </section>
  );
});
