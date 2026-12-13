"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { NetPriceDetails } from "@/components/NetPriceDetails";
import { CheckList, LevelControl, RadioSegment, Section, Toggle } from "@/components/discovery/controls";
import { RESEARCH_TOPICS } from "@/components/discovery/AiPromptStudio";
import { AlsoAskPanel } from "@/components/discovery/AlsoAskPanel";
import { BRACKET_OPTIONS } from "@/components/discovery/PriorityPanel";
import { bandChoice, MajorPicker, type BandChoice } from "@/components/discovery/FilterPanel";
import { DEFAULT_SORT_DIR, type SortDir } from "@/components/discovery/ResultsTable";
import { netPriceControlFromIpeds, netPriceShort } from "@/lib/net-price-copy";
import type { ChecklistItem } from "@/lib/discovery-prompt";
import {
  BALANCED_MAX_SELECTIVE,
  TOP_N,
  cardSummary,
  formatAdmitRate,
  searchCatalog,
} from "@/lib/discovery-ranker";
import {
  ADMIT_BAND_PRESETS,
  BADGE_LABEL,
  BRACKET_LABEL,
  GROUP_CHIP_LABEL,
  LOCALE_LABEL,
  MAJOR_CAVEAT,
  MISSION_OPTIONS,
  REGION_OPTIONS,
  SIZE_LABEL,
  admitBandFromInputs,
  admitBandInverted,
  cardBadges,
  cdsStamps,
  cohortRateText,
  count,
  drawerContent,
  majorCaveats,
  shortlistKey,
  sourceLabel,
  tableReasonColumns,
  twoOrMoreNote,
  usd,
  whySurfaced,
  type PresetId,
  type StudioSettings,
  type TableSortKey,
} from "@/lib/discovery-ui";
import {
  NET_PRICE_BRACKETS,
  SUBGROUPS,
  type ConceptInfo,
  type ControlFilter,
  type DiscoveryFilters,
  type DiscoverySchool,
  type DiscoveryWeights,
  type Level,
  type LocaleBucket,
  type NetPriceBracket,
  type RankedSchool,
  type SizeBucket,
} from "@/lib/discovery-types";
import {
  SELECTIVITY_PLAIN,
  blankExploreSettings,
  computeRecoverySuggestions,
  evidenceRoleTag,
  type PlainChip,
} from "./explore-helpers";

export function ExplorePreviewBar({ active }: { active: "a" | "b" }) {
  return (
    <div className="ex-preview-bar" role="region" aria-label="Phase 4B design preview switcher">
      <span className="ex-preview-bar__title">
        Phase 4B Design Exploration · Local Preview Only
      </span>
      <div className="ex-preview-bar__tabs">
        <Link
          href="/ink-lab/browse-a"
          className="ex-preview-tab"
          aria-current={active === "a" ? "page" : undefined}
        >
          Alternative A: Guided Discovery
        </Link>
        <Link
          href="/ink-lab/browse-b"
          className="ex-preview-tab"
          aria-current={active === "b" ? "page" : undefined}
        >
          Alternative B: Live Exploration
        </Link>
      </div>
    </div>
  );
}

export function ExampleMotifIcon({ id }: { id: PresetId }) {
  switch (id) {
    case "outcomes_for_me":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <polygon points="15.5,8.5 13.4,13.4 8.5,15.5 10.6,10.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case "affordable_nursing":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M6 4v5a4 4 0 0 0 8 0V4" />
          <path d="M10 13v3a4 4 0 0 0 8 0v-2" />
          <circle cx="18" cy="12" r="2" />
        </svg>
      );
    case "cs_engineering":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1" />
        </svg>
      );
    case "intl_support":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <path d="M3 12h18" />
        </svg>
      );
    case "grants_residential":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M3 9l9-5 9 5" />
          <path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 19h18" />
        </svg>
      );
  }
}

export const EXAMPLE_ROLE_TAGS: Record<PresetId, { text: string; kind: "req" | "pref" }[]> = {
  outcomes_for_me: [{ text: "Prefer graduation rate", kind: "pref" }],
  affordable_nursing: [
    { text: "Must have Nursing", kind: "req" },
    { text: "Prefer $0–48k price", kind: "pref" },
  ],
  cs_engineering: [
    { text: "Must have CS / Eng", kind: "req" },
    { text: "Prefer earnings + grad", kind: "pref" },
  ],
  intl_support: [
    { text: "Must publish intl aid", kind: "req" },
    { text: "Prefer intl outcomes", kind: "pref" },
  ],
  grants_residential: [
    { text: "Must fit size / admit", kind: "req" },
    { text: "Prefer grants + housing", kind: "pref" },
  ],
};

