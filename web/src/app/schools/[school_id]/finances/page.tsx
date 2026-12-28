import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { FinanceChapter } from "@/components/FinanceChapter";
import { financeDescription, financeIntro, financeOmission, financePath, financeTitle } from "@/lib/finance-copy";
import { financePilot } from "@/lib/finance-pilot";
import { FINANCE_OUT_OF_SCOPE } from "@/lib/finance-pilot-digests";
import { financePreview } from "@/lib/finance-preview";
import { financePreviewEnabled } from "@/lib/finance-preview-enabled";
import { fetchCanonicalSchoolId } from "@/lib/queries";
import "../almanac.css";

// Keep the pilot out of the shared school page cache.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ school_id: string }> };

// A preview: neither indexed nor followed, whether or not it is served.
const robots = { index: false, follow: false };

// Both modes read the same pinned school file under separate access rules.
const financeFor = (slug: string) => financePreview(slug) ?? financePilot(slug);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { school_id } = await params;
  const finance = financeFor(school_id);
  if (!finance?.years.length) return { title: "Page not found", robots };
  const url = financePath(school_id);
  const title = financeTitle(finance);
  const description = financeDescription(finance);
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    robots,
    // No image: the school's card describes its Common Data Set archive.
    openGraph: { url, title, description, images: [] },
    twitter: { card: "summary", title, description, images: [] },
  };
}

export default async function FinancesPage({ params }: Props) {
  const { school_id } = await params;
  const finance = financeFor(school_id);
  if (!finance?.years.length) {
    if (!financePreviewEnabled()) notFound();
    const canonical = await fetchCanonicalSchoolId(school_id);
    if (canonical && canonical !== school_id && financePreview(canonical)?.years.length) {
      permanentRedirect(financePath(canonical));
    }
    notFound();
  }
  const { name } = finance;
  const omission = financeOmission(finance, FINANCE_OUT_OF_SCOPE[school_id]);
  const hub = `/schools/${school_id}`;
  const overview = `← ${name} overview`;
  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 qf-school-page-wrap al-school rf">
      <header className="rf-intro">
        <nav aria-label="Breadcrumb">
          <Link href={hub} prefetch={false}>{overview}</Link>
        </nav>
        <h1>
          {name} <em>finances</em>
        </h1>
        <p>
          {financeIntro(finance)}
          {omission && ` ${omission}`}
        </p>
        <p className="mt-3">
          <span className="cd-chip">Preview</span> This page is new, so it may change.
        </p>
      </header>
      {/* The key drops one school's chosen year and view before showing another's. */}
      <FinanceChapter key={finance.unitid} finance={finance} />
      <div className="rf-bottom">
        <Link href={hub} prefetch={false}>{overview}</Link>
        <a href="#main-content">Back to top ↑</a>
      </div>
    </div>
  );
}
