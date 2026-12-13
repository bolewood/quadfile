import { netPriceShort, type NetPriceControl, type NetPriceDetail, type OutOfStatePrice } from "@/lib/net-price-copy";
import { NetPriceDetails } from "@/components/NetPriceDetails";
import type { ScorecardSummary } from "@/lib/types";
import type { FsaNonpaymentCurrent } from "@/lib/types";
import { formatCurrency, formatPercent } from "@/lib/format";
import { releaseMonth, retainedReleaseId } from "@/lib/scorecard-release";
import type { BandCellKey } from "@/lib/metric-band";

function Kpi({
  label,
  value,
  hint,
  sourceTag,
  detail,
}: {
  label: string;
  value: string;
  hint?: string;
  sourceTag: string;
  detail?: NetPriceDetail;
}) {
  return (
    <div className="cd-outcomes-band__cell">
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 6,
        }}
      >
        {detail ? (
          <NetPriceDetails {...detail}>
            <span className="meta">{label}</span>
          </NetPriceDetails>
        ) : (
          <div className="meta">{label}</div>
        )}
        <span
          className="mono"
          style={{
            fontSize: 10,
            color: "var(--ink-3)",
            letterSpacing: "0.06em",
          }}
        >
          {sourceTag}
        </span>
      </div>
      <div
        className="serif stat-num nums"
        style={{ fontSize: 30, lineHeight: 1.05, letterSpacing: "-0.02em" }}
      >
        {value}
      </div>
      {hint && (
        <div
          className="mono"
          style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 6 }}
        >
          {hint}
        </div>
      )}
    </div>
  );
}

function nonpaymentHint(row: FsaNonpaymentCurrent): string {
  const asOf = row.as_of_label || row.as_of_date;
  return `as-of ${asOf} · not the official cohort default rate`;
}

// Compact headline for federal outcomes. Null fields drop out. Render when
// Scorecard or a current FSA nonpayment row exists. `omitBandKeys` lists the
// metric-band cells already shown above on the hub; earnings, net price and the
// graduation rate drop out here only when the band actually carries them (the band drops earnings
// first when it is full, PRD 041 D2).
type OutcomesBandProps = {
  scorecard?: ScorecardSummary | null;
  nonpayment?: FsaNonpaymentCurrent | null;
  omitBandKeys?: readonly BandCellKey[];
  control: NetPriceControl;
  outOfState?: OutOfStatePrice | null;
};

type OutcomesBandCard = {
  label: string;
  value: string;
  hint?: string;
  sourceTag: string;
  detail?: NetPriceDetail;
};

/** The cards the band would show; OutcomesSection uses it to tell whether the band renders at all. */
export function outcomesBandCards({
  scorecard,
  nonpayment,
  omitBandKeys,
  control,
  outOfState,
}: OutcomesBandProps): OutcomesBandCard[] {
  const inBand = (key: BandCellKey) => omitBandKeys?.includes(key) ?? false;
  const cards: OutcomesBandCard[] = [];
  const retained = retainedReleaseId(scorecard);
  const scorecardTag = retained ? `SCORECARD · ${releaseMonth(retained).toUpperCase()}` : "SCORECARD";

  if (scorecard?.earnings_10yr_median != null && !inBand("earnings")) {
    cards.push({
      label: "Median earnings",
      value: formatCurrency(scorecard.earnings_10yr_median),
      hint: "10 yrs after enrollment",
      sourceTag: scorecardTag,
    });
  }
  if (scorecard?.graduation_rate_6yr != null && !inBand("grad_rate_6yr")) {
    cards.push({
      label: "Graduation rate",
      value: formatPercent(scorecard.graduation_rate_6yr, 0),
      hint: "6-year completion",
      sourceTag: scorecardTag,
    });
  }
  if (scorecard?.avg_net_price != null && !inBand("net_price")) {
    cards.push({
      label: "Average net price",
      value: formatCurrency(scorecard.avg_net_price),
      hint: netPriceShort(control),
      detail: { control, outOfState },
      sourceTag: scorecardTag,
    });
  }
  if (scorecard?.median_debt_completers != null) {
    cards.push({
      label: "Median debt at grad.",
      value: formatCurrency(scorecard.median_debt_completers),
      hint: "federal loans only",
      sourceTag: scorecardTag,
    });
  }
  if (nonpayment?.nonpayment_rate != null) {
    cards.push({
      label: "Nonpayment",
      value: formatPercent(nonpayment.nonpayment_rate, 0),
      hint: nonpaymentHint(nonpayment),
      sourceTag: "FSA",
    });
  }

  return cards;
}

export function OutcomesBand(props: OutcomesBandProps) {
  const cards = outcomesBandCards(props);
  if (cards.length === 0) return null;

  return (
    <div
      className="rule-2 outcomes-band"
      style={{
        marginTop: 16,
        paddingTop: 18,
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(156px, 1fr))",
        gap: "18px 24px",
      }}
    >
      {cards.map((c) => (
        <Kpi key={c.label} {...c} />
      ))}
    </div>
  );
}