export function OptionalCommunitySection({
  weights,
  onChange,
  promptNote,
}: {
  weights: DiscoveryWeights;
  onChange: (next: DiscoveryWeights) => void;
  promptNote?: boolean;
}) {
  const noGroups = weights.groups.length === 0;
  const [woke, setWoke] = useState("");
  return (
    <div className="ex-community-box">
      <p className="ex-community-box__privacy">
        <strong>Optional · Student community & graduation outcomes.</strong> Stays strictly in this
        browser tab — never sent to Quadfile or stored. Federal records report groups separately,
        not combined, and omit religious or LGBTQ+ identity.
      </p>
      <CheckList
        legend="Student groups to highlight (optional)"
        options={SUBGROUPS.map((g) => ({ id: g, label: GROUP_CHIP_LABEL[g] }))}
        selected={weights.groups}
        onChange={(picked) => {
          const groups = SUBGROUPS.filter((g) => picked.includes(g));
          const wake = noGroups && groups.length > 0 && weights.outcomes === "off" && weights.community === "off";
          setWoke(wake ? "Graduation rate for your selected group is now set to Nice to have." : "");
          onChange({ ...weights, groups, ...(wake ? { outcomes: "nice" as Level } : {}) });
        }}
      />
      <p className="dsc-hint dsc-woke" role="status">
        {noGroups ? "" : woke}
      </p>
      {promptNote && noGroups ? (
        <p className="dsc-prompt" role="note">
          Pick one or more groups above to highlight how students with shared backgrounds graduate and their share of the campus.
        </p>
      ) : null}
      {!noGroups ? (
        <div className="dsc-reveal dsc-groupweights" style={{ marginTop: 10 }}>
          <LevelControl
            legend="Graduation rate for these students"
            value={weights.outcomes}
            onChange={(v) => onChange({ ...weights, outcomes: v })}
          />
          <LevelControl
            legend="Share & size on campus"
            value={weights.community}
            onChange={(v) => onChange({ ...weights, community: v })}
          />
        </div>
      ) : null}
    </div>
  );
}

