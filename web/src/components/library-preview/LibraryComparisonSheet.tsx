"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Lockup } from "@/components/Lockup";
import { SchoolSearch } from "@/components/SchoolSearch";
import { SchoolGlyph } from "@/components/SchoolGlyph";
import { SchoolQuadFigure } from "@/components/SchoolQuadFigure";
import { ShareButton } from "@/components/ShareButton";
import { ShortlistPinControl } from "@/components/ShortlistPinControl";
import { MetricBand } from "@/components/MetricBand";
import { ArchiveLead, type ArchiveLeadInsight } from "@/components/ArchiveLead";
import { AdmissionsTrendPlot } from "@/components/AdmissionsTrendPlot";
import { FilterPanel } from "@/components/discovery/FilterPanel";
import { ResultsTable, DEFAULT_SORT_DIR, type SortDir } from "@/components/discovery/ResultsTable";
import { SchoolDocumentsLedger, type SchoolDocumentGroup } from "@/components/SchoolDocumentsLedger";
import {
  LibraryMetricBand,
  type EarlyDecisionCallout,
} from "@/components/library-preview/LibraryMetricBand";
import {
  DEFAULT_FILTERS,
  DEFAULT_WEIGHTS,
  rankSchools,
} from "@/lib/discovery-ranker";
import type {
  ConceptInfo,
  DiscoveryFilters,
  DiscoverySchool,
  Level,
  RankedSchool,
  SelectivityMode,
} from "@/lib/discovery-types";
import type { TableSortKey } from "@/lib/discovery-ui";
import type { AcModel } from "@/lib/admissions-change";
import type { MetricBandCell } from "@/lib/metric-band";
import type { ArchiveLead as ArchiveLeadModel } from "@/lib/archive-lead";
import type { FeaturedQuad } from "@/lib/featured-quads";
import type { DerivedInks } from "@/lib/derive-inks";
import { schoolInkWrapperProps } from "@/lib/school-inks";

export type SchoolProfileFixture = {
  slug: string;
  name: string;
  location: string;
  ipedsId: string;
  carnegieCode: number | null;
  reportCount: number;
  yearSpan: string;
  latestReportYear: string;
  latestReportHref: string;
  latestOriginalPdfUrl: string;
  firstSentence: string;
  inks: DerivedInks;
  brandColors: string[] | null;
  quad: FeaturedQuad;
  cells: MetricBandCell[];
  earlyDecision: EarlyDecisionCallout | null;
  lead: ArchiveLeadModel;
  insight: ArchiveLeadInsight | null;
  documentGroups: SchoolDocumentGroup[];
  scorecardNote: string;
};

type ViewMode = "both" | "existing" | "library";
type SchoolIdKey = "bowdoin" | "purdue" | "goshen-college";

const SWATCH_COMPARISONS = [
  { name: "Ground (--paper)", existing: "#f1ece1", library: "#f7f5eb", note: "Daylight cream ground" },
  { name: "Card surface", existing: "#faf6ec", library: "#fffef8", note: "Crisp reading plate" },
  { name: "Note / subtle tint (--paper-2)", existing: "#e9e3d4", library: "#e9eddf", note: "Warm sage note" },
  { name: "Primary ink (--ink)", existing: "#1c1e1b", library: "#1e2822", note: "13.91:1 on #f7f5eb" },
  { name: "Muted meta (--ink-3)", existing: "#65645d", library: "#4b594c", note: "6.78:1 paper · 6.23:1 note" },
  { name: "Accent forest (--forest)", existing: "#3f5b3a", library: "#254f39", note: "8.52:1 on #f7f5eb (up from 6.44:1)" },
  { name: "Archival caution border", existing: "#8a6a2b", library: "#96501c", note: "#f6ead1 bg · #7a3e12 heading (6.97:1)" },
];

function sortPreviewRows(rows: RankedSchool[], key: TableSortKey, dir: SortDir): RankedSchool[] {
  const m = dir === "asc" ? 1 : -1;
  const numVal = (r: RankedSchool): number | null => {
    const s = r.school;
    if (key === "rank") return r.rank;
    if (key === "admit") return s.admit.rate_pct;
    if (key === "ug") return s.ug;
    if (key === "overall") return s.grad.overall?.rate ?? null;
    if (key === "net_price") return s.cost.net_price.avg;
    if (key === "sat") {
      const a = s.cds.admissions;
      return a && a.sat25 !== null && a.sat75 !== null ? (a.sat25 + a.sat75) / 2 : null;
    }
    if (key === "yield") return s.cds.admissions?.yield_pct ?? null;
    if (key === "retention") return s.cds.admissions?.retention_pct ?? null;
    return null;
  };
  return [...rows].sort((a, b) => {
    if (key === "name") return m * a.school.name.localeCompare(b.school.name);
    const va = numVal(a);
    const vb = numVal(b);
    if (va === vb) return a.school.unitid - b.school.unitid;
    if (va === null) return 1;
    if (vb === null) return -1;
    return m * (va - vb);
  });
}

