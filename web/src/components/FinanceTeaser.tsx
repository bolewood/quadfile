import Link from "next/link";
import { financePath } from "@/lib/finance-copy";
import { listed, provisional, reportedYears, runs, type Finance } from "./finance-model";
import "./finance-teaser.css";

/**
 * The school page's link to its separate finance page. School pages stay cached
 * for days, so this names the source and years and leaves every figure to that page.
 */
export function FinanceTeaser({ schoolId, finance }: { schoolId: string; finance: Finance }) {
  const years = reportedYears(finance);
  if (!years.length) return null;
  const span = (of: typeof years) => listed(runs(of.map((year) => year.fy))).replaceAll(" through ", "–");
  const early = span(years.filter(provisional));
  return (
    <nav className="rf-teaser" aria-label="Finances">
      <Link href={financePath(schoolId)} prefetch={false} aria-describedby="finances-source">
        {finance.name} finances <span aria-hidden="true">→</span>
      </Link>
      <small id="finances-source">
        Federal IPEDS · Fiscal {span(years)}
        {early && ` · ${early} provisional`}
      </small>
    </nav>
  );
}
