"use client";

import Link from "next/link";
import { NetPriceDetails } from "@/components/NetPriceDetails";
import { netPriceControlFromIpeds } from "@/lib/net-price-copy";
import { cardSummary } from "@/lib/discovery-ranker";
import {
  BADGE_LABEL,
  cardBadges,
  cdsStamps,
  drawerContent,
  evidenceRoleTag,
  sourceLabel,
  twoOrMoreNote,
  whySurfaced,
} from "@/lib/discovery-ui";
import type { ConceptInfo, DiscoveryFilters, DiscoveryWeights, RankedSchool } from "@/lib/discovery-types";

// One Discovery result. Shows a position, never a score: the only numbers
// behind the order are the per-priority percentiles in the drawer.
export function ResultCard({
  ranked,
  weights,
  filters,
  concepts,
  ordered,
  referenceCount,
  pinned,
  pinDisabled,
  invite = false,
  onTogglePin,
  onOpenSchool,
}: {
  /** The first card while the shortlist is empty: its button gets a quiet emphasis. */
  invite?: boolean;
  ranked: RankedSchool;
  weights: DiscoveryWeights;
  filters: DiscoveryFilters;
  concepts: readonly ConceptInfo[];
  /** False when no priority is on and the list is A–Z. */
  ordered: boolean;
  referenceCount: number;
  pinned: boolean;
  pinDisabled: boolean;
  onTogglePin: () => void;
  onOpenSchool: () => void;
}) {
  const card = cardSummary(ranked);
  const s = ranked.school;
  const reasons = whySurfaced(s, weights, filters, concepts);
  const stamps = cdsStamps(s);
  const drawer = drawerContent(ranked, concepts, filters.majors);
  const headingId = `dsc-card-${card.unitid}`;
  const badges = cardBadges(card.badges, filters.missions);
  // Associated directly with the last racial demographic row so it never attaches
  // to an unrelated major or cost metric (e.g., Olin suppressed-data cases).
  const groupsShown = weights.groups.length > 0 && (weights.outcomes !== "off" || weights.community !== "off");
  const multiracial = groupsShown ? twoOrMoreNote(s, weights.groups) : null;
  const raceKeys = new Set([
    "outcome_black",
    "outcome_hispanic",
    "outcome_asian",
    "community_black",
    "community_hispanic",
    "community_asian",
  ]);
  let lastRaceIdx = -1;
  if (multiracial) {
    for (let i = reasons.length - 1; i >= 0; i--) {
      if (raceKeys.has(reasons[i].key)) {
        lastRaceIdx = i;
        break;
      }
    }
  }

  return (
    <article className={`dsc-card cd-card${ordered ? "" : " dsc-card--plain"}`} data-unitid={s.unitid} aria-labelledby={headingId}>
      <div className="dsc-card__top">
        <div className="dsc-card__rank nums">
          <span className="sr-only">Number </span>
          {card.rank}
        </div>
        <div className="dsc-card__id">
          <h3 id={headingId} className="dsc-card__name">
            {card.slug ? (
              <Link href={`/schools/${card.slug}`} onClick={onOpenSchool}>
                {card.name}
              </Link>
            ) : (
              card.name
            )}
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
            className={`dsc-pin dsc-pin--card${invite ? " dsc-pin--invite" : ""}`}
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
        <p className="dsc-card__missing" role="note">
          <strong>Missing or suppressed data for some of what you prioritized</strong> — shown below colleges with complete records for your choices.
        </p>
      ) : null}

      {ordered && reasons.length ? (
        <div className="dsc-why">
          <div className="dsc-why__head">
            <h4 className="meta">How it fits your search</h4>
          </div>
          <dl className="dsc-why__list">
            {reasons.map((r, idx) => {
              const role = evidenceRoleTag(r.key, weights);
              return (
                <div key={r.key} className="dsc-why__row">
                  <dt>
                    <span className={`dsc-role-pill dsc-role-pill--${role.kind}`}>{role.text}</span>{" "}
                    {r.key.startsWith("net_price_") ? (
                      <NetPriceDetails control={netPriceControlFromIpeds(s.control)}>
                        {r.label}
                      </NetPriceDetails>
                    ) : (
                      r.label
                    )}
                  </dt>
                  <dd>
                    <span className="nums">{r.value}</span>{" "}
                    {r.notes.map((n) => (
                      <span key={n} className="dsc-why__note">
                        {n}
                      </span>
                    ))}
                    {multiracial && idx === lastRaceIdx ? (
                      <span className="dsc-why__note dsc-why__note--demo">{multiracial}</span>
                    ) : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      ) : null}

      {stamps.length ? (
        <ul className="dsc-stamps" aria-label="From the school's Common Data Set">
          {stamps.map((st) => (
            <li key={st.key} className="dsc-stamp">
              {st.text}
            </li>
          ))}
        </ul>
      ) : null}

      {/* In A–Z order there is nothing to explain, so no empty disclosure on every card. */}
      {ordered ? (
      <details className="dsc-drawer">
        <summary>How this result is ordered</summary>
        <div className="dsc-drawer__body">
          {drawer.rows.length ? (
            <table className="dsc-drawer__table">
              <caption className="sr-only">Where {card.name} sits on each priority, among {referenceCount.toLocaleString("en-US")} four-year colleges</caption>
              <thead>
                <tr>
                  <th scope="col">Priority</th>
                  <th scope="col">Weight</th>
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
          ) : (
            <p className="dsc-hint">No priorities are on, so matching colleges are in A–Z order.</p>
          )}
          <p className="dsc-drawer__line">
            Overall 6-year graduation rate: <span className="nums">{drawer.overallGrad}</span>
          </p>
          {drawer.facultyShare.length ? (
            <div className="dsc-drawer__faculty">
              <span className="meta">Full-time faculty (context only, not used to order)</span>
              <ul>
                {drawer.facultyShare.map((f) => (
                  <li key={f.label}>
                    {f.label}: <span className="nums">{f.value}</span>
                  </li>
                ))}
                {drawer.medical ? <li>{drawer.medical}</li> : null}
              </ul>
            </div>
          ) : null}
          <p className="dsc-hint">
            Percentiles compare this school with {referenceCount.toLocaleString("en-US")} traditional four-year colleges on federal data only. <Link href="/methodology/discovery">How this works</Link>
          </p>
        </div>
      </details>
      ) : null}
    </article>
  );
}
