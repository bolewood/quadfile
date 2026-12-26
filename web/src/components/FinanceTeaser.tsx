import Link from "next/link";
import { financePath, financeTeaser } from "@/lib/finance-copy";
import type { Finance } from "./finance-model";
import "./finance-teaser.css";

/** The school page's short pointer to the separate finance page. */
export function FinanceTeaser({ schoolId, finance }: { schoolId: string; finance: Finance }) {
  const teaser = financeTeaser(finance);
  if (!teaser) return null;
  return (
    <section className="rf-teaser" id="finances" aria-labelledby="finances-title">
      <div>
        <h2 id="finances-title">{finance.name} finances</h2>
        <p>{teaser.text}</p>
        <small>{teaser.source}</small>
      </div>
      <Link className="cd-btn" href={financePath(schoolId)} prefetch={false}>
        <span>
          Explore finances<span className="sr-only"> for {finance.name}</span>
        </span>
        <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}
