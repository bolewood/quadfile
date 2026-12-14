import type { Metadata } from "next";
import { MatchListBuilder } from "@/components/MatchListBuilder";
import { fetchMatchBuilderSchools, fetchBrandColorIndex } from "@/lib/queries";
import { SITE_NAME } from "@/lib/site";
// Imported, not read with fs (the same file /browse reads): only the count is used.
import discoveryManifest from "../../../public/data/discovery/v1/manifest.json";

// Hourly ISR. Do not read searchParams here — that opts /match out of
// static generation and re-runs the school query on every share-link hit.
export const revalidate = 3600;

export const metadata: Metadata = {
  title: "Match",
  description:
    "Build a college list from each school’s published admissions and test-score data. Runs locally in your browser with no account and no stored student profile.",
  alternates: { canonical: "/match" },
  // Generic on purpose (PRD 024 M1): never put a Match code or any profile
  // value in preview metadata.
  openGraph: {
    title: `${SITE_NAME} Match List Builder`,
    description: "Build a college match list from the numbers schools publish.",
    url: "/match",
    siteName: SITE_NAME,
    type: "website",
  },
  twitter: {
    card: "summary",
    title: `${SITE_NAME} Match List Builder`,
    description: "Build a college match list from the numbers schools publish.",
  },
};

export default async function MatchPage() {
  const [schools, brandColors] = await Promise.all([
    fetchMatchBuilderSchools(),
    fetchBrandColorIndex(),
  ]);

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 py-8 match-page">
      <header className="match-hero">
        <div className="meta">Match · Common Data Set testing & admissions</div>
        <h1 className="serif">
          How does my academic profile compare with enrolled students?
        </h1>
        <p className="match-hero__deck">
          Build a college list from published numbers: enter your test scores and GPA to see colleges grouped against enrolled first-year score bands, narrow by region, school type, admit rate, or test policy, and export your results with links to each school’s original report. Everything stays in your browser; we never save a student profile.
        </p>
      </header>

      <MatchListBuilder schools={schools} brandColors={brandColors} browseCount={discoveryManifest.counts.core} />
    </div>
  );
}
