import type { ReactNode } from "react";
import {
  NET_PRICE_ABOUT,
  NET_PRICE_SOURCE,
  netPriceLong,
  type NetPriceDetail,
} from "@/lib/net-price-copy";

// Who a single school's net price covers, behind a tap or key press beside its
// label. Native <details>, so it works with no JavaScript. `children` is the
// surface's own label; the panel opens below it, inside the same cell.
export function NetPriceDetails({
  control,
  state,
  children,
}: NetPriceDetail & { children: ReactNode }) {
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
        <p>{netPriceLong(control, state)}</p>
        <p>{NET_PRICE_SOURCE}</p>
      </div>
    </details>
  );
}
