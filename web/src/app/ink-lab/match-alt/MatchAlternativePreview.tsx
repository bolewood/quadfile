"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import {
  applyMatchFilters,
  dedupeMatchSchools,
  DEFAULT_MATCH_FILTERS,
  type MatchBuilderSchool,
  type MatchFilters,
  type Region,
  type SchoolControl,
} from "@/lib/list-builder";
import {
  bestScorePosition,
  formatScorePosition,
  scorePosition,
  scorePositionAccessibleLabel,
  type ScorePositionMark,
} from "@/lib/positioning";
import { SchoolGlyph } from "@/components/SchoolGlyph";
import { externalLinkRel } from "@/lib/client-info";
import { formatSubmitShare } from "@/lib/submit-share";
import { MAX_PINS, toggleShortlistKey } from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";

const STORAGE_KEY = "cdfyi.matchProfile.v1";

type ScoreBandKey = "above_75th" | "middle_50" | "below_25th" | "unreported";
type AltSort = "band_admit_desc" | "band_admit_asc" | "admit_desc" | "name";

const BAND_ORDER: Record<ScoreBandKey, number> = {
  above_75th: 0,
  middle_50: 1,
  below_25th: 2,
  unreported: 3,
};

const BAND_META: Record<ScoreBandKey, { title: string; subtitle: string }> = {
  above_75th: {
    title: "Above published 75th percentile",
    subtitle: "Your entered SAT or ACT equals or exceeds the highest reported middle-50% mark among enrolled first-years.",
  },
  middle_50: {
    title: "Within published middle 50% (25th–75th)",
    subtitle: "Your entered score falls within the published 25th to 75th percentile range of enrolled score submitters.",
  },
  below_25th: {
    title: "Below published 25th percentile",
    subtitle: "Your entered score sits below the published 25th percentile of enrolled score submitters.",
  },
  unreported: {
    title: "Score band not published",
    subtitle: "The latest Common Data Set extract lacks a monotonic 25th/50th/75th score band for your entered test.",
  },
};

function classifySingleScore(
  score: number | undefined,
  p25: number | null,
  p50: number | null,
  p75: number | null,
): ScoreBandKey {
  if (score == null || p25 == null || p50 == null || p75 == null) return "unreported";
  if (!(p25 <= p50 && p50 <= p75 && p25 < p75)) return "unreported";
  if (score >= p75) return "above_75th";
  if (score >= p25) return "middle_50";
  return "below_25th";
}

function bestBand(satBand: ScoreBandKey, actBand: ScoreBandKey): ScoreBandKey {
  return BAND_ORDER[satBand] <= BAND_ORDER[actBand] ? satBand : actBand;
}

