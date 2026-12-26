import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { FinanceChapter } from "@/components/FinanceChapter";
import { financeDescription, financeIntro, financePath, financeTitle } from "@/lib/finance-copy";
import { financePreview } from "@/lib/finance-preview";
import { financePreviewEnabled } from "@/lib/finance-preview-enabled";
import { fetchCanonicalSchoolId } from "@/lib/queries";
import "../almanac.css";

export const dynamic = "force-static";
export const revalidate = 604800;

type Props = { params: Promise<{ school_id: string }> };

// A private preview: neither indexed nor followed, whether or not it is served.
const robots = { index: false, follow: false };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { school_id } = await params;
  const finance = financePreview(school_id);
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
  const finance = financePreview(school_id);
  if (!finance?.years.length) {
    if (!financePreviewEnabled()) notFound();
    const canonical = await fetchCanonicalSchoolId(school_id);
    if (canonical && canonical !== school_id && financePreview(canonical)?.years.length) {
      permanentRedirect(financePath(canonical));
    }
    notFound();
  }
  const { name } = finance;
  const hub = `/schools/${school_id}`;
  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 qf-school-page-wrap al-school rf">
      <header className="rf-intro">
        <nav aria-label="Breadcrumb">
          <Link href={hub}>← {name}</Link>
          <span aria-hidden="true"> / </span>
          <span aria-current="page">Finances</span>
        </nav>
        <h1>
          {name} <em>finances</em>
        </h1>
        <p>{financeIntro(finance)}</p>
      </header>
      {/* The key drops one school's chosen year and view before showing another's. */}
      <FinanceChapter key={finance.unitid} finance={finance} />
      <div className="rf-bottom">
        <Link href={hub}>← Back to {name}</Link>
        <a href="#main-content">Back to top ↑</a>
      </div>
    </div>
  );
}
