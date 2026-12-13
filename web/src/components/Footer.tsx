import Link from "next/link";
import { REPO_URL } from "@/lib/repo";
import { isUsageLaunched } from "@/lib/usage";
import { dataQualityLaunched } from "@/lib/data-quality";
import { CommunityLink } from "./CommunityInvitation";
import { FORMER_NAME, SITE_NAME } from "@/lib/site";
import { Lockup } from "./Lockup";

export function Footer() {
  return (
    <footer
      className="mt-auto"
      style={{
        borderTop: "1px solid var(--rule)",
        background: "var(--paper)",
      }}
    >
      <div
        className="mx-auto max-w-5xl cd-footer-inner"
        style={{
          padding: "36px 24px 56px",
          fontSize: 13,
          color: "var(--ink-3)",
        }}
      >
        <div>
          {/* The mark stands alone: the former name is never next to it (DESIGN_SYSTEM.md). */}
          <div data-footer-lockup>
            <Lockup variant="compact" height={20} />
          </div>
          <div style={{ marginTop: 12, maxWidth: 460, lineHeight: 1.58 }}>
            Open-source college reference with original school reports,
            NCES/IPEDS baselines, College Scorecard context, and public APIs.
            Code: MIT License. Derived CDS extracts and multi-year summaries:{" "}
            <a href="/api#credit">CC BY 4.0</a> (school reports and federal data
            remain with their publishers).
          </div>
          <div style={{ marginTop: 8 }}>
            {SITE_NAME} is a project of Bolewood Group, LLC. Formerly {FORMER_NAME}.
          </div>
        </div>

        <div className="cd-footer-groups">
          <nav aria-labelledby="footer-group-explore" className="cd-footer-group">
            <p id="footer-group-explore" className="cd-footer-group__title">Explore</p>
            <ul className="cd-footer-group__list">
              <li><Link href="/browse">Browse schools</Link></li>
              <li><Link href="/match">Match your scores</Link></li>
              <li><Link href="/scholarships">Scholarships</Link></li>
              <li><Link href="/schools">All schools A–Z</Link></li>
              <li><Link href="/early-index">Early Index</Link></li>
            </ul>
          </nav>

          <nav aria-labelledby="footer-group-trust" className="cd-footer-group">
            <p id="footer-group-trust" className="cd-footer-group__title">Research & trust</p>
            <ul className="cd-footer-group__list">
              <li><Link href="/about">About</Link></li>
              <li><Link href="/methodology">Methodology</Link></li>
              <li><Link href="/recipes">Research examples</Link></li>
              <li><Link href="/coverage">{dataQualityLaunched() ? "Archive status" : "Coverage"}</Link></li>
              <li><Link href="/privacy">Privacy</Link></li>
              <li><CommunityLink surface="footer">Feedback</CommunityLink></li>
            </ul>
          </nav>

          <nav aria-labelledby="footer-group-devs" className="cd-footer-group">
            <p id="footer-group-devs" className="cd-footer-group__title">Sources & developers</p>
            <ul className="cd-footer-group__list">
              <li><Link href="/about/common-data-set">CDS</Link></li>
              <li><Link href="/about/college-scorecard">Scorecard</Link></li>
              <li><Link href="/about/ipeds">IPEDS</Link></li>
              <li><Link href="/api">API</Link></li>
              <li><Link href="/pipeline-observation">Pipeline</Link></li>
              {isUsageLaunched() ? <li><Link href="/usage">Usage</Link></li> : null}
              <li>
                <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
                  GitHub
                </a>
              </li>
            </ul>
          </nav>
        </div>
      </div>
    </footer>
  );
}
