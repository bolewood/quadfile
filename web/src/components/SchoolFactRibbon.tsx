import { netPriceShort } from "@/lib/net-price-copy";
import { pickTestRange } from "@/lib/metric-band";
import { schoolControl } from "@/lib/metric-band";
import Link from "next/link";
import type { ReactNode } from "react";
import type { FieldValue, ScorecardSummary, SchoolFactUnifiedRow } from "@/lib/types";
import { c1HeadlineTotals, type C1HeadlineTotals } from "@/lib/c1-headline-totals";
import {
  acceptanceRateOf,
  usableFacts,
  type SchoolYearFacts,
} from "@/lib/school-summary";
import { shownC1Totals, shownRetentionRate } from "@/lib/reconstructed-tables";
import type { Withheld } from "@/lib/source-check-cells";
import { formatSubmitShare, readSubmitPercent } from "@/lib/submit-share";
import type { SchoolAcademicProfile } from "@/lib/positioning";
import { formatCurrency } from "@/lib/format";
import { Sparkline } from "./Sparkline";

export type FactRibbonRangeBar = {
  low: number;
  high: number;
  min: number;
  max: number;
  median?: number | null;
};

export type FactRibbonCell = {
  key: string;
  label: string;
  value: string;
  sourceLabel: string;
  sourceHref?: string | null;
  subCaption?: string | null;
  deltaText?: string | null;
  rangeBar?: FactRibbonRangeBar | null;
  sparkline?: {
    data: number[];
    yearSpan?: string | null;
  } | null;
};

export type FactRibbonBand = {
  key: string;
  heading: string;
  sectionCode: string;
  sectionHref?: string | null;
  cells: FactRibbonCell[];
};

