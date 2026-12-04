// Writer A: deterministic clause composer, in the style of
// web/src/lib/school-summary.ts. One sentence per selected signal, built
// only from the fact sheet's display strings, each number tagged with its
// fact id so checks.ts can trace it. Product voice: no "yield", "Carnegie"
// or causes; private schools say "published sticker price", publics
// "in-state sticker price".

import type { Fact, FactSheet, Signal } from "./factsheet.ts";

const t = (display: string, id: string) => `${display}{${id}}`;
const pct = (f: Fact, display: string) => t(display, f.id); // display already ends in %
const ptsOf = (f: Fact) => `${t(f.change!.display, f.id)} ${f.change!.display === "1" ? "point" : "points"}`;

function first(f: Fact) { return f.change!.from; }
function last(f: Fact) { return f.series[f.series.length - 1]; }

function rateMove(f: Fact): string {
  const c = f.change!;
  if (c.direction === "unchanged") return "unchanged";
  return `${c.direction} ${ptsOf(f)}`;
}

/** "rose from $X for A to $Y for B", or "held at $Y for both A and B" when unchanged. */
function dollarSpan(f: Fact): string {
  const c = f.change!;
  if (c.direction === "unchanged") {
    // Under 0.5% apart: say both values unless they print the same.
    return first(f).display === last(f).display
      ? `held at ${t(last(f).display, f.id)} for both ${first(f).label} and ${last(f).label}`
      : `was ${t(first(f).display, f.id)} for ${first(f).label} and ${t(last(f).display, f.id)} for ${last(f).label}`;
  }
  return `${c.direction === "up" ? "rose" : "fell"} from ${t(first(f).display, f.id)} for ${first(f).label} to ${t(last(f).display, f.id)} for ${last(f).label}`;
}

function submitSentence(f: Fact, test: "SAT" | "ACT"): string | null {
  if (!f.change) return null;
  return f.change.direction === "unchanged"
    ? `The share of enrolled first-years who sent ${test} scores held at ${pct(f, last(f).display)} from ${first(f).label} to ${last(f).label}.`
    : `The share of enrolled first-years who sent ${test} scores went from ${pct(f, first(f).display)} for ${first(f).label} to ${pct(f, last(f).display)} for ${last(f).label}.`;
}

/** Sentence builders keyed by fact id. Each returns null when it cannot be said. */
const SENTENCES: Record<string, (f: Fact, s: FactSheet, facts: Map<string, Fact>) => string | null> = {
  admit_rate: (f, s, facts) => {
    if (!f.change) return `${s.name} admitted ${pct(f, last(f).display)} of applicants for ${last(f).label} (Common Data Set).`;
    const apps = facts.get("applicants");
    const appsClause = apps?.change && apps.change.from.yearStart === first(f).yearStart && apps.change.to.yearStart === last(f).yearStart
      ? apps.change.direction === "unchanged"
        ? `, with applications at ${t(last(apps).display, apps.id)}`
        : `, while applications ${apps.change.direction === "up" ? "rose" : "fell"} ${t(apps.change.display, apps.id)} to ${t(last(apps).display, apps.id)}`
      : "";
    return `${s.name} admitted ${pct(f, last(f).display)} of applicants for ${last(f).label}, ${rateMove(f)} from ${pct(f, first(f).display)} for ${first(f).label}${appsClause} (Common Data Set).`;
  },
  applicants: (f) => f.change && f.change.direction !== "unchanged"
    ? `Applications ${f.change.direction === "up" ? "rose" : "fell"} ${t(f.change.display, f.id)}, from ${t(first(f).display, f.id)} for ${first(f).label} to ${t(last(f).display, f.id)} for ${last(f).label} (Common Data Set).`
    : null,
  enrolled_share: (f) => f.change
    ? f.change.direction === "unchanged"
      ? `Among admitted students, ${pct(f, last(f).display)} enrolled for both ${first(f).label} and ${last(f).label}.`
      : `Among admitted students, ${pct(f, last(f).display)} enrolled for ${last(f).label}, compared with ${pct(f, first(f).display)} for ${first(f).label}.`
    : null,
  sat_submit: (f) => submitSentence(f, "SAT"),
  act_submit: (f) => submitSentence(f, "ACT"),
  retention: (f) => {
    if (!f.change) return null;
    const src = f.source === "cds" ? "Common Data Set" : "IPEDS";
    const when = (label: string) => (f.source === "cds" ? `in the ${label} report` : `in ${label}`);
    return f.change.direction === "unchanged"
      ? `First-year students returned for a second year at ${pct(f, last(f).display)} ${when(last(f).label)}, the same as ${when(first(f).label)} (${src}).`
      : `The share of first-year students who returned for a second year was ${pct(f, last(f).display)} ${when(last(f).label)}, ${rateMove(f)} from ${pct(f, first(f).display)} ${when(first(f).label)} (${src}).`;
  },
  need_grant: (f) => {
    if (!f.change) return null;
    if (f.change.direction === "unchanged") {
      return first(f).display === last(f).display
        ? `Students receiving need-based aid got an average need-based grant of ${t(last(f).display, f.id)} in both ${first(f).label} and ${last(f).label} (Common Data Set, nominal dollars).`
        : `Students receiving need-based aid got an average need-based grant of ${t(first(f).display, f.id)} in ${first(f).label} and ${t(last(f).display, f.id)} in ${last(f).label} (Common Data Set, nominal dollars).`;
    }
    return `Students receiving need-based aid got an average need-based grant of ${t(last(f).display, f.id)} in ${last(f).label}, ${f.change.direction} ${t(f.change.display, f.id)} from ${t(first(f).display, f.id)} in ${first(f).label} (Common Data Set, nominal dollars).`;
  },
  sticker_price: (f) => (f.change ? `The published sticker price ${dollarSpan(f)} (IPEDS, nominal dollars).` : null),
  sticker_price_in_state: (f, _s, facts) => {
    if (!f.change) return null;
    const out = facts.get("sticker_price_out_of_state");
    const outClause = out?.change && last(out).value !== last(f).value && out.change.from.yearStart === first(f).yearStart && out.change.to.yearStart === last(f).yearStart
      ? out.change.direction === "unchanged"
        ? `; the out-of-state sticker price held at ${t(last(out).display, out.id)}`
        : `; the out-of-state sticker price ${out.change.direction === "up" ? "rose" : "fell"} from ${t(first(out).display, out.id)} to ${t(last(out).display, out.id)}`
      : "";
    return `The in-state sticker price ${dollarSpan(f)}${outClause} (IPEDS, nominal dollars).`;
  },
};

