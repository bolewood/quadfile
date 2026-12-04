"use client";

import type { BrowserRow } from "@/lib/browser-search";
import {
  buildMetricComparisons,
  buildSatComparison,
  formatComparisonTitle,
  shortComparisonName,
} from "@/lib/comparison-insights";
import { deriveInks } from "@/lib/derive-inks";
import { externalLinkRel } from "@/lib/client-info";
import { formatBadgeLabel, isCanonicalCdsYear } from "@/lib/format";
import { ListLink } from "./ListLink";
import { SchoolGlyph } from "./SchoolGlyph";

function barFillForSchool(
  schoolId: string,
  isHero: boolean,
  brandColors?: Record<string, string[]>,
): string {
  const inks = deriveInks(brandColors?.[schoolId]);
  if (isHero) return inks.a;
  return inks.house ? "var(--ink-2)" : inks.a;
}

export function ComparisonDossier({
  selectedSchools,
  rows,
  missingSchools,
  loading,
  brandColors,
  copiedLink,
  exporting,
  onCopyLink,
  onExport,
  onRemoveSchool,
  onClearSelection,
}: {
  selectedSchools: string[];
  rows: BrowserRow[];
  missingSchools: string[];
  loading: boolean;
  brandColors?: Record<string, string[]>;
  copiedLink: boolean;
  exporting: boolean;
  onCopyLink: () => void;
  onExport: () => void;
  onRemoveSchool: (slug: string) => void;
  onClearSelection: () => void;
}) {
  const hero = rows[0] ?? null;
  const heroInks = hero ? deriveInks(brandColors?.[hero.school_id]) : null;
  const headline = formatComparisonTitle(rows);
  const metricCards = buildMetricComparisons(rows);
  const satCard = buildSatComparison(rows);
  const hasIpedsFallback = rows.some(
    (r) => r.federal_source_mode === "ipeds_baseline_only",
  );

  return (
    <div data-testid="comparison-dossier">
      {/* Editorial Dossier Header — replaces generic 956-school hero */}
      <section
        className="comparison-hero"
        style={{
          display: "grid",
          gridTemplateColumns: "160px 1fr",
          gap: 34,
          alignItems: "start",
          marginBottom: 28,
        }}
      >
        <div className="meta" style={{ paddingTop: 10, lineHeight: 1.8 }}>
          <div>§ Side by side</div>
          <div>
            {`${selectedSchools.length} ${selectedSchools.length === 1 ? "institution" : "institutions"}`}
          </div>
        </div>
        <div>
          <h1
            style={{
              margin: 0,
              fontFamily: "var(--serif)",
              fontWeight: 400,
              fontSize: "clamp(34px, 5vw, 56px)",
              lineHeight: 1.04,
              letterSpacing: "-0.02em",
            }}
          >
            {loading && rows.length === 0 ? (
              "Loading comparison…"
            ) : (
              <>
                {headline.lead}{" "}
                <em style={{ fontStyle: "italic" }}>{headline.emphasis}</em>
              </>
            )}
          </h1>

          {/* School strip with verified brand-color glyphs and remove controls */}
          <div
            data-testid="browser-selected-schools-bar"
            style={{
              marginTop: 18,
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              alignItems: "center",
            }}
          >
            {selectedSchools.map((slug, idx) => {
              const matched = rows.find((r) => r.school_id === slug);
              const label = matched
                ? shortComparisonName(matched.school_name)
                : slug;
              const isHeroChip = idx === 0;
              return (
                <span
                  key={slug}
                  className={isHeroChip ? "cd-chip cd-chip--solid" : "cd-chip"}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 9px",
                  }}
                >
                  <SchoolGlyph
                    size="sm"
                    brandColors={brandColors?.[slug]}
                  />
                  <span>{label}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${label} from comparison`}
                    onClick={() => onRemoveSchool(slug)}
                    style={{
                      background: "none",
                      border: 0,
                      padding: 0,
                      cursor: "pointer",
                      color: isHeroChip ? "var(--paper)" : "var(--ink-3)",
                      font: "inherit",
                      lineHeight: 1,
                    }}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>

          {missingSchools.length > 0 && (
            <p className="meta" style={{ margin: "10px 0 0", color: "var(--ink-3)" }}>
              {`Not found in catalog: ${missingSchools.join(", ")}`}
            </p>
          )}

          <div
            style={{
              marginTop: 18,
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              alignItems: "center",
            }}
          >
            <button
              type="button"
              className="cd-btn cd-btn--ghost"
              onClick={onCopyLink}
            >
              {copiedLink ? "Link copied" : "Copy link"}
            </button>
            <button
              type="button"
              className="cd-btn cd-btn--ghost"
              onClick={onExport}
              disabled={exporting || loading || rows.length === 0}
            >
              {exporting ? "Preparing CSV" : "Export CSV"}
            </button>
            <button
              type="button"
              className="cd-btn cd-btn--ghost"
              onClick={onClearSelection}
            >
              Browse all schools
            </button>
          </div>
        </div>
      </section>

      {/* Hero Spotlight Card for the primary (first) school */}
      {hero && heroInks && (
        <section
          className="cd-card"
          data-testid="comparison-hero-spotlight"
          style={{
            padding: "16px 20px",
            marginBottom: 24,
            borderLeft: `4px solid ${heroInks.a}`,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
              flexWrap: "wrap",
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div className="meta" style={{ marginBottom: 4 }}>
                {isCanonicalCdsYear(hero.canonical_year)
                  ? `§ Featured school · ${hero.canonical_year} Common Data Set`
                  : `§ Featured school · ${hero.canonical_year}`}
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <SchoolGlyph size="md" brandColors={brandColors?.[hero.school_id]} />
                <span
                  className="serif"
                  style={{ fontSize: 22, lineHeight: 1.15, color: "var(--ink)" }}
                >
                  {hero.school_name}
                </span>
              </div>
              <p
                style={{
                  margin: "6px 0 0",
                  fontSize: 14,
                  color: "var(--ink-2)",
                  lineHeight: 1.5,
                }}
              >
                {hero.federal_source_mode === "ipeds_baseline_only"
                  ? "Built from federal IPEDS and College Scorecard records alongside the school's archived Common Data Set."
                  : `Built from the ${hero.canonical_year} Common Data Set published by ${hero.school_name}, with the archived file one click away.`}
              </p>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
              <ListLink href={`/schools/${hero.school_id}`} className="cd-btn">
                School page →
              </ListLink>
              <a
                href={hero.archive_url}
                target="_blank"
                rel={externalLinkRel(hero.archive_url)}
                className="cd-btn cd-btn--ghost"
              >
                {`${formatBadgeLabel(hero.source_format)} source ↗`}
              </a>
            </div>
          </div>
        </section>
      )}

      {/* Visual Metric Comparison Grid (2x2 horizontal bar cards) */}
      {rows.length > 0 && (
        <section
          aria-label="Visual metric comparisons"
          data-testid="comparison-charts-grid"
          style={{ marginBottom: 24, opacity: loading ? 0.62 : 1 }}
        >
          <div
            className="comparison-charts-grid"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: 16,
            }}
          >
            {metricCards.map((card) => (
              <article
                key={card.id}
                className="cd-card"
                style={{ padding: "18px 20px" }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    justifyContent: "space-between",
                    gap: 8,
                    marginBottom: 4,
                  }}
                >
                  <span className="meta">{card.sectionCode}</span>
                  <span className="meta" style={{ fontSize: 10 }}>
                    {card.subtitle}
                  </span>
                </div>
                <h2
                  className="serif"
                  style={{
                    margin: "0 0 6px",
                    fontSize: 22,
                    lineHeight: 1.15,
                    color: "var(--ink)",
                  }}
                >
                  {card.title}
                </h2>
                {card.takeaway && (
                  <p
                    style={{
                      margin: "0 0 14px",
                      fontSize: 13.5,
                      color: "var(--ink-2)",
                      lineHeight: 1.45,
                    }}
                  >
                    {card.takeaway}
                  </p>
                )}

                <div
                  className="rule"
                  style={{
                    paddingTop: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  {card.items.map((item) => {
                    const fill = barFillForSchool(
                      item.schoolId,
                      item.isHero,
                      brandColors,
                    );
                    return (
                      <div
                        key={item.schoolId}
                        style={{
                          padding: item.isHero ? "6px 8px" : "2px 8px",
                          margin: "0 -8px",
                          background: item.isHero
                            ? "rgba(63, 91, 58, 0.06)"
                            : "transparent",
                          borderLeft: item.isHero
                            ? `2px solid ${fill}`
                            : "2px solid transparent",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "baseline",
                            justifyContent: "space-between",
                            gap: 10,
                            marginBottom: 5,
                          }}
                        >
                          <div
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                              minWidth: 0,
                            }}
                          >
                            <SchoolGlyph
                              size="sm"
                              brandColors={brandColors?.[item.schoolId]}
                            />
                            <ListLink
                              href={`/schools/${item.schoolId}`}
                              style={{
                                fontFamily: "var(--serif)",
                                fontSize: item.isHero ? 15.5 : 14.5,
                                fontWeight: item.isHero ? 600 : 400,
                                textDecoration: "none",
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {item.shortName}
                            </ListLink>
                            <span
                              className="mono"
                              style={{ fontSize: 10, color: "var(--ink-3)", flexShrink: 0 }}
                            >
                              {item.canonicalYear}
                            </span>
                          </div>
                          <span
                            className="nums mono"
                            style={{
                              fontSize: 13,
                              fontWeight: item.isHero ? 600 : 400,
                              color: item.value == null ? "var(--ink-3)" : "var(--ink)",
                              flexShrink: 0,
                            }}
                          >
                            {item.formattedValue}
                          </span>
                        </div>
                        <div
                          aria-hidden="true"
                          style={{
                            height: item.isHero ? 9 : 7,
                            width: "100%",
                            background: "var(--paper-2)",
                            borderRadius: 1,
                            overflow: "hidden",
                          }}
                        >
                          {item.value != null ? (
                            <div
                              style={{
                                height: "100%",
                                width: `${item.barPercent}%`,
                                background: fill,
                                opacity: item.isHero ? 1 : 0.78,
                                borderRadius: 1,
                              }}
                            />
                          ) : (
                            <div
                              style={{
                                height: "100%",
                                width: "100%",
                                borderBottom: "1px dashed var(--rule-strong)",
                              }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </article>
            ))}
          </div>

          {/* Optional full-width SAT 25th–75th range strip */}
          {satCard && (
            <article
              className="cd-card"
              style={{ padding: "18px 20px", marginTop: 16 }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  justifyContent: "space-between",
                  gap: 8,
                  marginBottom: 4,
                  flexWrap: "wrap",
                }}
              >
                <span className="meta">§C9 · Enrolled middle-50% SAT band (800–1600 scale)</span>
                <span className="meta" style={{ fontSize: 10 }}>
                  25th–75th percentile · share submitting noted
                </span>
              </div>
              {satCard.takeaway && (
                <p
                  style={{
                    margin: "4px 0 14px",
                    fontSize: 13.5,
                    color: "var(--ink-2)",
                    lineHeight: 1.45,
                  }}
                >
                  {satCard.takeaway}
                </p>
              )}
              <div
                className="rule"
                style={{
                  paddingTop: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                {satCard.items.map((item) => {
                  const fill = barFillForSchool(
                    item.schoolId,
                    item.isHero,
                    brandColors,
                  );
                  const lowSubmit =
                    item.submitRate != null && item.submitRate < 0.35;
                  return (
                    <div
                      key={item.schoolId}
                      className="sat-band-row"
                      style={{
                        display: "grid",
                        gridTemplateColumns: "minmax(140px, 210px) 1fr 140px",
                        gap: 14,
                        alignItems: "center",
                        padding: item.isHero ? "5px 8px" : "2px 8px",
                        margin: "0 -8px",
                        background: item.isHero
                          ? "rgba(63, 91, 58, 0.06)"
                          : "transparent",
                        borderLeft: item.isHero
                          ? `2px solid ${fill}`
                          : "2px solid transparent",
                      }}
                    >
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          minWidth: 0,
                        }}
                      >
                        <SchoolGlyph
                          size="sm"
                          brandColors={brandColors?.[item.schoolId]}
                        />
                        <span
                          className="serif"
                          style={{
                            fontSize: item.isHero ? 15 : 14,
                            fontWeight: item.isHero ? 600 : 400,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {item.shortName}
                        </span>
                      </div>

                      <div
                        aria-hidden="true"
                        style={{
                          position: "relative",
                          height: 14,
                          background: "var(--paper-2)",
                          borderRadius: 1,
                        }}
                      >
                        {item.p25 != null && item.p75 != null && (
                          <>
                            <div
                              style={{
                                position: "absolute",
                                top: 3,
                                bottom: 3,
                                left: `${item.leftPercent}%`,
                                width: `${item.widthPercent}%`,
                                background: fill,
                                opacity: item.isHero ? 1 : 0.78,
                                borderRadius: 1,
                              }}
                            />
                            {item.medianPercent != null && (
                              <div
                                style={{
                                  position: "absolute",
                                  top: 1,
                                  bottom: 1,
                                  left: `${item.medianPercent}%`,
                                  width: 2,
                                  background: "var(--paper)",
                                }}
                              />
                            )}
                          </>
                        )}
                      </div>

                      <div
                        className="nums mono"
                        style={{
                          textAlign: "right",
                          fontSize: 12.5,
                          color: item.p25 == null ? "var(--ink-3)" : "var(--ink)",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.p25 != null && item.p75 != null ? (
                          <>
                            <span>{`${Math.round(item.p25)}–${Math.round(item.p75)}`}</span>
                            {item.submitRate != null && (
                              <span
                                style={{
                                  marginLeft: 6,
                                  fontSize: 10,
                                  color: lowSubmit
                                    ? "var(--ochre-ink)"
                                    : "var(--ink-3)",
                                }}
                              >
                                {`${Math.round(item.submitRate * 100)}% sub`}
                              </span>
                            )}
                          </>
                        ) : (
                          "Not reported"
                        )}
                      </div>
                    </div>
                  );
                })}
                <div
                  className="mono"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(140px, 210px) 1fr 140px",
                    gap: 14,
                    fontSize: 10,
                    color: "var(--ink-3)",
                    marginTop: 2,
                  }}
                >
                  <span />
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>800</span>
                    <span>1000</span>
                    <span>1200</span>
                    <span>1400</span>
                    <span>1600</span>
                  </div>
                  <span />
                </div>
              </div>
            </article>
          )}

          {hasIpedsFallback && (
            <p className="meta" style={{ marginTop: 12, lineHeight: 1.55 }}>
              Schools without a 2024-25+ structured Common Data Set show federal IPEDS and College Scorecard baseline figures alongside their archived file.
            </p>
          )}
        </section>
      )}

      <style>{`
        @media (max-width: 820px) {
          .comparison-hero {
            grid-template-columns: 1fr !important;
            gap: 12px !important;
          }
          .comparison-charts-grid {
            grid-template-columns: 1fr !important;
          }
          .sat-band-row {
            grid-template-columns: 1fr !important;
            gap: 6px !important;
          }
        }
      `}</style>
    </div>
  );
}
