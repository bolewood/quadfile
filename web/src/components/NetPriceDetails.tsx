import type { ReactNode } from "react";
import { formatCurrency } from "@/lib/format";
import {
  NET_PRICE_ABOUT,
  NET_PRICE_SOURCE,
  NET_PRICE_SOURCE_WITH_PRICES,
  netPriceLong,
  netPriceOutOfStateSentence,
  type NetPriceDetail,
} from "@/lib/net-price-copy";

// Who a single school's net price covers, behind a tap or key press beside its
// label. Native <details>, so it works with no JavaScript. `children` is the
// surface's own label; the panel opens below it, inside the same cell.
export function NetPriceDetails({
  control,
  outOfState,
  children,
}: NetPriceDetail & { children: ReactNode }) {
  const gap = control === "public" ? outOfState : null;
  // The gap is a figure, so it is set in mono like every other number.
  const amount = gap ? formatCurrency(gap.gap) : "";
  const [before, after] = gap ? netPriceOutOfStateSentence(gap).split(amount) : [];
  return (
    <details className="cd-npd">
      <summary className="cd-npd__summary">
        {children}{" "}
        <span className="cd-npd__icon" aria-hidden="true">
          ⓘ
        </span>{" "}
        <span className="sr-only">{NET_PRICE_ABOUT}</span>
      </summary>
      <div className="cd-npd__panel">
        <p>{netPriceLong(control)}</p>
        {gap ? (
          <p>
            {before}
            <span className="mono nums">{amount}</span>
            {after}
          </p>
        ) : null}
        <p>{gap ? NET_PRICE_SOURCE_WITH_PRICES : NET_PRICE_SOURCE}</p>
      </div>
    </details>
  );
}