const ORDER = ["admit_rate", "applicants", "enrolled_share", "sat_submit", "act_submit", "retention", "sticker_price", "sticker_price_in_state", "need_grant"];

export function scorecardSentence(facts: Map<string, Fact>): string | null {
  const net = facts.get("net_price"), earn = facts.get("earnings_10yr");
  if (!net && !earn) return null;
  const release = (net ?? earn)!.year_range;
  const parts = [
    net ? `an average net price of ${t(net.series[0].display, net.id)}` : null,
    earn ? `median earnings of ${t(earn.series[0].display, earn.id)} 10 years after entry` : null,
  ].filter(Boolean).join(" and ");
  return `College Scorecard's ${release} release shows ${parts}, counting only students who received federal aid.`;
}

const wordCount = (s: string) => s.replace(/\{[a-z0-9_]+\}/g, "").split(/\s+/).filter(Boolean).length;

/**
 * The admit rate (when it has a change) plus the top-ranked change/steady
 * signals, four sentences at most, said in a fixed reading order
 * (admissions, tests, retention, cost, aid), then the Scorecard levels if
 * the paragraph is still short. Trimmed from the lowest-ranked sentence to
 * stay within 120 words.
 */
export function writerA(sheet: FactSheet, signals: Signal[]): string {
  const facts = new Map(sheet.facts.map((f) => [f.id, f]));
  // The admit rate anchors the paragraph whenever it has a change; three more signals by rank.
  const usable = signals.filter((s) => s.kind !== "level" && SENTENCES[s.fact_id]).map((s) => s.fact_id);
  const anchor = usable.includes("admit_rate") ? ["admit_rate"] : [];
  const picked = [...anchor, ...usable.filter((id) => !anchor.includes(id))].slice(0, 4);
  // Applicants ride along in the admit-rate sentence when both are picked.
  const ids = picked.includes("admit_rate") ? picked.filter((id) => id !== "applicants") : picked;
  const ranked = ids.map((id) => ({ id, text: SENTENCES[id](facts.get(id)!, sheet, facts) })).filter((x): x is { id: string; text: string } => Boolean(x.text));
  const ordered = () => [...ranked].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)).map((x) => x.text);
  // A combined-campus filer always carries its disclosure (campus-filings.ts note, verbatim).
  const note = sheet.combined_filing_note ? [sheet.combined_filing_note] : [];
  const sc = scorecardSentence(facts);
  const assemble = () => {
    const body = ordered();
    if (sc && wordCount([...body, sc, ...note].join(" ")) <= 120) body.push(sc);
    if (body.length) body[0] = namedOpener(body[0], sheet.name);
    return [...body, ...note];
  };
  let sentences = assemble();
  while (wordCount(sentences.join(" ")) > 120 && ranked.length > 1) {
    ranked.pop();
    sentences = assemble();
  }
  return sentences.join(" ");
}

/** The first sentence always names the school. */
export function namedOpener(sentence: string, name: string): string {
  if (sentence.startsWith(name)) return sentence;
  const the = /^University\b/.test(name) ? "the " : "";
  if (/^(The|Applications|Students|First-year|Among) /.test(sentence)) return `At ${the}${name}, ${sentence[0].toLowerCase()}${sentence.slice(1)}`;
  return `For ${the}${name}, ${sentence}`;
}