function getRawNum(values: Record<string, FieldValue>, id: string): number | null {
  const field = values[id];
  if (!field) return null;
  const v = field.value_decoded ?? field.value;
  if (!v) return null;
  const cleaned = v.replace(/[,%$]/g, "").trim();
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalizes a percentage field that might be stored as 0.72 (fraction) or 72 (percent).
 * Returns a percentage on [0, 100], or null if invalid.
 */
export function parsePercentField(
  values: Record<string, FieldValue>,
  id: string,
): number | null {
  const field = values[id];
  if (!field) return null;
  const rawStr = (field.value_decoded ?? field.value ?? "").trim();
  if (!rawStr) return null;
  const hadPercentSign = rawStr.includes("%");
  const n = getRawNum(values, id);
  if (n == null || n < 0) return null;
  if (hadPercentSign) {
    return n <= 100 ? n : null;
  }
  if (n > 0 && n <= 1) {
    return n * 100;
  }
  return n <= 100 ? n : null;
}

function formatPct100(pct: number, decimals = 1): string {
  const rounded = Number(pct.toFixed(decimals));
  return `${rounded % 1 === 0 && decimals === 0 ? Math.round(pct) : pct.toFixed(decimals)}%`;
}

function validScore(n: number | null, min: number, max: number): number | null {
  if (n == null || !Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return Math.round(n);
}

function formatSubmitSubCaption(
  submitPct: number | null,
  median: number | null,
): string {
  const subPart =
    submitPct != null ? `${formatSubmitShare(submitPct / 100).toUpperCase()} SUB` : "SUB % N/A";
  const medPart = median != null ? `MED ${Math.round(median)}` : null;
  return [subPart, medPart].filter(Boolean).join(" · ");
}

function formatPointDelta(currentRate01: number, priorRate01: number): string | null {
  const diffPts = (currentRate01 - priorRate01) * 100;
  if (Math.abs(diffPts) < 0.05) return "0.0 pts YoY";
  const sign = diffPts > 0 ? "+" : "−";
  return `${sign}${Math.abs(diffPts).toFixed(1)} pts YoY`;
}

export function buildYearPageRibbonBands({
  values,
  schemaVersion,
  c1,
  priorFacts,
  currentYearStart,
  producer,
  withheld,
  anchorScope = "",
}: {
  /** What read `values`: it decides a bare "1" submit share (#736). */
  producer: string | null;
  values: Record<string, FieldValue>;
  schemaVersion?: string;
  c1?: C1HeadlineTotals;
  priorFacts?: SchoolYearFacts | null;
  currentYearStart?: number | null;
  withheld?: Withheld;
  /** Prefix of this report's anchors when the page has several reports. */
  anchorScope?: string;
}): FactRibbonBand[] {
  const bands: FactRibbonBand[] = [];
  const { applied, admitted, enrolled } =
    c1 ?? c1HeadlineTotals(values, schemaVersion);

  // The headline counts can come from the projection. Link a cell only when this
  // report's C1 table shows the same total for every count behind it.
  const shown = shownC1Totals(values, schemaVersion, withheld);
  const counts = { applicants: applied, admitted, enrolled };
  const c1Href = (...stages: (keyof typeof counts)[]) =>
    stages.every((stage) => counts[stage] != null && shown.get(stage) === counts[stage])
      ? `#${anchorScope}sec-c1`
      : null;
  const testingHref = `#${anchorScope}testing`;

  const isConsecutivePrior =
    usableFacts(priorFacts) &&
    currentYearStart != null &&
    priorFacts.yearStart === currentYearStart - 1;

  const admissionsCells: FactRibbonCell[] = [];

  if (
    applied &&
    admitted != null &&
    applied > 0 &&
    admitted > 0 &&
    admitted <= applied &&
    (enrolled == null || enrolled <= admitted)
  ) {
    const rate01 = admitted / applied;
    const priorRate01 = isConsecutivePrior ? acceptanceRateOf(priorFacts!) : null;
    admissionsCells.push({
      key: "acceptance-rate",
      label: "Accept rate",
      value: `${(rate01 * 100).toFixed(1)}%`,
      sourceLabel: "§C1",
      sourceHref: c1Href("applicants", "admitted"),
      deltaText:
        priorRate01 != null ? formatPointDelta(rate01, priorRate01) : null,
      subCaption: `${admitted.toLocaleString("en-US")} of ${applied.toLocaleString("en-US")}`,
    });
  }

  if (
    admitted &&
    enrolled != null &&
    admitted > 0 &&
    enrolled > 0 &&
    enrolled <= admitted
  ) {
    const yield01 = enrolled / admitted;
    const priorYield01 =
      isConsecutivePrior &&
      priorFacts!.admitted &&
      priorFacts!.enrolledFirstYear != null &&
      priorFacts!.admitted > 0 &&
      priorFacts!.enrolledFirstYear <= priorFacts!.admitted
        ? priorFacts!.enrolledFirstYear / priorFacts!.admitted
        : null;
    admissionsCells.push({
      key: "yield-rate",
      label: "Yield",
      value: `${(yield01 * 100).toFixed(1)}%`,
      sourceLabel: "§C1",
      sourceHref: c1Href("admitted", "enrolled"),
      deltaText:
        priorYield01 != null ? formatPointDelta(yield01, priorYield01) : null,
      subCaption: `${enrolled.toLocaleString("en-US")} enrolled`,
    });
  }

  if (applied && applied > 0) {
    admissionsCells.push({
      key: "applications",
      label: "Applications",
      value: applied.toLocaleString("en-US"),
      sourceLabel: "§C1",
      sourceHref: c1Href("applicants"),
    });
  }

  if (admitted != null && admitted > 0) {
    admissionsCells.push({
      key: "admitted",
      label: "Admitted",
      value: admitted.toLocaleString("en-US"),
      sourceLabel: "§C1",
      sourceHref: c1Href("admitted"),
    });
  }

  if (enrolled != null && enrolled > 0) {
    admissionsCells.push({
      key: "enrolled",
      label: "Enrolled",
      value: enrolled.toLocaleString("en-US"),
      sourceLabel: "§C1",
      sourceHref: c1Href("enrolled"),
    });
  }

  // First-year retention (B.2203 rate or B.2202 / B.2201)
  const b22RatePct = parsePercentField(values, "B.2203");
  const b22Cohort = getRawNum(values, "B.2201");
  const b22Retained = getRawNum(values, "B.2202");
  const computedB22Pct =
    b22RatePct ??
    (b22Cohort && b22Retained != null && b22Cohort > 0 && b22Retained <= b22Cohort
      ? (b22Retained / b22Cohort) * 100
      : null);
  if (computedB22Pct != null && computedB22Pct > 0 && computedB22Pct <= 100) {
    const value = formatPct100(computedB22Pct, computedB22Pct % 1 === 0 ? 0 : 1);
    // The table formats B.2203 its own way: 0.945 prints as 0.9%, 90.35 as 90.4%.
    // Don't link to a rate that reads differently from this one.
    const printed = shownRetentionRate(values);
    const matches = printed == null || parseFloat(formatPct100(printed)) === parseFloat(value);
    admissionsCells.push({
      key: "retention-rate",
      label: "Retention",
      value,
      sourceLabel: "§B22",
      sourceHref: matches ? `#${anchorScope}sec-b22` : null,
      subCaption: "Full-time 1st-yr",
    });
  }

  if (admissionsCells.length > 0) {
    const codes = new Set(admissionsCells.map((cell) => cell.sourceLabel));
    bands.push({
      key: "c1-admissions",
      heading:
        codes.size > 1
          ? "First-year admissions & retention"
          : codes.has("§B22")
            ? "First-year retention"
            : "First-year admissions",
      sectionCode: [...codes].join(" · "),
      // One link can't reach both sections, so a mixed band leaves it to its cells.
      sectionHref: codes.size > 1 ? null : admissionsCells.find((cell) => cell.sourceHref)?.sourceHref,
      cells: admissionsCells,
    });
  }

  // Band 2: C9 Testing
  const testingCells: FactRibbonCell[] = [];
  const submitPct = (shareId: string, countId: string) => {
    const raw = (id: string) => values[id]?.value_decoded ?? values[id]?.value;
    const pct = readSubmitPercent(raw(shareId), raw(countId), enrolled, producer);
    return pct != null && pct <= 100 ? pct : null;
  };
  const satSubPct = submitPct("C.901", "C.903");
  const actSubPct = submitPct("C.902", "C.904");

  // A share of 0 means no range for that test, section scores included.
  const satScore = (id: string, min: number, max: number) =>
    satSubPct === 0 ? null : validScore(getRawNum(values, id), min, max);
  const actScore = (id: string) => (actSubPct === 0 ? null : validScore(getRawNum(values, id), 1, 36));
  const sat25 = satScore("C.905", 400, 1600);
  const sat50 = satScore("C.906", 400, 1600);
  const sat75 = satScore("C.907", 400, 1600);
  if (sat25 != null && sat75 != null && sat25 <= sat75) {
    testingCells.push({
      key: "sat-composite",
      label: "SAT 25–75",
      value: `${sat25}–${sat75}`,
      sourceLabel: "§C9",
      sourceHref: testingHref,
      subCaption: formatSubmitSubCaption(satSubPct, sat50),
      rangeBar: {
        low: sat25,
        high: sat75,
        min: 400,
        max: 1600,
        median: sat50 && sat50 >= sat25 && sat50 <= sat75 ? sat50 : null,
      },
    });
  } else if (sat25 != null) {
    testingCells.push({
      key: "sat-composite-25",
      label: "SAT 25th",
      value: sat25.toLocaleString("en-US"),
      sourceLabel: "§C9",
      sourceHref: testingHref,
      subCaption: formatSubmitSubCaption(satSubPct, null),
    });
  }

  const satRead25 = satScore("C.908", 200, 800);
  const satRead50 = satScore("C.909", 200, 800);
  const satRead75 = satScore("C.910", 200, 800);
  if (satRead25 != null && satRead75 != null && satRead25 <= satRead75) {
    testingCells.push({
      key: "sat-ebrw",
      label: "SAT EBRW",
      value: `${satRead25}–${satRead75}`,
      sourceLabel: "§C9",
      sourceHref: testingHref,
      subCaption: satRead50 != null ? `25TH–75TH · MED ${satRead50}` : "25TH–75TH",
      rangeBar: {
        low: satRead25,
        high: satRead75,
        min: 200,
        max: 800,
        median:
          satRead50 && satRead50 >= satRead25 && satRead50 <= satRead75
            ? satRead50
            : null,
      },
    });
  }

  const satMath25 = satScore("C.911", 200, 800);
  const satMath50 = satScore("C.912", 200, 800);
  const satMath75 = satScore("C.913", 200, 800);
  if (satMath25 != null && satMath75 != null && satMath25 <= satMath75) {
    testingCells.push({
      key: "sat-math",
      label: "SAT Math",
      value: `${satMath25}–${satMath75}`,
      sourceLabel: "§C9",
      sourceHref: testingHref,
      subCaption: satMath50 != null ? `25TH–75TH · MED ${satMath50}` : "25TH–75TH",
      rangeBar: {
        low: satMath25,
        high: satMath75,
        min: 200,
        max: 800,
        median:
          satMath50 && satMath50 >= satMath25 && satMath50 <= satMath75
            ? satMath50
            : null,
      },
    });
  }

  const act25 = actScore("C.914");
  const act50 = actScore("C.915");
  const act75 = actScore("C.916");
  if (act25 != null && act75 != null && act25 <= act75) {
    testingCells.push({
      key: "act-composite",
      label: "ACT 25–75",
      value: `${act25}–${act75}`,
      sourceLabel: "§C9",
      sourceHref: testingHref,
      subCaption: formatSubmitSubCaption(actSubPct, act50),
      rangeBar: {
        low: act25,
        high: act75,
        min: 1,
        max: 36,
        median: act50 && act50 >= act25 && act50 <= act75 ? act50 : null,
      },
    });
  }

  if (testingCells.length > 0) {
    bands.push({
      key: "c9-testing",
      heading: "Enrolled score bands (25th–75th percentile)",
      sectionCode: "§C9",
      sectionHref: testingHref,
      cells: testingCells,
    });
  }

  return bands;
}

export function buildHubRibbonCells({
  schoolId,
  latestFacts,
  shownFacts,
  positioningSchool,
  scorecard,
  federalFacts,
}: {
  schoolId: string;
  latestFacts: SchoolYearFacts | null;
  shownFacts: SchoolYearFacts[];
  positioningSchool?: SchoolAcademicProfile | null;
  scorecard?: ScorecardSummary | null;
  federalFacts?: SchoolFactUnifiedRow[];
}): FactRibbonCell[] {
  const cells: FactRibbonCell[] = [];
  const chronological = [...shownFacts]
    .filter(usableFacts)
    .sort((a, b) => (a.yearStart ?? 0) - (b.yearStart ?? 0));

  const latestYear = latestFacts?.canonical_year ?? positioningSchool?.cdsYear ?? null;
  const yearBaseHref = latestYear ? `/schools/${schoolId}/${latestYear}` : null;

  const priorFacts =
    latestFacts && latestFacts.yearStart != null
      ? shownFacts.find(
          (row) =>
            usableFacts(row) && row.yearStart === latestFacts.yearStart! - 1,
        ) ?? null
      : null;

  // 1. Acceptance Rate
  const acceptRate = latestFacts
    ? acceptanceRateOf(latestFacts)
    : positioningSchool?.acceptanceRate ?? null;
  if (acceptRate != null && acceptRate > 0 && acceptRate <= 1) {
    const acceptSeries = chronological
      .map((r) => ({ year: r.canonical_year, val: acceptanceRateOf(r) }))
      .filter((item): item is { year: string; val: number } => item.val != null);
    const priorAccept = priorFacts ? acceptanceRateOf(priorFacts) : null;
    cells.push({
      key: "hub-acceptance",
      label: "Accept rate",
      value: `${(acceptRate * 100).toFixed(1)}%`,
      sourceLabel: "§C1",
      sourceHref: yearBaseHref ? `${yearBaseHref}#sec-c1` : null,
      deltaText:
        priorAccept != null ? formatPointDelta(acceptRate, priorAccept) : null,
      subCaption:
        latestFacts?.applied && latestFacts?.admitted != null
          ? `${latestFacts.admitted.toLocaleString("en-US")} of ${latestFacts.applied.toLocaleString("en-US")}`
          : null,
      sparkline:
        acceptSeries.length >= 3
          ? {
              data: acceptSeries.map((s) => Number((s.val * 100).toFixed(2))),
              yearSpan: `${acceptSeries[0].year.split("-")[0]}–${acceptSeries[acceptSeries.length - 1].year.split("-")[0]}`,
            }
          : null,
    });
  }

  // 2. Yield Rate
  if (
    latestFacts?.admitted &&
    latestFacts?.enrolledFirstYear != null &&
    latestFacts.admitted > 0 &&
    latestFacts.enrolledFirstYear > 0 &&
    latestFacts.enrolledFirstYear <= latestFacts.admitted
  ) {
    const yieldRate = latestFacts.enrolledFirstYear / latestFacts.admitted;
    const yieldSeries = chronological
      .map((r) => {
        if (
          r.admitted &&
          r.enrolledFirstYear != null &&
          r.admitted > 0 &&
          r.enrolledFirstYear > 0 &&
          r.enrolledFirstYear <= r.admitted
        ) {
          return {
            year: r.canonical_year,
            val: r.enrolledFirstYear / r.admitted,
          };
        }
        return null;
      })
      .filter((item): item is { year: string; val: number } => item != null);

    cells.push({
      key: "hub-yield",
      label: "Yield",
      value: `${(yieldRate * 100).toFixed(1)}%`,
      sourceLabel: "§C1",
      sourceHref: yearBaseHref ? `${yearBaseHref}#sec-c1` : null,
      subCaption: `${latestFacts.enrolledFirstYear.toLocaleString("en-US")} enrolled`,
      sparkline:
        yieldSeries.length >= 3
          ? {
              data: yieldSeries.map((s) => Number((s.val * 100).toFixed(2))),
              yearSpan: `${yieldSeries[0].year.split("-")[0]}–${yieldSeries[yieldSeries.length - 1].year.split("-")[0]}`,
            }
          : null,
    });
  }

  // 3 and 4. SAT and ACT 25th-75th, each from one filing with that filing's share.
  for (const [test, name] of [["sat", "SAT"], ["act", "ACT"]] as const) {
    const range = pickTestRange(test, latestFacts, positioningSchool);
    if (!range || range.share === 0) continue;
    const { low, high, median, share, year } = range;
    cells.push({
      key: `hub-${test}`,
      label: `${name} 25–75`,
      value: `${low}–${high}`,
      sourceLabel: "§C9",
      sourceHref: `/schools/${schoolId}/${year}#testing`,
      subCaption: formatSubmitSubCaption(share != null ? share * 100 : null, median),
      rangeBar: { low, high, ...(test === "sat" ? { min: 400, max: 1600 } : { min: 1, max: 36 }), median },
    });
  }

  // 5. Retention (from federalFacts IPEDS series or Scorecard)
  const ipedsRetentionRows = (federalFacts ?? [])
    .filter(
      (f) =>
        f.field_key === "retention_rate_full_time" &&
        f.value_numeric != null &&
        f.value_numeric > 0 &&
        f.value_numeric <= 100,
    )
    .sort((a, b) => a.data_year - b.data_year);
  const latestIpedsRetention = ipedsRetentionRows.at(-1);
  if (scorecard?.retention_rate_ft != null && scorecard.retention_rate_ft > 0) {
    cells.push({
      key: "hub-retention",
      label: "Retention",
      value: `${Math.round(scorecard.retention_rate_ft * 100)}%`,
      sourceLabel: "SCORECARD",
      sourceHref: "#outcomes",
      subCaption: "Full-time 1st-yr",
      sparkline:
        ipedsRetentionRows.length >= 3
          ? {
              data: ipedsRetentionRows.map((r) => r.value_numeric!),
              yearSpan: `${ipedsRetentionRows[0].data_year}–${ipedsRetentionRows.at(-1)!.data_year}`,
            }
          : null,
    });
  } else if (latestIpedsRetention?.value_numeric != null) {
    cells.push({
      key: "hub-retention",
      label: "Retention",
      value: `${Math.round(latestIpedsRetention.value_numeric)}%`,
      sourceLabel: `IPEDS ${latestIpedsRetention.data_year}`,
      sourceHref: "#outcomes",
      subCaption: "Full-time 1st-yr",
      sparkline:
        ipedsRetentionRows.length >= 3
          ? {
              data: ipedsRetentionRows.map((r) => r.value_numeric!),
              yearSpan: `${ipedsRetentionRows[0].data_year}–${ipedsRetentionRows.at(-1)!.data_year}`,
            }
          : null,
    });
  }

  // 6. Average Net Price (Scorecard)
  if (scorecard?.avg_net_price != null && scorecard.avg_net_price > 0) {
    cells.push({
      key: "hub-net-price",
      label: "Net price",
      value: formatCurrency(scorecard.avg_net_price),
      sourceLabel: "SCORECARD",
      sourceHref: "#outcomes",
      subCaption: netPriceShort(schoolControl(federalFacts)),
    });
  }

  return cells.slice(0, 6);
}

function RangeTickBar({ bar }: { bar: FactRibbonRangeBar }) {
  const span = bar.max - bar.min;
  if (span <= 0) return null;
  const leftPct = Math.max(0, Math.min(100, ((bar.low - bar.min) / span) * 100));
  const rightPct = Math.max(leftPct, Math.min(100, ((bar.high - bar.min) / span) * 100));
  const widthPct = Math.max(4, rightPct - leftPct);
  const medPct =
    bar.median != null
      ? Math.max(0, Math.min(100, ((bar.median - bar.min) / span) * 100))
      : null;

  return (
    <div
      className="cd-ribbon-range"
      aria-hidden="true"
      title={`25th–75th range on ${bar.min}–${bar.max} scale`}
    >
      <div className="cd-ribbon-range__track">
        <span
          className="cd-ribbon-range__fill"
          style={{ left: `${leftPct.toFixed(1)}%`, width: `${widthPct.toFixed(1)}%` }}
        />
        {medPct != null && (
          <span
            className="cd-ribbon-range__median"
            style={{ left: `${medPct.toFixed(1)}%` }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * An in-page link is a plain anchor: next/link scrolls to a hash without moving
 * the keyboard's place in the page.
 */
function RibbonLink({ href, className, children }: { href: string; className: string; children: ReactNode }) {
  return href.startsWith("#") ? (
    <a href={href} className={className}>{children}</a>
  ) : (
    <Link href={href} className={className}>{children}</Link>
  );
}

function RibbonCellView({ cell }: { cell: FactRibbonCell }) {
  return (
    <div className="cd-ribbon__cell" data-testid={`ribbon-cell-${cell.key}`}>
      <div className="cd-ribbon__cell-head">
        <span className="meta cd-ribbon__label" title={cell.label}>
          {cell.label}
        </span>
        {cell.sourceHref ? (
          <RibbonLink href={cell.sourceHref} className="mono cd-ribbon__source">
            {cell.sourceLabel}
          </RibbonLink>
        ) : (
          <span className="mono cd-ribbon__source">{cell.sourceLabel}</span>
        )}
      </div>

      <div className="cd-ribbon__value-row">
        <span className="nums cd-ribbon__value">{cell.value}</span>
        {cell.sparkline && cell.sparkline.data.length >= 3 && (
          <span
            className="cd-ribbon__spark"
            title={
              cell.sparkline.yearSpan
                ? `Trend (${cell.sparkline.yearSpan})`
                : "Multi-year trend"
            }
          >
            <Sparkline
              data={cell.sparkline.data}
              w={40}
              h={14}
              color="var(--forest)"
            />
          </span>
        )}
      </div>

      {cell.rangeBar && <RangeTickBar bar={cell.rangeBar} />}

      {(cell.deltaText || cell.subCaption) && (
        <div className="mono cd-ribbon__sub">
          {cell.deltaText && (
            <span className="cd-ribbon__delta">{cell.deltaText}</span>
          )}
          {cell.subCaption && (
            <span className="cd-ribbon__sub-text">{cell.subCaption}</span>
          )}
        </div>
      )}
    </div>
  );
}

export function SchoolFactRibbon({
  bands,
  ariaLabel = "Key Common Data Set statistics",
}: {
  bands: FactRibbonBand[];
  ariaLabel?: string;
}) {
  const nonEmptyBands = bands.filter((b) => b.cells.length > 0);
  if (nonEmptyBands.length === 0) return null;

  return (
    <section className="cd-ribbon" aria-label={ariaLabel}>
      {nonEmptyBands.map((band) => (
        <div key={band.key} className="cd-ribbon__band">
          <div className="cd-ribbon__band-head">
            <span className="meta">{band.heading}</span>
            {band.sectionHref ? (
              <RibbonLink href={band.sectionHref} className="mono cd-ribbon__band-link">
                {band.sectionCode} →
              </RibbonLink>
            ) : (
              <span className="mono cd-ribbon__band-link">{band.sectionCode}</span>
            )}
          </div>
          <div className="cd-ribbon__grid">
            {band.cells.map((cell) => (
              <RibbonCellView key={cell.key} cell={cell} />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