function formatRate(value: number | null): string {
  if (value == null) return "Not reported";
  const pct = value * 100;
  return pct > 0 && pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

function formatBandNumbers(p25: number | null, p50: number | null, p75: number | null): string {
  if (p25 != null && p75 != null) {
    return p50 != null ? `${Math.round(p25)}–${Math.round(p75)} (med ${Math.round(p50)})` : `${Math.round(p25)}–${Math.round(p75)}`;
  }
  if (p50 != null) return `${Math.round(p50)} median`;
  return "Not published";
}

function parsePositiveNumber(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

interface AltSchoolRow {
  school: MatchBuilderSchool;
  band: ScoreBandKey;
  satBand: ScoreBandKey;
  actBand: ScoreBandKey;
  satPos: ScorePositionMark | null;
  actPos: ScorePositionMark | null;
  bestPos: ScorePositionMark | null;
  satSubmitCaution: string | null;
  actSubmitCaution: string | null;
  selectiveCaution: string | null;
}

export function MatchAlternativePreview({
  schools,
  brandColors,
}: {
  schools: MatchBuilderSchool[];
  brandColors?: Record<string, string[]>;
}) {
  const [satInput, setSatInput] = useState("");
  const [actInput, setActInput] = useState("");
  const [gpaInput, setGpaInput] = useState("");
  const [control, setControl] = useState<MatchFilters["control"]>("all");
  const [region, setRegion] = useState<MatchFilters["region"]>("all");
  const [sortBy, setSortBy] = useState<AltSort>("band_admit_desc");
  const [onlyShortlist, setOnlyShortlist] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const filterFormId = useId();
  const shortlist = useShortlist();
  const shortlistSet = useMemo(() => new Set(shortlist), [shortlist]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qSat = params.get("sat");
    const qAct = params.get("act");
    const qGpa = params.get("gpa");
    if (params.get("scope") === "shortlist") setOnlyShortlist(true);
    if (qSat || qAct || qGpa) {
      if (qSat) setSatInput(qSat);
      if (qAct) setActInput(qAct);
      if (qGpa) setGpaInput(qGpa);
      return;
    }
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { sat?: number; act?: number; gpa?: number };
      if (parsed.sat != null) setSatInput(String(parsed.sat));
      if (parsed.act != null) setActInput(String(parsed.act));
      if (parsed.gpa != null) setGpaInput(String(parsed.gpa));
    } catch {
      // ignore malformed storage
    }
  }, []);

  const sat = parsePositiveNumber(satInput);
  const act = parsePositiveNumber(actInput);
  const gpa = parsePositiveNumber(gpaInput);
  const hasScore = sat != null || act != null;

  const eligible = useMemo(
    () =>
      dedupeMatchSchools(
        applyMatchFilters(schools, {
          ...DEFAULT_MATCH_FILTERS,
          control,
          region,
        }),
      ),
    [schools, control, region],
  );

  const scoped = useMemo(
    () => (onlyShortlist && shortlist.length > 0 ? eligible.filter((s) => shortlistSet.has(s.schoolId)) : eligible),
    [eligible, onlyShortlist, shortlist.length, shortlistSet],
  );

  const rows = useMemo<AltSchoolRow[]>(() => {
    if (!hasScore) return [];
    const profile = { sat, act, gpa, gpaScale: "unknown" as const };
    return scoped
      .map((school) => {
        const satBand = classifySingleScore(sat, school.satCompositeP25, school.satCompositeP50, school.satCompositeP75);
        const actBand = classifySingleScore(act, school.actCompositeP25, school.actCompositeP50, school.actCompositeP75);
        const band = bestBand(satBand, actBand);
        const pos = scorePosition(profile, school);
        const bestPos = bestScorePosition(pos.satPosition, pos.actPosition);
        const satSubmitCaution =
          sat != null && school.satSubmitRate != null && school.satSubmitRate < 0.5 && satBand !== "unreported"
            ? `Only ${formatSubmitShare(school.satSubmitRate)} of enrolled students submitted SAT scores — published range reflects submitters only.`
            : null;
        const actSubmitCaution =
          act != null && school.actSubmitRate != null && school.actSubmitRate < 0.5 && actBand !== "unreported"
            ? `Only ${formatSubmitShare(school.actSubmitRate)} of enrolled students submitted ACT scores — published range reflects submitters only.`
            : null;
        const selectiveCaution =
          school.acceptanceRate != null && school.acceptanceRate < 0.15
            ? "Admits fewer than 15% of applicants overall — high test scores do not make admission likely."
            : null;
        return {
          school,
          band,
          satBand,
          actBand,
          satPos: pos.satPosition,
          actPos: pos.actPosition,
          bestPos,
          satSubmitCaution,
          actSubmitCaution,
          selectiveCaution,
        };
      })
      .sort((a, b) => {
        if (sortBy === "name") return a.school.schoolName.localeCompare(b.school.schoolName);
        if (sortBy === "admit_desc") return (b.school.acceptanceRate ?? -1) - (a.school.acceptanceRate ?? -1);
        const bandDelta = BAND_ORDER[a.band] - BAND_ORDER[b.band];
        if (bandDelta !== 0) return bandDelta;
        if (sortBy === "band_admit_asc") {
          const admitAsc = (a.school.acceptanceRate ?? 2) - (b.school.acceptanceRate ?? 2);
          if (admitAsc !== 0) return admitAsc;
        } else {
          const admitDesc = (b.school.acceptanceRate ?? -1) - (a.school.acceptanceRate ?? -1);
          if (admitDesc !== 0) return admitDesc;
        }
        return a.school.schoolName.localeCompare(b.school.schoolName);
      });
  }, [hasScore, sat, act, gpa, scoped, sortBy]);

  const grouped = useMemo(() => {
    const out: Record<ScoreBandKey, AltSchoolRow[]> = {
      above_75th: [],
      middle_50: [],
      below_25th: [],
      unreported: [],
    };
    for (const r of rows) out[r.band].push(r);
    return out;
  }, [rows]);

  const shortlistFull = shortlist.length >= MAX_PINS;

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 py-8 match-page">
      <div className="match-alt-banner" data-testid="match-alt-banner">
        <div>
          <strong>Design preview (non-indexed) · Match alternative for owner review</strong> — Separates published score
          positioning from historical institutional admit rates with no Likely / Reach / High reach labels. Production{" "}
          <code>positioning.ts</code> and counselor CSV schemas remain unchanged.
        </div>
        <Link href="/match">← Current production Match</Link>
      </div>

      <header className="match-hero">
        <div className="meta">Match Alternative · Separate Published Signals</div>
        <h1 className="serif">How do my scores compare with enrolled students?</h1>
        <p className="match-hero__deck">
          Compare your test scores directly against each college’s published 25th–75th score band, read whole-college
          historical admit rates alongside them, and note how many students submitted scores. Saved in this browser only.
        </p>
      </header>

      <div className="match-builder">
        <aside className="match-builder__panel">
          <div className="meta">Your scores</div>
          <form className="match-form" onSubmit={(e) => e.preventDefault()}>
            <label>
              <span>SAT</span>
              <input
                name="alt-sat"
                type="number"
                inputMode="numeric"
                min="400"
                max="1600"
                step="10"
                value={satInput}
                onChange={(e) => setSatInput(e.target.value)}
              />
            </label>
            <label>
              <span>ACT</span>
              <input
                name="alt-act"
                type="number"
                inputMode="numeric"
                min="1"
                max="36"
                step="1"
                value={actInput}
                onChange={(e) => setActInput(e.target.value)}
              />
            </label>
            <label>
              <span>GPA (reference only)</span>
              <input
                name="alt-gpa"
                type="number"
                inputMode="decimal"
                min="0"
                max="5"
                step="0.01"
                value={gpaInput}
                onChange={(e) => setGpaInput(e.target.value)}
              />
              <small>Shown beside each college’s reported avg HS GPA; not used to rank or score bands.</small>
            </label>
          </form>

          <button
            type="button"
            className="cd-btn cd-btn--ghost match-filter-toggle"
            style={{ marginTop: 14 }}
            aria-expanded={mobileFiltersOpen}
            aria-controls={filterFormId}
            onClick={() => setMobileFiltersOpen((v) => !v)}
          >
            {mobileFiltersOpen ? "Hide filters & sorting" : "Filters & sorting"}
          </button>

          <form
            id={filterFormId}
            className="match-filter-form rule"
            data-mobile-open={mobileFiltersOpen ? "true" : "false"}
            onSubmit={(e) => e.preventDefault()}
          >
            <div className="meta">Filters & sort</div>
            <label>
              <span>School type</span>
              <select value={control} onChange={(e) => setControl(e.target.value as MatchFilters["control"])}>
                <option value="all">All</option>
                <option value={"public" as SchoolControl}>Public</option>
                <option value={"private_nonprofit" as SchoolControl}>Private nonprofit</option>
              </select>
            </label>
            <label>
              <span>Region</span>
              <select value={region} onChange={(e) => setRegion(e.target.value as "all" | Region)}>
                <option value="all">All</option>
                <option value="northeast">Northeast</option>
                <option value="midwest">Midwest</option>
                <option value="south">South</option>
                <option value="west">West</option>
              </select>
            </label>
            <label style={{ gridColumn: "1 / -1" }}>
              <span>Order</span>
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value as AltSort)}>
                <option value="band_admit_desc">Score band, then admit rate (high to low)</option>
                <option value="band_admit_asc">Score band, then admit rate (low to high)</option>
                <option value="admit_desc">Admit rate (high to low)</option>
                <option value="name">College name</option>
              </select>
            </label>
            <label className="match-checkbox" style={{ gridColumn: "1 / -1" }}>
              <input
                type="checkbox"
                checked={onlyShortlist && shortlist.length > 0}
                disabled={shortlist.length === 0}
                onChange={(e) => setOnlyShortlist(e.target.checked)}
              />
              <span>Only my saved shortlist{shortlist.length > 0 ? ` (${shortlist.length})` : ""}</span>
            </label>
          </form>
        </aside>

        <section className="match-builder__results">
          <div className="match-results-head">
            <div>
              <div className="meta">Two separate signals</div>
              <h2 className="serif">Published score ranges and historical admit rates.</h2>
            </div>
            <div className="match-results-count mono">
              {hasScore ? `${rows.length} ${rows.length === 1 ? "college" : "colleges"}` : "Enter SAT or ACT"}
            </div>
          </div>

          <p className="match-scope-note">
            No “Likely”, “Possible”, “Reach”, or “High reach” predictions are calculated here. Published score
            position compares your test score with enrolled submitters, while admit rate shows the whole college’s prior
            admissions cycle separately.
          </p>

          {!hasScore ? (
            <div className="match-empty cd-card cd-card--cut">
              <p>Enter an SAT or ACT score on the left to see published score-band comparisons alongside institutional admit rates.</p>
            </div>
          ) : (
            (["above_75th", "middle_50", "below_25th", "unreported"] as ScoreBandKey[]).map((bandKey) => {
              const list = grouped[bandKey];
              if (list.length === 0) return null;
              return (
                <section key={bandKey} className={`match-alt-band match-alt-band--${bandKey}`}>
                  <div className="match-alt-band__head">
                    <div>
                      <h3 className="serif">{BAND_META[bandKey].title}</h3>
                      <p className="match-alt-band__sub">{BAND_META[bandKey].subtitle}</p>
                    </div>
                    <span className="mono">{list.length}</span>
                  </div>

                  {list.map((r) => {
                    const s = r.school;
                    const pinned = shortlistSet.has(s.schoolId);
                    return (
                      <article key={s.documentId} className="match-alt-row">
                        <div className="match-alt-row__head">
                          <div className="match-alt-row__title">
                            <SchoolGlyph brandColors={brandColors?.[s.schoolId]} />
                            <Link href={s.schoolUrl}>{s.schoolName}</Link>
                          </div>
                          <div className="match-alt-row__meta mono">
                            {s.state ? `${s.state} · ` : ""}
                            {s.cdsYear} CDS
                          </div>
                        </div>

                        <div className="match-alt-cols">
                          <div className="match-alt-col">
                            <div className="match-alt-col__label">Published score positioning</div>
                            <div className="match-alt-col__value">
                              {r.bestPos ? (
                                <>
                                  <span aria-hidden="true">{formatScorePosition(r.bestPos)}</span>
                                  <span className="sr-only">{scorePositionAccessibleLabel(r.bestPos)}</span>
                                  {" — "}
                                </>
                              ) : null}
                              {BAND_META[r.band].title}
                            </div>
                            <div className="match-alt-col__sub">
                              SAT 25–75: <span className="nums">{formatBandNumbers(s.satCompositeP25, s.satCompositeP50, s.satCompositeP75)}</span>
                              {s.satSubmitRate != null ? ` · ${formatSubmitShare(s.satSubmitRate)} submitted` : ""}
                              <br />
                              ACT 25–75: <span className="nums">{formatBandNumbers(s.actCompositeP25, s.actCompositeP50, s.actCompositeP75)}</span>
                              {s.actSubmitRate != null ? ` · ${formatSubmitShare(s.actSubmitRate)} submitted` : ""}
                              <br />
                              Published avg HS GPA:{" "}
                              <span className="nums">
                                {s.avgHsGpa != null && s.avgHsGpa > 0 && s.avgHsGpa <= 5 ? s.avgHsGpa.toFixed(2) : "Not reported"}
                              </span>
                              {gpa != null ? ` (your GPA: ${gpa.toFixed(2)}, reference only)` : ""}
                            </div>
                            {r.satSubmitCaution ? <p className="match-alt-caution">{r.satSubmitCaution}</p> : null}
                            {r.actSubmitCaution ? <p className="match-alt-caution">{r.actSubmitCaution}</p> : null}
                          </div>

                          <div className="match-alt-col">
                            <div className="match-alt-col__label">Historical institutional admit rate</div>
                            <div className="match-alt-col__value nums">
                              {formatRate(s.acceptanceRate)} {s.acceptanceRate != null ? "admitted overall" : ""}
                            </div>
                            <div className="match-alt-col__sub">
                              Whole-college prior cycle rate ({s.cdsYear} Common Data Set), separate from your test score.
                            </div>
                            {r.selectiveCaution ? <p className="match-alt-caution">{r.selectiveCaution}</p> : null}
                          </div>
                        </div>

                        <div className="match-alt-row__actions">
                          <button
                            type="button"
                            className="match-pin"
                            aria-pressed={pinned}
                            aria-disabled={(!pinned && shortlistFull) || undefined}
                            onClick={() => toggleShortlistKey(s.schoolId)}
                          >
                            {pinned ? "Saved in Shortlist" : "+ Shortlist"}
                          </button>
                          <Link href={s.schoolUrl} className="match-source-link">
                            School page →
                          </Link>
                          {s.archiveUrl ? (
                            <a
                              href={s.archiveUrl}
                              target="_blank"
                              rel={externalLinkRel(s.archiveUrl)}
                              className="match-source-link"
                            >
                              Original report ↗<span className="sr-only"> (opens in new tab)</span>
                            </a>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </section>
              );
            })
          )}
        </section>
      </div>
    </div>
  );
}