export function PlainActiveSearchBar({
  chips,
  selectivityNote,
  onRemoveChip,
  onOpenControls,
  onResetAll,
  hideCountCopy = true,
  matchLine,
}: {
  chips: readonly PlainChip[];
  selectivityNote: string | null;
  onRemoveChip: (id: string) => void;
  onOpenControls: () => void;
  onResetAll: () => void;
  hideCountCopy?: boolean;
  matchLine?: string;
}) {
  return (
    <section className="ex-summary-bar" aria-label="Your search criteria">
      <div className="ex-summary-bar__head">
        <div>
          <span className="dsc-recipe__title meta">Your search</span>
          {!hideCountCopy && matchLine ? (
            <p className="ex-count-main nums" style={{ marginTop: 2 }}>
              {matchLine}
            </p>
          ) : null}
        </div>
        <div className="ex-summary-bar__actions">
          <button type="button" className="ex-linkbtn" onClick={onOpenControls}>
            All controls
          </button>
          <button type="button" className="ex-linkbtn" onClick={onResetAll}>
            Start over
          </button>
        </div>
      </div>

      {chips.length > 0 || selectivityNote ? (
        <>
          <ul className="ex-chips" aria-label="Active requirements, preferences, and prompt notes">
            {chips.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className={`ex-chip-btn ex-chip-btn--${c.kind}`}
                  onClick={() => onRemoveChip(c.id)}
                >
                  <span className="ex-chip-role">
                    {c.kind === "requirement" ? "Must have" : c.kind === "preference" ? "Prioritize" : "AI note"}
                  </span>
                  <span>{c.label}</span>
                  <span className="sr-only">, remove</span> <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
            {selectivityNote ? <li className="dsc-recipe__note">{selectivityNote}</li> : null}
          </ul>
          <p className="dsc-recipe__legend">
            <strong>Must have</strong> narrows which colleges appear · <strong>Prioritize</strong> pushes matching colleges higher.
          </p>
        </>
      ) : (
        <p className="dsc-hint" style={{ marginTop: 6 }}>
          No requirements or preferences chosen yet — showing all four-year colleges A–Z.
        </p>
      )}
    </section>
  );
}

export function ExploreQuickAdd({
  schools,
  pins,
  full,
  onToggle,
  inputRefExternal,
}: {
  schools: readonly DiscoverySchool[] | null;
  pins: readonly string[];
  full: boolean;
  onToggle: (s: DiscoverySchool) => void;
  inputRefExternal?: React.MutableRefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState("");
  const localRef = useRef<HTMLInputElement | null>(null);
  const inputId = useId();
  const listId = useId();
  const hits = useMemo(() => (schools && query.trim() ? searchCatalog(schools, query, 8) : []), [schools, query]);
  const searching = Boolean(query.trim() && schools);

  return (
    <div className="dsc-quickadd" role="search" aria-label="Look up a college by name">
      <label htmlFor={inputId} className="dsc-legend">
        Add a school you have in mind
      </label>
      <div className="dsc-quickadd__inputwrap">
        <input
          ref={(node) => {
            localRef.current = node;
            if (inputRefExternal) inputRefExternal.current = node;
          }}
          id={inputId}
          type="search"
          className="dsc-input"
          placeholder={schools ? "School name, city, or state" : "Loading schools…"}
          disabled={!schools}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-controls={listId}
          autoComplete="off"
        />
        {query ? (
          <button
            type="button"
            className="dsc-quickadd__clear mono"
            aria-label="Clear school lookup"
            onClick={() => {
              setQuery("");
              localRef.current?.focus();
            }}
          >
            Clear
          </button>
        ) : null}
      </div>
      <p className="dsc-hint dsc-quickadd__status" role="status" aria-live="polite">
        {!searching ? "" : hits.length === 0 ? "No school matches that name." : `${hits.length} found`}
      </p>
      <div id={listId} className="dsc-quickadd__results">
        {hits.length ? (
          <ul className="dsc-quickadd__list">
            {hits.map((s) => {
              const pinned = pins.includes(shortlistKey(s));
              return (
                <li key={s.unitid}>
                  <span className="dsc-quickadd__name">
                    {s.name} <span className="dsc-quickadd__place">· {s.city}, {s.state}</span>
                  </span>
                  <button
                    type="button"
                    className="dsc-pin"
                    aria-pressed={pinned}
                    disabled={!pinned && full}
                    onClick={() => onToggle(s)}
                  >
                    <span aria-hidden="true">{pinned ? "✓ " : "+ "}</span>
                    {pinned ? "Saved" : "Save"}
                    <span className="sr-only">: {s.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

export function ExploreResultsHeader({
  headingId,
  countText,
  ordered,
  customSort,
  capActive,
  onIncludeAllSelective,
  view,
  onView,
  quickAdd,
}: {
  headingId: string;
  countText: string;
  ordered: boolean;
  customSort: boolean;
  capActive: boolean;
  onIncludeAllSelective: () => void;
  view: "cards" | "table";
  onView: (v: "cards" | "table") => void;
  quickAdd: ReactNode;
}) {
  return (
    <div className="ex-results-top">
      <div>
        <div className="ex-results-head">
          <h2 className="ex-h2" id={headingId}>
            Matching colleges
          </h2>
          <div className="cd-segmented" role="group" aria-label="Result view">
            <button
              type="button"
              className="cd-segmented__btn"
              aria-pressed={view === "cards"}
              data-active={view === "cards" ? "true" : "false"}
              onClick={() => onView("cards")}
            >
              Cards
            </button>
            <button
              type="button"
              className="cd-segmented__btn"
              aria-pressed={view === "table"}
              data-active={view === "table" ? "true" : "false"}
              onClick={() => onView("table")}
            >
              Table
            </button>
          </div>
        </div>
        <p className="ex-count-main nums" data-testid="ex-result-count">
          {countText}
        </p>
        <p className="ex-order-note">
          {customSort
            ? "Sorted by the table column you selected."
            : ordered
              ? "Ordered by your preferences, not a Quadfile grade."
              : "Listed A–Z until you add a preference."}
          {capActive ? (
            <>
              {" "}
              Up to {BALANCED_MAX_SELECTIVE} under-15% admit schools appear in the top {TOP_N} (
              <button type="button" className="ex-linkbtn" onClick={onIncludeAllSelective}>
                include all selective colleges
              </button>
              ).
            </>
          ) : null}
        </p>
      </div>
      {quickAdd}
    </div>
  );
}

export function ExploreResultCard({
  ranked,
  weights,
  filters,
  concepts,
  ordered,
  referenceCount,
  pinned,
  pinDisabled,
  onTogglePin,
}: {
  ranked: RankedSchool;
  weights: DiscoveryWeights;
  filters: DiscoveryFilters;
  concepts: readonly ConceptInfo[];
  ordered: boolean;
  referenceCount: number;
  pinned: boolean;
  pinDisabled: boolean;
  onTogglePin: () => void;
}) {
  const card = cardSummary(ranked);
  const s = ranked.school;
  const reasons = whySurfaced(s, weights, filters, concepts);
  const stamps = cdsStamps(s);
  const drawer = drawerContent(ranked, concepts, filters.majors);
  const headingId = `ex-card-${card.unitid}`;
  const badges = cardBadges(card.badges, filters.missions);
  const groupsShown = weights.groups.length > 0 && (weights.outcomes !== "off" || weights.community !== "off");
  const multiracial = groupsShown ? twoOrMoreNote(s, weights.groups) : null;

  return (
    <article className={`dsc-card cd-card${ordered ? "" : " dsc-card--plain"}`} aria-labelledby={headingId}>
      <div className="dsc-card__top">
        <div className="dsc-card__rank nums">
          <span className="sr-only">Number </span>
          {card.rank}
        </div>
        <div className="dsc-card__id">
          <h3 id={headingId} className="dsc-card__name">
            {card.slug ? <Link href={`/schools/${card.slug}`}>{card.name}</Link> : card.name}
          </h3>
          <p className="dsc-card__place">
            {card.city}, {card.state} · {card.control}
            {s.universe === "extended" ? " · Specialty, online or small campus" : ""}
          </p>
          {badges.length ? (
            <p className="dsc-card__badges">
              {badges.map((b) => (
                <span key={b} className="cd-chip">
                  {BADGE_LABEL[b]}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        <div className="dsc-card__aside">
          <div className="dsc-card__admit">
            <span className="meta">Admit rate</span>
            <span className="dsc-card__admit-value nums">{card.admitRate ?? "—"}</span>
            {card.admitSource ? <span className="dsc-card__src">{sourceLabel(card.admitSource)}</span> : null}
          </div>
          <button
            type="button"
            className="dsc-pin dsc-pin--card"
            aria-pressed={pinned}
            disabled={pinDisabled && !pinned}
            onClick={onTogglePin}
          >
            <span aria-hidden="true">{pinned ? "✓ " : "+ "}</span>
            {pinned ? "Saved" : "Save"}
            <span className="sr-only">: {card.name}</span>
          </button>
        </div>
      </div>

      {card.missingKeyData ? (
        <p className="ex-missing-banner" role="note">
          <strong>Missing or suppressed data for some of your preferences</strong> — shown below colleges with complete records for the criteria you selected.
        </p>
      ) : null}

      {ordered && reasons.length ? (
        <div className="ex-evidence">
          <div className="ex-evidence__head">
            <h4 className="ex-evidence__title">How it fits what you chose</h4>
            <span className="dsc-why__sub">Direct metrics from your active criteria</span>
          </div>
          <dl className="dsc-why__list">
            {reasons.map((r) => {
              const role = evidenceRoleTag(r.key, weights);
              const isMajor = r.key.startsWith("major_");
              return (
                <div key={r.key} className="ex-evidence__row">
                  <dt className="ex-evidence__dt">
                    <span className={`ex-evidence__tag ex-evidence__tag--${role.kind}`}>{role.text}</span>
                    <span>
                      {r.key.startsWith("net_price_") ? (
                        <NetPriceDetails control={netPriceControlFromIpeds(s.control)}>
                          {r.label}
                        </NetPriceDetails>
                      ) : (
                        r.label
                      )}
                    </span>
                  </dt>
                  <dd>
                    <span className="nums">{r.value}</span>{" "}
                    {r.notes.map((n) => (
                      <span key={n} className="dsc-why__note">
                        {isMajor && n.includes("Confirm first-year")
                          ? "Reported IPEDS bachelor’s degrees awarded — confirm current first-year direct entry."
                          : n}
                      </span>
                    ))}
                  </dd>
                </div>
              );
            })}
          </dl>
          {multiracial ? <p className="dsc-why__foot">{multiracial}</p> : null}
        </div>
      ) : null}

      {stamps.length ? (
        <ul className="dsc-stamps" aria-label="From the school’s Common Data Set">
          {stamps.map((st) => (
            <li key={st.key} className="dsc-stamp">
              {st.text}
            </li>
          ))}
        </ul>
      ) : null}

      {ordered ? (
        <details className="dsc-drawer">
          <summary>How your list is ordered</summary>
          <div className="dsc-drawer__body">
            {drawer.rows.length ? (
              <table className="dsc-drawer__table">
                <caption className="sr-only">
                  Where {card.name} sits on each preference among {referenceCount.toLocaleString("en-US")} four-year colleges
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Preference</th>
                    <th scope="col">Importance</th>
                    <th scope="col">Among four-year colleges</th>
                  </tr>
                </thead>
                <tbody>
                  {drawer.rows.map((row) => (
                    <tr key={row.label}>
                      <th scope="row">{row.label}</th>
                      <td>{row.level}</td>
                      <td className="nums">{row.percentile}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <p className="dsc-drawer__line">
              Overall 6-year graduation rate: <span className="nums">{drawer.overallGrad}</span>
            </p>
            <p className="dsc-hint">
              Percentiles compare this school with {referenceCount.toLocaleString("en-US")} traditional four-year colleges on federal data only.{" "}
              <Link href="/methodology/discovery">How ordering works</Link>
            </p>
          </div>
        </details>
      ) : null}
    </article>
  );
}

function BookmarkSvg({ filled }: { filled: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M4 2.5h8v11l-4-2.8-4 2.8z" strokeLinejoin="round" />
    </svg>
  );
}

export function ExploreResultsTable({
  rows,
  weights,
  filters,
  concepts,
  ordered,
  sort,
  onSort,
  bracket,
  pins,
  pinsFull,
  onTogglePin,
}: {
  rows: readonly RankedSchool[];
  weights: DiscoveryWeights;
  filters: DiscoveryFilters;
  concepts: readonly ConceptInfo[];
  ordered: boolean;
  sort: { key: TableSortKey; dir: SortDir };
  onSort: (k: TableSortKey) => void;
  bracket: NetPriceBracket;
  pins: readonly string[];
  pinsFull: boolean;
  onTogglePin: (s: DiscoverySchool) => void;
}) {
  const priorityCols = tableReasonColumns(weights, filters, concepts);
  const netLabel = bracket === "avg" ? "Net price (average)" : `Net price (${BRACKET_LABEL[bracket]})`;
  const compact = (v: string) => {
    const [head, tail] = v.split(";");
    return tail ? `${head} (small group)` : head;
  };
  const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v)}%`);
  const sat = (s: DiscoverySchool) => {
    const a = s.cds.admissions;
    return a && a.sat25 !== null && a.sat75 !== null ? `${a.sat25}–${a.sat75}` : "—";
  };

  const head = (label: string, key: TableSortKey, className?: string) => {
    const active = sort.key === key;
    return (
      <th scope="col" className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
        <button type="button" className="dsc-sort" onClick={() => onSort(key)}>
          {label}
          <span aria-hidden="true" className="dsc-sort__arrow">
            {active ? (sort.dir === "asc" ? "↑" : "↓") : ""}
          </span>
        </button>
      </th>
    );
  };

  return (
    <div className="dsc-tablebox">
      <p className="dsc-hint">Net price: {netPriceShort("unknown")}</p>
      <div
        className={`dsc-table-wrap ex-results-table dsc-results-table${ordered ? " dsc-results-table--ranked" : ""}`}
        role="region"
        aria-label="Matching colleges, table view"
        tabIndex={0}
      >
        <table className="dsc-table">
          <thead>
            <tr>
              {ordered ? head("#", "rank", "dsc-stick dsc-stick--rank") : null}
              {head("School", "name", "dsc-stick dsc-stick--school")}
              <th scope="col" className="ex-col-pin">Save</th>
              {head("Admit", "admit")}
              {head("Undergrads", "ug")}
              {head("6-yr grad", "overall")}
              {head(netLabel, "net_price")}
              {head("SAT 25–75", "sat")}
              {priorityCols.map((c) => (
                <th key={c.key} scope="col">{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const s = r.school;
              const key = shortlistKey(s);
              const pinned = pins.includes(key);
              const reasons = whySurfaced(s, weights, filters, concepts);
              return (
                <tr key={s.unitid}>
                  {ordered ? <td className="nums dsc-stick dsc-stick--rank">{r.rank}</td> : null}
                  <th scope="row" className="dsc-stick dsc-stick--school">
                    <div className="ex-school-cell-inner">
                      <span className="ex-school-cell-text">
                        {s.slug ? <Link href={`/schools/${s.slug}`}>{s.name}</Link> : s.name}{" "}
                        <span className="dsc-table__place">{s.city}, {s.state}</span>
                      </span>
                      <button
                        type="button"
                        className="ex-cell-bookmark"
                        aria-pressed={pinned}
                        disabled={pinsFull && !pinned}
                        aria-label={`${pinned ? "Remove from shortlist" : "Save to shortlist"}: ${s.name}`}
                        onClick={() => onTogglePin(s)}
                      >
                        <BookmarkSvg filled={pinned} />
                      </button>
                    </div>
                  </th>
                  <td className="ex-col-pin">
                    <button
                      type="button"
                      className="dsc-pin"
                      aria-pressed={pinned}
                      disabled={pinsFull && !pinned}
                      onClick={() => onTogglePin(s)}
                    >
                      <span aria-hidden="true">{pinned ? "✓ " : "+ "}</span>
                      {pinned ? "Saved" : "Save"}
                      <span className="sr-only">: {s.name}</span>
                    </button>
                  </td>
                  <td className="nums">{formatAdmitRate(s) ?? "—"}</td>
                  <td className="nums">{count(s.ug) ?? "—"}</td>
                  <td className="nums">{compact(cohortRateText(s.grad.overall))}</td>
                  <td className="nums">{usd(s.cost.net_price[bracket]) ?? "—"}</td>
                  <td className="nums">{sat(s)}</td>
                  {priorityCols.map((c) => (
                    <td key={c.key} className="nums">{compact(reasons.find((x) => x.key === c.key)?.value ?? "—")}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ExploreEmptyState({
  universe,
  settings,
  concepts,
  onApplySettings,
  onClearRequirements,
}: {
  universe: readonly DiscoverySchool[];
  settings: StudioSettings;
  concepts: readonly ConceptInfo[];
  onApplySettings: (s: StudioSettings) => void;
  onClearRequirements: () => void;
}) {
  const suggestions = useMemo(
    () => computeRecoverySuggestions(universe, settings, concepts),
    [universe, settings, concepts],
  );
  return (
    <div className="ex-empty-card" role="region" aria-label="No colleges match all requirements">
      <h3 className="ex-empty-card__title">No colleges match every requirement together</h3>
      <p className="ex-lead" style={{ fontSize: 14.5, marginTop: 6 }}>
        One of your requirements rules out every college remaining from the others. Remove a single requirement below to restore matches (your preferences stay intact):
      </p>
      {suggestions.length > 0 ? (
        <ul className="ex-recovery-list">
          {suggestions.map((opt) => (
            <li key={opt.id}>
              <button
                type="button"
                className="ex-recovery-btn"
                onClick={() => onApplySettings(opt.nextSettings)}
              >
                <span>Remove “{opt.label}”</span>
                <span className="ex-recovery-count">{opt.matchCount.toLocaleString("en-US")} match</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div style={{ marginTop: 14 }}>
        <button type="button" className="cd-btn" onClick={onClearRequirements}>
          Clear all requirements (keep preferences)
        </button>
      </div>
    </div>
  );
}

export function ExploreShortlistBar({
  items,
  expanded,
  onToggleExpanded,
  onUnpin,
  onClear,
  briefingHref,
}: {
  items: readonly { key: string; name: string }[];
  expanded: boolean;
  onToggleExpanded: () => void;
  onUnpin: (key: string) => void;
  onClear: () => void;
  briefingHref: string;
}) {
  const n = items.length;
  if (n === 0) return null;

  return (
    <section className="ex-tray" aria-label={`Saved shortlist, ${n} colleges`} data-testid="ex-shortlist-tray">
      <div className="ex-tray__bar">
        <div className="ex-tray__left">
          <h2 className="ex-tray__title">
            Saved (<span className="nums">{n}</span>)
          </h2>
          <button
            type="button"
            className="ex-tray__toggle"
            aria-expanded={expanded}
            onClick={onToggleExpanded}
          >
            {expanded ? "Hide list ▴" : "Show list ▾"}
          </button>
          <p className="ex-tray__note ex-tray__note--desktop">
            {n < 2
              ? "Save 2 or more colleges to compare side by side (3–10 makes a balanced list)."
              : "Compare side by side (3–10 makes a balanced list). Export PDF, CSV, or AI prompt later."}
          </p>
        </div>

        {n >= 2 ? (
          <Link href={briefingHref} className="cd-btn ex-tray__compare">
            Compare ({n}) →
          </Link>
        ) : (
          <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
            Save 1 more to compare
          </span>
        )}
      </div>

      {expanded ? (
        <div className="ex-tray__panel">
          <ul className="dsc-tray__list" style={{ marginTop: 0 }} aria-label="Saved schools">
            {items.map((it) => (
              <li key={it.key}>
                <button
                  type="button"
                  className="dsc-pill"
                  aria-label={`Remove ${it.name} from shortlist`}
                  onClick={() => onUnpin(it.key)}
                >
                  {it.name} <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="ex-tray__downstream">
            {n < 2
              ? "Save 2 or more to open your side-by-side comparison. Keep scrolling above to add more colleges anytime."
              : "Inside Compare you can inspect Common Data Sets side by side, download CSV/PDF, or copy an optional AI research prompt."}
            {" · "}
            <button type="button" className="ex-linkbtn" onClick={onClear}>
              Clear all saved
            </button>
          </p>
        </div>
      ) : null}
    </section>
  );
}

export function ExploreAllControlsDrawer({
  open,
  onClose,
  matchLine,
  settings,
  onUpdate,
  concepts,
  excludeSpecialty,
  onExcludeSpecialty,
  checklist,
  onChecklist,
}: {
  open: boolean;
  onClose: () => void;
  matchLine: string;
  settings: StudioSettings;
  onUpdate: (patch: Partial<StudioSettings>) => void;
  concepts: readonly ConceptInfo[];
  excludeSpecialty: boolean;
  onExcludeSpecialty: (v: boolean) => void;
  checklist: readonly ChecklistItem[];
  onChecklist: (next: ChecklistItem[]) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { filters, weights, selectivity } = settings;
  const setF = <K extends keyof DiscoveryFilters>(k: K, v: DiscoveryFilters[K]) =>
    onUpdate({ filters: { ...filters, [k]: v } });
  const setW = <K extends keyof DiscoveryWeights>(k: K, v: DiscoveryWeights[K]) =>
    onUpdate({ weights: { ...weights, [k]: v } });

  const [custom, setCustom] = useState<{ min: string; max: string }>(() =>
    filters.admitBand === null || bandChoice(filters.admitBand) !== "custom"
      ? { min: "", max: "" }
      : {
          min: filters.admitBand.min === null ? "" : String(filters.admitBand.min),
          max: filters.admitBand.max === null ? "" : String(filters.admitBand.max),
        },
  );
  const choice = bandChoice(filters.admitBand);
  const [customOpen, setCustomOpen] = useState(choice === "custom");
  const inverted = customOpen && admitBandInverted(custom.min, custom.max);
  const minId = useId();
  const maxId = useId();

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="dsc-pro"
      aria-labelledby="ex-controls-heading"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="dsc-pro__sheet">
        <div className="dsc-pro__head">
          <div>
            <h2 id="ex-controls-heading" className="dsc-pro__title serif">
              All controls
            </h2>
            <p className="dsc-pro__count nums" style={{ marginTop: 2 }}>{matchLine}</p>
          </div>
          <button type="button" className="cd-btn" onClick={onClose}>
            Done
          </button>
        </div>

        <div className="dsc-pro__body">
          <div className="dsc-pro__cols">
            <div className="dsc-pro__col">
              <section className="dsc-panel" aria-labelledby="ex-req-drawer-h">
                <div className="dsc-panel__head">
                  <h3 id="ex-req-drawer-h" className="dsc-panel__title" style={{ margin: 0 }}>
                    Requirements
                  </h3>
                  <span className="dsc-role-tag dsc-role-tag--filter mono">Must have</span>
                </div>
                <p className="dsc-hint">Determine which colleges appear. Changing these never alters relative preference order.</p>

                <Section title="Major" open active={filters.majors.length}>
                  <MajorPicker concepts={concepts} selected={filters.majors} onChange={(m) => setF("majors", m)} />
                  {filters.majors.length ? (
                    <LevelControl
                      legend="Priority: many degrees awarded in chosen major"
                      value={weights.majorDepth}
                      onChange={(v) => setW("majorDepth", v)}
                      hint={MAJOR_CAVEAT}
                    />
                  ) : null}
                </Section>

                <Section title="Selectivity" open active={Number(selectivity !== "balanced") + Number(filters.admitBand !== null)}>
                  <RadioSegment
                    legend="Selective colleges in top results"
                    value={selectivity}
                    layout="fill"
                    options={[
                      { id: "balanced", label: SELECTIVITY_PLAIN.balanced.label },
                      { id: "exclude_under_15", label: SELECTIVITY_PLAIN.exclude_under_15.label },
                      { id: "unconstrained", label: SELECTIVITY_PLAIN.unconstrained.label },
                    ]}
                    onChange={(m) => onUpdate({ selectivity: m })}
                    hint={SELECTIVITY_PLAIN[selectivity].hint}
                  />
                  <RadioSegment<BandChoice>
                    legend="Acceptance rate range"
                    value={customOpen ? "custom" : choice}
                    layout="fill"
                    options={[
                      ...ADMIT_BAND_PRESETS.map((p) => ({ id: p.id as BandChoice, label: p.label })),
                      { id: "custom", label: "Custom" },
                    ]}
                    onChange={(v) => {
                      if (v === "custom") {
                        setCustomOpen(true);
                        if (!admitBandInverted(custom.min, custom.max)) {
                          setF("admitBand", admitBandFromInputs(custom.min, custom.max));
                        }
                        return;
                      }
                      setCustomOpen(false);
                      setF("admitBand", ADMIT_BAND_PRESETS.find((p) => p.id === v)?.band ?? null);
                    }}
                  />
                  {customOpen ? (
                    <div className="dsc-range">
                      <label htmlFor={minId} className="dsc-sublabel">Lowest admit %</label>
                      <input
                        id={minId}
                        className="dsc-input dsc-input--num"
                        inputMode="decimal"
                        value={custom.min}
                        onChange={(e) => {
                          const next = { ...custom, min: e.target.value };
                          setCustom(next);
                          if (!admitBandInverted(next.min, next.max)) setF("admitBand", admitBandFromInputs(next.min, next.max));
                        }}
                      />
                      <label htmlFor={maxId} className="dsc-sublabel">Highest admit %</label>
                      <input
                        id={maxId}
                        className="dsc-input dsc-input--num"
                        inputMode="decimal"
                        value={custom.max}
                        onChange={(e) => {
                          const next = { ...custom, max: e.target.value };
                          setCustom(next);
                          if (!admitBandInverted(next.min, next.max)) setF("admitBand", admitBandFromInputs(next.min, next.max));
                        }}
                      />
                      {inverted ? (
                        <p className="dsc-error dsc-range__msg" role="alert">
                          Lowest admit % must be at or below highest admit %.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </Section>

                <Section title="Region, setting & size" active={filters.regions.length + filters.locales.length + filters.sizes.length + filters.controls.length}>
                  <CheckList<number> legend="Region" options={REGION_OPTIONS} selected={filters.regions} onChange={(v) => setF("regions", v)} />
                  <CheckList<LocaleBucket> legend="Setting" options={(Object.keys(LOCALE_LABEL) as LocaleBucket[]).map((id) => ({ id, label: LOCALE_LABEL[id] }))} selected={filters.locales} onChange={(v) => setF("locales", v)} />
                  <CheckList<SizeBucket> legend="Undergraduate size" options={(Object.keys(SIZE_LABEL) as SizeBucket[]).map((id) => ({ id, label: SIZE_LABEL[id] }))} selected={filters.sizes} onChange={(v) => setF("sizes", v)} />
                  <CheckList<ControlFilter> legend="Public or private" options={[{ id: "public", label: "Public" }, { id: "private", label: "Private nonprofit" }]} selected={filters.controls} onChange={(v) => setF("controls", v)} />
                </Section>

                <Section title="Campus mission" active={filters.missions.length}>
                  <CheckList legend="Institutional mission" options={MISSION_OPTIONS} selected={filters.missions} onChange={(v) => setF("missions", v)} />
                </Section>

                <Section title="Published Common Data Set aid & class sizes" active={Number(filters.requireCdsMerit) + Number(filters.requireCdsIntlAid) + Number(filters.requireSmallClasses)}>
                  <div className="dsc-checks">
                    <Toggle checked={filters.requireCdsMerit} onChange={(v) => setF("requireCdsMerit", v)}>Merit aid for students without need</Toggle>
                    <Toggle checked={filters.requireCdsIntlAid} onChange={(v) => setF("requireCdsIntlAid", v)}>Aid for international students</Toggle>
                    <Toggle checked={filters.requireSmallClasses} onChange={(v) => setF("requireSmallClasses", v)}>At least half of classes under 20 students</Toggle>
                  </div>
                  <p className="dsc-hint">Looking for named scholarship programs? <Link href="/scholarships">Browse scholarships →</Link></p>
                </Section>

                <div className="dsc-universe">
                  <Toggle checked={excludeSpecialty} onChange={onExcludeSpecialty}>
                    {"Exclude specialty, online-only & tiny (<250 undergrad) campuses"}
                  </Toggle>
                </div>
              </section>
            </div>

            <div className="dsc-pro__col">
              <section className="dsc-panel" aria-labelledby="ex-pref-drawer-h">
                <div className="dsc-panel__head">
                  <h3 id="ex-pref-drawer-h" className="dsc-panel__title" style={{ margin: 0 }}>
                    Preferences
                  </h3>
                  <span className="dsc-role-tag dsc-role-tag--priority mono">Matters most</span>
                </div>
                <p className="dsc-hint">Push colleges higher in the list without hiding any qualifying school.</p>

                <Section title="Affordability, grants & debt" open active={Number(weights.netPrice !== "off") + Number(weights.instGrant !== "off") + Number(weights.lowDebt !== "off") + Number(weights.earnings !== "off")}>
                  <RadioSegment legend="Family income for net price" value={weights.netPriceBracket} options={BRACKET_OPTIONS} layout="wrap" onChange={(v) => setW("netPriceBracket", NET_PRICE_BRACKETS.includes(v) ? v : "avg")} />
                  <LevelControl legend="Lower net price" value={weights.netPrice} onChange={(v) => setW("netPrice", v)} />
                  <LevelControl legend="Grants from the college" value={weights.instGrant} onChange={(v) => setW("instGrant", v)} />
                  <LevelControl legend="Lower graduate debt" value={weights.lowDebt} onChange={(v) => setW("lowDebt", v)} />
                  <LevelControl legend="10-year median earnings" value={weights.earnings} onChange={(v) => setW("earnings", v)} />
                </Section>

                <Section title="Graduation & campus experience" open active={Number(weights.overallGrad !== "off") + Number(weights.residential !== "off") + Number(weights.smallClasses !== "off")}>
                  <LevelControl legend="Overall 6-year graduation rate" value={weights.overallGrad} onChange={(v) => setW("overallGrad", v)} />
                  <LevelControl legend="Residential campus (housing capacity)" value={weights.residential} onChange={(v) => setW("residential", v)} />
                  <LevelControl legend="Smaller classes & faculty access" value={weights.smallClasses} onChange={(v) => setW("smallClasses", v)} />
                </Section>

                <Section title="Optional community & subgroup outcomes" open active={weights.groups.length}>
                  <OptionalCommunitySection weights={weights} onChange={(w) => onUpdate({ weights: w })} promptNote />
                </Section>
              </section>

              <AlsoAskPanel selected={checklist} onChange={onChecklist} />
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}

export function ExploreCaveats({
  filters,
  concepts,
}: {
  filters: DiscoveryFilters;
  concepts: readonly ConceptInfo[];
}) {
  const caveats = majorCaveats(filters.majors, concepts);
  if (caveats.length === 0) return null;
  return (
    <div className="dsc-caveat" role="note">
      {caveats.map((c) => (
        <p key={c.label}>
          <strong>{c.label} (degrees reported, confirm first-year entry):</strong> {c.text}
        </p>
      ))}
    </div>
  );
}

export function ExplorePrivacyFooter() {
  return (
    <p className="dsc-privacy">
      <strong>Your requirements, preferences, optional community selections, and notes stay in this browser tab.</strong>{" "}
      Your saved colleges live only in this browser so they follow you across Quadfile pages. All ordering runs in your browser over one public dataset so Quadfile never learns what criteria you picked.
    </p>
  );
}

export function buildDemoSeedState(
  search: URLSearchParams,
  universe: readonly DiscoverySchool[] | null,
): {
  preset: PresetId | null;
  settings: StudioSettings;
  savedKeys: string[];
  openPro?: boolean;
  startAtResults?: boolean;
} | null {
  const demoState = search.get("demoState");
  const demoSaved = Number(search.get("demoSaved") ?? "0");
  if (!demoState && !(demoSaved > 0)) return null;

  let settings = blankExploreSettings();
  let startAtResults = true;
  let openPro = false;

  if (demoState === "eng_geo") {
    settings.filters = { ...settings.filters, majors: ["mechanical_engineering"], regions: [1] };
    settings.weights = { ...settings.weights, overallGrad: "nice" };
  } else if (demoState === "afford_75k") {
    settings.weights = {
      ...settings.weights,
      netPriceBracket: "75_110k",
      netPrice: "high",
      instGrant: "high",
    };
  } else if (demoState === "ordered") {
    settings.filters = { ...settings.filters, majors: ["mechanical_engineering"], regions: [1] };
    settings.weights = {
      ...settings.weights,
      netPriceBracket: "75_110k",
      netPrice: "high",
      earnings: "nice",
      overallGrad: "high",
    };
  } else if (demoState === "zero") {
    settings.filters = { ...settings.filters, missions: ["hbcu"], regions: [7] };
    settings.weights = { ...settings.weights, overallGrad: "high" };
  } else if (demoState === "missing_olin") {
    settings.filters = {
      ...settings.filters,
      majors: ["mechanical_engineering"],
      regions: [1],
      sizes: ["small"],
    };
    settings.weights = {
      ...settings.weights,
      groups: ["black"],
      outcomes: "high",
      overallGrad: "nice",
    };
  } else if (demoState === "pro_open") {
    settings.filters = { ...settings.filters, majors: ["mechanical_engineering"], regions: [1] };
    settings.weights = { ...settings.weights, netPriceBracket: "75_110k", netPrice: "high" };
    openPro = true;
  } else if (!demoState && demoSaved > 0) {
    settings.weights = { ...settings.weights, overallGrad: "nice" };
  }

  const savedKeys: string[] = [];
  if (demoSaved > 0 && universe && universe.length > 0) {
    const slugSchools = universe.filter((s) => Boolean(s.slug));
    for (const s of slugSchools.slice(0, demoSaved)) {
      savedKeys.push(shortlistKey(s));
    }
  }

  return { preset: null, settings, savedKeys, openPro, startAtResults };
}
