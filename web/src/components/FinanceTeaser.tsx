import Link from "next/link";
import { financePath } from "@/lib/finance-copy";
import { amount, inOrder, listed, provisional, runs, type Finance, type Year } from "./finance-model";
import "./finance-teaser.css";

// Total revenue, total expenses and the closing endowment. Net assets count only
// when the balance sheet stands, as in finance-copy.
const HEADLINES = ["F2D16", "F2E131", "F2H02"];
const reported = (year: Year) =>
  HEADLINES.some((code) => amount(year, code) != null) || (year.position && amount(year, "F2A06") != null);

/**
 * The school page's link to its separate finance page. School pages stay cached
 * for days, so this names the source and years and leaves every figure to that page.
 */
export function FinanceTeaser({ schoolId, finance }: { schoolId: string; finance: Finance }) {
  const years = inOrder(finance).filter(reported);
  if (!years.length) return null;
  const span = (of: typeof years) => listed(runs(of.map((year) => year.fy))).replaceAll(" through ", "–");
  const early = span(years.filter(provisional));
  return (
    <nav className="rf-teaser" aria-label="Finances">
      <Link href={financePath(schoolId)} prefetch={false} aria-describedby="finances-preview finances-source">
        {finance.name} finances <span aria-hidden="true">→</span>
      </Link>
      <span className="cd-chip" id="finances-preview">Preview</span>
      <small id="finances-source">
        Federal IPEDS · Fiscal {span(years)}
        {early && ` · ${early} provisional`}
      </small>
    </nav>
  );
}