function LibraryGlassesIcon() {
  return (
    <svg width="36" height="18" viewBox="0 0 46 22" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="7.5" stroke="#7a3e12" strokeWidth="1.7" />
      <circle cx="34" cy="12" r="7.5" stroke="#7a3e12" strokeWidth="1.7" />
      <path d="M19.5 11.5C21 9.5 25 9.5 26.5 11.5" stroke="#7a3e12" strokeWidth="1.7" />
      <path d="M4.5 11L1 5M41.5 11L45 5" stroke="#7a3e12" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function LibraryComparisonSheet({
  homeQuad,
  schoolFixtures,
  bowdoinAdmissions,
  browseSchools,
  concepts,
}: {
  homeQuad: FeaturedQuad;
  schoolFixtures: Record<SchoolIdKey, SchoolProfileFixture>;
  bowdoinAdmissions: AcModel;
  browseSchools: DiscoverySchool[];
  concepts: ConceptInfo[];
}) {
  const [viewMode, setViewMode] = useState<ViewMode>("both");
  const [schoolKey, setSchoolKey] = useState<SchoolIdKey>("bowdoin");
  const [mastheadStyle, setMastheadStyle] = useState<"paper-accent" | "full-ink">("paper-accent");
  const [cautionFoldMobile, setCautionFoldMobile] = useState(false);

  // Interactive Browse panel state shared cleanly across the real FilterPanel & ResultsTable comparison
  const [filters, setFilters] = useState<DiscoveryFilters>(DEFAULT_FILTERS);
  const [selectivity, setSelectivity] = useState<SelectivityMode>("balanced");
  const [excludeSpecialty, setExcludeSpecialty] = useState(true);
  const [majorDepth, setMajorDepth] = useState<Level>("off");
  const [sort, setSort] = useState<{ key: TableSortKey; dir: SortDir }>({ key: "admit", dir: "asc" });
  const [pins, setPins] = useState<string[]>(["bowdoin", "swarthmore"]);

  const rankedRows = useMemo(() => {
    const base = rankSchools(browseSchools, filters, DEFAULT_WEIGHTS, selectivity);
    return sortPreviewRows(base, sort.key, sort.dir);
  }, [browseSchools, filters, selectivity, sort]);

  const toggleSort = (key: TableSortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: DEFAULT_SORT_DIR[key] },
    );
  };

  const togglePin = (s: DiscoverySchool) => {
    const key = s.slug ?? String(s.unitid);
    setPins((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const showExisting = viewMode !== "library";
  const showLibrary = viewMode !== "existing";
  const school = schoolFixtures[schoolKey];
  const inkProps = schoolInkWrapperProps(school.inks);

  return (
    <div className="lab-page">
      <header className="lab-header">
        <span className="meta">§ Internal Phase 1 reference sheet · noindex, nofollow · PRD 051</span>
        <h1>Library Design Foundation — Side-by-Side Real Components</h1>
        <p className="lab-section__note" style={{ marginTop: 6, marginBottom: 10 }}>
          Internal Phase 1 component preview — illustrative comparison fixtures only, separated from production copy.
        </p>
        <div className="lab-meta-bar">
          <span>Base: #f1ece1 / #faf6ec / #3f5b3a</span>
          <span>Library: #f7f5eb / #fffef8 / #e9eddf / #254f39</span>
          <span>Operator surfaces (/pipeline-observation): isolated & unchanged</span>
          <span>Live data slice: {browseSchools.length} real JSON schools + Bowdoin historical series</span>
        </div>

        <nav className="lab-jumps" aria-label="Comparison sections">
          <a href="#sec-tokens">0. Token Palette</a>
          <a href="#sec-home">1. Home Hero & Nav</a>
          <a href="#sec-masthead">2. School Masthead</a>
          <a href="#sec-metrics">3. Eight-Metric Band</a>
          <a href="#sec-chart">4. Admissions Chart</a>
          <a href="#sec-browse">5. Browse Filters & Table</a>
          <a href="#sec-caution">6. Keep in Mind Caution</a>
          <a href="#sec-sources">7. Source Citation</a>
          <a href="#sec-controls">8. Buttons, Inputs & Focus</a>
        </nav>
      </header>

      <div className="lab-toolbar" role="region" aria-label="Comparison display controls">
        <div className="lab-toolbar__group" role="group" aria-label="System filter">
          <span className="lab-toolbar__label">Show:</span>
          {(
            [
              ["both", "Compare Both"],
              ["existing", "Existing Only"],
              ["library", "Proposed Library Only"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="lab-pill-btn"
              aria-pressed={viewMode === id}
              onClick={() => setViewMode(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="lab-toolbar__group" role="group" aria-label="School fixture">
          <span className="lab-toolbar__label">School case:</span>
          {(
            [
              ["bowdoin", "Bowdoin (Private · ED · Summary)"],
              ["purdue", "Purdue (Public · No ED)"],
              ["goshen-college", "Goshen (Sparse · IPEDS)"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="lab-pill-btn"
              aria-pressed={schoolKey === id}
              onClick={() => setSchoolKey(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 0. Token palette audit */}
      <section id="sec-tokens" className="lab-section">
        <div className="lab-section__head">
          <h2>0. Color Tokens & Contrast Foundation</h2>
          <span className="cd-chip cd-chip--forest">D1 / D2 / D3 · Zero blue</span>
        </div>
        <p className="lab-section__note">
          Library lightens the ground to #f7f5eb, crisp cards to #fffef8, introduces sage note tint #e9eddf, deepens forest from #3f5b3a (6.44:1) to #254f39 (8.52:1), and raises --ink-3 to #4b594c (6.78:1 on paper, 6.23:1 on note) while removing the prototype’s contradictory blue (#104aa6) and low-contrast orange (#bd6a24) focus rings.
        </p>
        <div className="lab-token-swatches">
          {SWATCH_COMPARISONS.map((sw) => (
            <div key={sw.name} className="lab-swatch">
              <div style={{ display: "flex" }}>
                <div className="lab-swatch__chip" style={{ flex: 1, background: sw.existing }} title={`Existing ${sw.existing}`} />
                <div className="lab-swatch__chip" style={{ flex: 1, background: sw.library }} title={`Library ${sw.library}`} />
              </div>
              <div className="lab-swatch__info">
                <div style={{ fontWeight: 600 }}>{sw.name}</div>
                <div>{sw.existing} → {sw.library}</div>
                <div style={{ color: "#4b594c" }}>{sw.note}</div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 1. Homepage Hero, Navigation & Rebalanced Bands 3-5 */}
      <section id="sec-home" className="lab-section">
        <div className="lab-section__head">
          <h2>1. Homepage Hero, Navigation & Rebalanced Bands 3–5 (N1 B · V1 B)</h2>
          <span className="cd-chip">Preserves SchoolSearch RPC + A–Z + Early Index</span>
        </div>
        <p className="lab-section__note">
          Keeps real server-backed SchoolSearch (6,322 colleges), QuadOfTheDay (380 photos, nullable PD attribution), Browse / Match / conditional Shortlist (2) / More / HeaderSchoolSearch, and Early Index / Trust / Freshness capabilities while giving students & parents the welcoming Library front door.
        </p>

        <div className="lab-stack">
          {showExisting && (
            <div className="lab-specimen lab-specimen--flush cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing baseline (/)</span>
                <span>#f1ece1 ground · non-italic H1 · standard Nav</span>
              </div>
              <div className="lab-specimen__body">
                <div className="lab-nav-frame">
                  <div className="lab-nav-row">
                    <Lockup variant="full" height={28} />
                    <div className="cd-nav-links">
                      <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                        HeaderSchoolSearch (inner routes)
                      </span>
                      <Link href="/browse">Browse</Link>
                      <Link href="/match">Match</Link>
                      <Link href="/browse?view=shortlist" className="nums">Shortlist (2)</Link>
                      <span className="cd-nav-more__trigger">More ▾</span>
                    </div>
                  </div>
                </div>
                <div className="qf-home" style={{ paddingTop: 28, paddingBottom: 28 }}>
                  <div className="qf-hero" style={{ paddingBlock: 16 }}>
                    <div className="qf-hero__main">
                      <p className="lab-hero-display">Real college data, straight from the schools.</p>
                      <p className="qf-hero__lead">
                        Look up admission rates, test scores, financial aid, and graduate outcomes from colleges’ annual reports and federal records. Free to use, with no account required, and every archived school report links back to the original file.
                      </p>
                      <div className="qf-hero__search">
                        <SchoolSearch align="left" inputId="preview-search-existing" />
                      </div>
                      <p className="qf-hero__examples">
                        Try: <Link href="/schools/bowdoin">Bowdoin</Link> · <Link href="/schools/purdue">Purdue</Link> · <Link href="/schools/swarthmore">Swarthmore</Link>
                      </p>
                      <p className="qf-hero__routes">
                        <Link href="/browse">Browse schools</Link> · <Link href="/match">Open Match</Link> · <Link href="/schools">All schools A–Z</Link>
                      </p>
                    </div>
                    <figure className="qf-quad">
                      <div className="qf-quad__frame">
                        <img src={homeQuad.jpgSrc} alt={homeQuad.alt} width={homeQuad.width} height={homeQuad.height} />
                      </div>
                      <figcaption>
                        <span className="qf-quad__place">{homeQuad.placeName}, {homeQuad.schoolName}</span>
                        <span className="qf-quad__credit">Quad of the day · Wikimedia Commons ({homeQuad.license})</span>
                      </figcaption>
                    </figure>
                  </div>
                </div>
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library lab-specimen--flush cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed Option A Library Foundation</span>
                <span>#f7f5eb ground · hybrid Newsreader lead · rebalanced Bands 3–5</span>
              </div>
              <div className="lab-specimen__body">
                <div className="qf-lib-nav">
                  <div className="qf-lib-nav__inner" style={{ maxWidth: "64rem", marginInline: "auto" }}>
                    <Lockup variant="full" height={28} />
                    <nav className="qf-lib-nav__links" aria-label="Library navigation preview">
                      <Link href="/browse" aria-current="page">Browse</Link>
                      <Link href="/match">Match</Link>
                      <Link href="/browse?view=shortlist" className="qf-lib-nav__shortlist nums">
                        Shortlist <span>(2)</span>
                      </Link>
                      <button type="button" className="qf-lib-nav__more">More ▾</button>
                      <span className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                        + inner-page jump search & ⌘K
                      </span>
                    </nav>
                  </div>
                </div>

                <div className="qf-home" style={{ paddingTop: 28, paddingBottom: 32 }}>
                  <div className="qf-hero" style={{ paddingBlock: 16 }}>
                    <div className="qf-hero__main">
                      <span className="qf-lib-eyebrow">The Reference Desk · 6,322 U.S. Colleges</span>
                      <p className="lab-hero-display">
                        Real college data, <em>straight from the source.</em>
                      </p>
                      <p className="qf-hero__lead">
                        Admission rates, test scores, financial aid, and outcomes from published annual school reports and federal records — free with no account, linked to original files.
                      </p>
                      <div className="qf-hero__search">
                        <SchoolSearch align="left" inputId="preview-search-library" variant="library" />
                      </div>
                      <p className="qf-hero__examples">
                        Try: <Link href="/schools/bowdoin">Bowdoin</Link> · <Link href="/schools/purdue">Purdue</Link> · <Link href="/schools/goshen-college">Goshen</Link> · <Link href="/schools">All schools A–Z →</Link>
                      </p>
                      <p className="qf-hero__routes">
                        <Link href="/browse">Browse with filters</Link> · <Link href="/match">Match your scores</Link> · <Link href="/scholarships">95 merit scholarships</Link>
                      </p>
                    </div>
                    <figure className="qf-quad">
                      <div className="qf-quad__frame">
                        <img src={homeQuad.jpgSrc} alt={homeQuad.alt} width={homeQuad.width} height={homeQuad.height} />
                      </div>
                      <figcaption>
                        <span className="qf-quad__place">{homeQuad.placeName}, {homeQuad.schoolName}</span>
                        <span className="qf-quad__credit">Quad of the day · Wikimedia Commons ({homeQuad.license})</span>
                      </figcaption>
                    </figure>
                  </div>

                  {/* Quiet rebalanced Bands 3-5 preserving Early Index, Trust, Privacy & Freshness */}
                  <div className="qf-lib-bands">
                    <div className="qf-lib-early-feature">
                      <span className="qf-lib-eyebrow">From the Early Index · Live Dec 2026</span>
                      <h3>66 colleges publishing Class of 2031 early rounds</h3>
                      <p style={{ fontSize: 15, color: "var(--ink-2)", margin: "0 0 12px" }}>
                        Compare early action and early decision applicant pools alongside overall rates — with cohort caveats and CSV downloads.
                      </p>
                      <Link href="/early-index" style={{ fontWeight: 600, color: "var(--forest)" }}>
                        Explore the Early Index →
                      </Link>
                    </div>
                    <div className="qf-lib-side-rail">
                      <div>
                        <span className="meta">Independent & audited</span>
                        <p style={{ fontSize: 14, lineHeight: 1.55, color: "var(--ink-2)", margin: "6px 0 8px" }}>
                          Built in Tulsa by Bolewood Group LLC. MIT code, CC BY 4.0 data, zero paid placement. Read how we handle local browser lists & analytics.
                        </p>
                        <div className="mono" style={{ fontSize: 12, display: "flex", flexWrap: "wrap", gap: "6px 14px" }}>
                          <Link href="/about">About</Link>
                          <Link href="/methodology">Methodology</Link>
                          <Link href="/privacy">Privacy</Link>
                          <Link href="/api">Public API & MCP</Link>
                        </div>
                      </div>
                      <div style={{ borderTop: "1px solid var(--rule)", paddingTop: 12 }}>
                        <span className="meta">Archive freshness</span>
                        <p style={{ fontSize: 13.5, color: "var(--ink-2)", margin: "4px 0 0" }}>
                          Updated daily · <Link href="/coverage">Recently added reports & coverage →</Link>
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 2. School Profile Heading (Bowdoin, Purdue, Goshen) */}
      <section id="sec-masthead" className="lab-section">
        <div className="lab-section__head">
          <h2>2. School Profile Heading ({school.name}) — P1 A</h2>
          <div className="lab-toolbar__group" role="group" aria-label="Masthead option">
            <span className="lab-toolbar__label">Library masthead variant:</span>
            <button
              type="button"
              className="lab-pill-btn"
              aria-pressed={mastheadStyle === "paper-accent"}
              onClick={() => setMastheadStyle("paper-accent")}
            >
              Paper-first + 4px accent stripe (Rec P1-H)
            </button>
            <button
              type="button"
              className="lab-pill-btn"
              aria-pressed={mastheadStyle === "full-ink"}
              onClick={() => setMastheadStyle("full-ink")}
            >
              Restyled dark institutional header
            </button>
          </div>
        </div>
        <p className="lab-section__note">
          Preserves H1 + contiguous “Common Data Set” SEO phrase, SchoolGlyph, report span, ShareButton, ShortlistPinControl, and adds 1-click access to the latest valid original file right in the header actions.
        </p>

        <div className="lab-stack">
          {showExisting && (
            <div className="lab-specimen cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing School Masthead (.school-record full-bleed WCAG ink)</span>
                <span>{school.slug} · latest raw file sits below MetricBand</span>
              </div>
              <div className="lab-specimen__body" style={{ padding: 0 }}>
                <div {...inkProps} style={{ ...inkProps.style, padding: "22px 24px" }}>
                  <header className="cd-school-header cd-school-header--with-quad cd-school-header--quad-actions">
                    <div className="cd-school-header__main">
                      <div className="mono" style={{ fontSize: 11, letterSpacing: "0.08em", marginBottom: 10, textTransform: "uppercase" }}>
                        SCHOOLS /{" "}
                        <span className="school-crumb-with-glyph">
                          <SchoolGlyph size="lg" brandColors={school.brandColors} />
                          <span>{school.name.toUpperCase()}</span>
                        </span>
                      </div>
                      <div className="meta" style={{ marginBottom: 10 }}>Common Data Set</div>
                      <p className="lab-school-display">{school.name}</p>
                      <p style={{ fontSize: 14.5, margin: "12px 0 0", opacity: 0.92 }}>
                        {school.firstSentence}
                      </p>
                      <div className="mono" style={{ display: "flex", flexWrap: "wrap", gap: "8px 18px", marginTop: 14, fontSize: 11.5 }}>
                        <span>{school.location.toUpperCase()}</span>
                        <span>IPEDS {school.ipedsId}</span>
                        {school.carnegieCode ? <span>CARNEGIE CLASS {school.carnegieCode}</span> : null}
                      </div>
                    </div>
                    <div className="cd-school-header__aside cd-school-header__actions">
                      <div className="meta cd-school-header__count">
                        <span className="cd-school-header__glyph">§</span>
                        <span>{school.reportCount} reports</span>
                        <span className="cd-school-header__years">{school.yearSpan}</span>
                      </div>
                      <ShareButton surface="school" title={`${school.name} Common Data Set`} path={`/schools/${school.slug}`} />
                      <ShortlistPinControl schoolKey={school.slug} schoolName={school.name} surface="school_hub" />
                    </div>
                    <SchoolQuadFigure quad={school.quad} />
                  </header>
                </div>
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed Library Masthead (+ 1-Click Latest Original Report)</span>
                <span>{mastheadStyle === "paper-accent" ? "Rec: Paper-first folio + 4px WCAG ink bar" : "Alt: Dark ink folio"}</span>
              </div>
              <div className="lab-specimen__body" style={{ padding: 0 }}>
                {mastheadStyle === "paper-accent" ? (
                  <header
                    className="qf-lib-folio"
                    style={{ ["--school-accent" as string]: school.inks.a }}
                  >
                    <div className="qf-lib-folio__grid">
                      <div>
                        <div className="qf-lib-folio__crumb">
                          <Link href="/schools">Schools</Link>
                          <span aria-hidden="true">/</span>
                          <span className="school-crumb-with-glyph">
                            <SchoolGlyph size="lg" brandColors={school.brandColors} />
                            <span>{school.name}</span>
                          </span>
                        </div>
                        <span className="qf-lib-eyebrow">Common Data Set Archive · {school.yearSpan}</span>
                        <p className="lab-school-display">{school.name}</p>
                        <p className="qf-lib-folio__lede">{school.firstSentence}</p>
                        <div className="qf-lib-folio__meta">
                          <span>{school.location}</span>
                          <span>IPEDS {school.ipedsId}</span>
                          {school.carnegieCode ? <span>Carnegie {school.carnegieCode}</span> : null}
                          <span>{school.reportCount} archived years</span>
                        </div>
                        <div className="qf-lib-folio__actions">
                          <a
                            href={school.latestOriginalPdfUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="cd-btn"
                          >
                            Latest {school.latestReportYear} original file (PDF) ↗
                          </a>
                          <ShareButton surface="school" title={`${school.name} Common Data Set`} path={`/schools/${school.slug}`} />
                          <ShortlistPinControl schoolKey={school.slug} schoolName={school.name} surface="school_hub" />
                        </div>
                      </div>
                      <div className="qf-lib-folio__aside">
                        <figure className="qf-lib-folio__photo">
                          <img src={school.quad.jpgSrc} alt={school.quad.alt} width={school.quad.width} height={school.quad.height} />
                          <figcaption>
                            {school.quad.placeName} · {school.quad.license} ·{" "}
                            <a href={school.quad.commonsUrl} target="_blank" rel="noopener noreferrer">Wikimedia Commons</a>
                          </figcaption>
                        </figure>
                      </div>
                    </div>
                  </header>
                ) : (
                  <div {...inkProps} style={{ ...inkProps.style, padding: "22px 24px" }}>
                    <header className="cd-school-header cd-school-header--with-quad cd-school-header--quad-actions">
                      <div className="cd-school-header__main">
                        <div className="meta" style={{ marginBottom: 8 }}>Common Data Set · {school.yearSpan}</div>
                        <p className="lab-school-display">{school.name}</p>
                        <p style={{ fontSize: 15, margin: "10px 0 14px", opacity: 0.94 }}>{school.firstSentence}</p>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                          <a href={school.latestOriginalPdfUrl} target="_blank" rel="noopener noreferrer" className="cd-btn">
                            Latest {school.latestReportYear} original (PDF) ↗
                          </a>
                        </div>
                      </div>
                      <div className="cd-school-header__aside cd-school-header__actions">
                        <ShareButton surface="school" title={`${school.name} Common Data Set`} path={`/schools/${school.slug}`} />
                        <ShortlistPinControl schoolKey={school.slug} schoolName={school.name} surface="school_hub" />
                      </div>
                      <SchoolQuadFigure quad={school.quad} />
                    </header>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 3. Eight-Metric Presentation */}
      <section id="sec-metrics" className="lab-section">
        <div className="lab-section__head">
          <h2>3. Eight-Metric Presentation ({school.name})</h2>
          <span className="cd-chip cd-chip--forest">
            {school.earlyDecision ? "Has binding ED" : "No ED — zero empty ED box"}
          </span>
        </div>
        <p className="lab-section__note">
          Switch the toolbar above between Bowdoin (ED), Purdue (Public, In-state/OOS split sticker, NO binding ED), and Goshen (Sparse/IPEDS). Notice how LibraryMetricBand promotes headline figures to Newsreader editorial scale while preserving all {school.cells.length} qualified metrics, NetPriceDetails ⓘ, sparklines, percentile bars, source links, and the anti-subtraction guard.
        </p>

        <div className="lab-stack">
          {showExisting && (
            <div className="lab-specimen cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing {"<MetricBand />"} (Uniform {school.cells.length}-cell grid)</span>
                <span>Mono figures · hairline cell grid</span>
              </div>
              <div className="lab-specimen__body">
                <MetricBand
                  cells={school.cells}
                  ariaLabel={`${school.name} existing key figures`}
                  reportHref={school.latestReportHref}
                  reportYear={school.latestReportYear}
                  acceptanceRateHref={`/schools/${school.slug}/acceptance-rate`}
                />
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed {"<LibraryMetricBand />"} (2-tier headline strip + supporting ledger)</span>
                <span>All {school.cells.length} metrics kept · Zero empty ED tiles</span>
              </div>
              <div className="lab-specimen__body">
                <LibraryMetricBand
                  cells={school.cells}
                  ariaLabel={`${school.name} Library key figures`}
                  reportHref={school.latestReportHref}
                  reportYear={school.latestReportYear}
                  acceptanceRateHref={`/schools/${school.slug}/acceptance-rate`}
                  earlyDecision={school.earlyDecision}
                />
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 4. Real Admissions Chart */}
      <section id="sec-chart" className="lab-section">
        <div className="lab-section__head">
          <h2>4. Admissions Chart ({"<AdmissionsTrendPlot />"} · Bowdoin 2022–2025)</h2>
          <span className="cd-chip">Production SVG geometry + keyboard select + tabular ledger</span>
        </div>
        <p className="lab-section__note">
          Identical SSR geometry from buildAdmissionsChange() (+50% applicants, +11% admitted, +1% enrolled). Library styling keeps zero CLS, exact counts, and keyboard year selector while warming the plot card (#fffef8) and ledger (#e9eddf) with higher-contrast #254f39 accents.
        </p>

        <div className="lab-stack">
          {showExisting && (
            <div className="lab-specimen cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing {"<AdmissionsTrendPlot />"}</span>
                <span>--forest #3f5b3a · transparent ledger</span>
              </div>
              <div className="lab-specimen__body">
                <AdmissionsTrendPlot model={bowdoinAdmissions} />
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed Library {"<AdmissionsTrendPlot />"}</span>
                <span>#fffef8 plot plate · #e9eddf side ledger · #254f39 accent</span>
              </div>
              <div className="lab-specimen__body">
                <AdmissionsTrendPlot model={bowdoinAdmissions} />
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 5. Dense Research Interface: Browse Filters & Results Table */}
      <section id="sec-browse" className="lab-section">
        <div className="lab-section__head">
          <h2>5. Dense Research Interface: {"<FilterPanel />"} & {"<ResultsTable />"}</h2>
          <span className="cd-chip">Live rankSchools() over 8 core schools · Interactive</span>
        </div>
        <p className="lab-section__note">
          Both panes bind to real PRD 049 FilterPanel and sortable ResultsTable components with C1 selectivity controls, MajorPicker, SAT/Yield/Retention columns, and tabular numerals. Try sorting or toggling Public/Private below.
        </p>

        <div className="lab-stack">
          {showExisting && (
            <div className="lab-specimen cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing Discovery Filters & 9-Column ResultsTable</span>
                <span>#faf6ec surface · #e9e3d4 table headers</span>
              </div>
              <div className="lab-specimen__body lab-dense-browse">
                <FilterPanel
                  headingId="dsc-filters-existing"
                  filters={filters}
                  onChange={setFilters}
                  selectivity={selectivity}
                  onSelectivity={setSelectivity}
                  excludeSpecialty={excludeSpecialty}
                  onExcludeSpecialty={setExcludeSpecialty}
                  concepts={concepts}
                  extendedStatus="idle"
                  majorDepth={majorDepth}
                  onMajorDepth={setMajorDepth}
                />
                <ResultsTable
                  rows={rankedRows}
                  weights={DEFAULT_WEIGHTS}
                  filters={filters}
                  concepts={concepts}
                  ordered={false}
                  sort={sort}
                  onSort={toggleSort}
                  bracket="avg"
                  pins={pins}
                  pinsFull={false}
                  onTogglePin={togglePin}
                  onOpenSchool={() => {}}
                />
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed Library Discovery Filters & ResultsTable</span>
                <span>#fffef8 rows · #e9eddf sticky headers · #254f39 active rules</span>
              </div>
              <div className="lab-specimen__body lab-dense-browse">
                <FilterPanel
                  headingId="dsc-filters-library"
                  filters={filters}
                  onChange={setFilters}
                  selectivity={selectivity}
                  onSelectivity={setSelectivity}
                  excludeSpecialty={excludeSpecialty}
                  onExcludeSpecialty={setExcludeSpecialty}
                  concepts={concepts}
                  extendedStatus="idle"
                  majorDepth={majorDepth}
                  onMajorDepth={setMajorDepth}
                />
                <ResultsTable
                  rows={rankedRows}
                  weights={DEFAULT_WEIGHTS}
                  filters={filters}
                  concepts={concepts}
                  ordered={false}
                  sort={sort}
                  onSort={toggleSort}
                  bracket="avg"
                  pins={pins}
                  pinsFull={false}
                  onTogglePin={togglePin}
                  onOpenSchool={() => {}}
                />
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 6. Keep in mind caution */}
      <section id="sec-caution" className="lab-section">
        <div className="lab-section__head">
          <h2>6. “Keep in mind” Archival Caution & Governed Insight ({school.name})</h2>
          <button
            type="button"
            className="lab-pill-btn"
            aria-pressed={cautionFoldMobile}
            onClick={() => setCautionFoldMobile((v) => !v)}
          >
            {cautionFoldMobile ? "Previewing: Compact folded caution (mobile candidate)" : "Previewing: Full inline caution"}
          </button>
        </div>
        <p className="lab-section__note">
          Uses real ArchiveLead governed insight + deterministic Keep in mind cautions. Toggle compact folding above to evaluate Phase 0’s mobile fold improvement while preserving full caution text on demand.
        </p>

        <div className={viewMode === "both" ? "lab-split" : "lab-stack"}>
          {showExisting && (
            <div className="lab-specimen cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing {"<ArchiveLead />"} & .cd-cautions</span>
                <span>Hairline border</span>
              </div>
              <div className="lab-specimen__body">
                <ArchiveLead
                  lead={school.lead}
                  insight={schoolFixtures.bowdoin.insight}
                  showHeading={false}
                />
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed Library Archival Caution</span>
                <span>#f6ead1 bg · #96501c rule · aria-hidden mark</span>
              </div>
              <div className="lab-specimen__body">
                {cautionFoldMobile ? (
                  <div className="cd-cautions" data-testid="preview-folded-caution">
                    <div className="cd-cautions__head">
                      <LibraryGlassesIcon />
                      <h2 className="cd-archive-lead__heading">Keep in mind (2 notes)</h2>
                    </div>
                    <details>
                      <summary style={{ color: "var(--ochre-ink)", fontWeight: 600 }}>
                        Read methodology & cohort notes for this college
                      </summary>
                      <div style={{ marginTop: 10 }}>
                        <ArchiveLead
                          lead={school.lead}
                          insight={schoolFixtures.bowdoin.insight}
                          showHeading={false}
                        />
                      </div>
                    </details>
                  </div>
                ) : (
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                      <LibraryGlassesIcon />
                      <span className="mono" style={{ fontSize: 11, color: "var(--ochre-ink)", fontWeight: 600 }}>
                        ARCHIVAL CAUTION TINT (#f6ead1 / #96501c · 6.97:1 heading contrast)
                      </span>
                    </div>
                    <ArchiveLead
                      lead={school.lead}
                      insight={schoolFixtures.bowdoin.insight}
                      showHeading={false}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 7. Source Citation & Original Document Ledger */}
      <section id="sec-sources" className="lab-section">
        <div className="lab-section__head">
          <h2>7. Source Citation & Original Reports Ledger ({school.name})</h2>
          <span className="cd-chip">No invented #page=N or unbacked NPC URLs</span>
        </div>
        <p className="lab-section__note">
          Uses real SchoolDocumentsLedger and DocumentCard components plus Quadfile’s verified #sec-* tables, archived PDF/XLSX links, and Scorecard provenance notes.
        </p>

        <div className={viewMode === "both" ? "lab-split" : "lab-stack"}>
          {showExisting && (
            <div className="lab-specimen cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing {"<SchoolDocumentsLedger />"}</span>
                <span>Rule-2 ledger + dashed rows</span>
              </div>
              <div className="lab-specimen__body">
                <SchoolDocumentsLedger groups={school.documentGroups} />
                <p className="mono" style={{ fontSize: 11.5, color: "var(--ink-3)", marginTop: 12 }}>
                  {school.scorecardNote}
                </p>
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed Library Reading-Room Ledger</span>
                <span>#fffef8 folio card · green cite links · clear badges</span>
              </div>
              <div className="lab-specimen__body">
                <SchoolDocumentsLedger groups={school.documentGroups} />
                <p className="mono" style={{ fontSize: 11.5, color: "var(--ink-3)", marginTop: 12 }}>
                  {school.scorecardNote}
                </p>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 8. Buttons, Inputs, States & Keyboard Focus */}
      <section id="sec-controls" className="lab-section">
        <div className="lab-section__head">
          <h2>8. Buttons, Inputs, Missing Data & Keyboard Focus States (D2)</h2>
          <span className="cd-chip cd-chip--forest">3px --forest focus ring · Zero blue</span>
        </div>
        <p className="lab-section__note">
          Press Tab across controls to test real focus rings; each side also renders an always-visible focus-state preview showing existing 2px #3f5b3a vs Library 3px #254f39 + #f7f5eb halo.
        </p>

        <div className={viewMode === "both" ? "lab-split" : "lab-stack"}>
          {showExisting && (
            <div className="lab-specimen cd-theme">
              <div className="lab-specimen__bar">
                <span>Existing Controls (2px --forest focus · #1c1e1b fill)</span>
                <span>tokens.css defaults</span>
              </div>
              <div className="lab-specimen__body lab-controls-grid">
                <div className="lab-control-row">
                  <button type="button" className="cd-btn">Primary action</button>
                  <button type="button" className="cd-btn cd-btn--ghost">Secondary ghost</button>
                  <button type="button" className="cd-btn" disabled>Disabled</button>
                  <button type="button" className="cd-btn cd-btn--ghost lab-focus-visible-sim">Simulated focus</button>
                </div>
                <div className="lab-control-row">
                  <label htmlFor="ctrl-existing-input" style={{ fontSize: 13.5 }}>
                    <span style={{ display: "block" }}>School filter</span>
                    <input
                      id="ctrl-existing-input"
                      type="text"
                      defaultValue="Bowdoin"
                      className="dsc-input"
                      style={{ marginTop: 4 }}
                    />
                  </label>
                  <label htmlFor="ctrl-existing-select" style={{ fontSize: 13.5 }}>
                    <span style={{ display: "block" }}>CDS year</span>
                    <select id="ctrl-existing-select" defaultValue="2025-26" className="dsc-input" style={{ marginTop: 4 }}>
                      <option value="2025-26">2025–26 (Latest)</option>
                      <option value="2024-25">2024–25</option>
                    </select>
                  </label>
                </div>
                <div className="lab-control-row">
                  <span className="cd-chip cd-chip--forest">Extracted</span>
                  <span className="cd-chip cd-chip--ochre">Check source</span>
                  <span className="cd-chip cd-chip--brick">Withheld</span>
                  <span className="mono nums" style={{ fontSize: 13, color: "var(--ink-3)" }}>
                    Missing SAT share: — (not reported)
                  </span>
                </div>
              </div>
            </div>
          )}

          {showLibrary && (
            <div className="lab-specimen lab-specimen--library cd-theme qf-library">
              <div className="lab-specimen__bar">
                <span>Proposed Library Controls (3px #254f39 focus + halo)</span>
                <span>Forest #254f39 primary · #fffef8 fields</span>
              </div>
              <div className="lab-specimen__body lab-controls-grid">
                <div className="lab-control-row">
                  <button type="button" className="cd-btn">Primary action</button>
                  <button type="button" className="cd-btn cd-btn--ghost">Secondary ghost</button>
                  <button type="button" className="cd-btn" disabled>Disabled</button>
                  <button type="button" className="cd-btn cd-btn--ghost lab-focus-visible-sim">Simulated focus</button>
                </div>
                <div className="lab-control-row">
                  <label htmlFor="ctrl-lib-input" style={{ fontSize: 13.5 }}>
                    <span style={{ display: "block" }}>School filter</span>
                    <input
                      id="ctrl-lib-input"
                      type="text"
                      defaultValue="Bowdoin"
                      className="dsc-input"
                      style={{ marginTop: 4 }}
                    />
                  </label>
                  <label htmlFor="ctrl-lib-select" style={{ fontSize: 13.5 }}>
                    <span style={{ display: "block" }}>CDS year</span>
                    <select id="ctrl-lib-select" defaultValue="2025-26" className="dsc-input" style={{ marginTop: 4 }}>
                      <option value="2025-26">2025–26 (Latest)</option>
                      <option value="2024-25">2024–25</option>
                    </select>
                  </label>
                </div>
                <div className="lab-control-row">
                  <span className="cd-chip cd-chip--forest">Extracted</span>
                  <span className="cd-chip cd-chip--ochre">Check source</span>
                  <span className="cd-chip cd-chip--brick">Withheld</span>
                  <span className="mono nums" style={{ fontSize: 13, color: "var(--ink-3)" }}>
                    Missing SAT share: — (not reported)
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
