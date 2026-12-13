"use client";

import { trackSourceOpened } from "@/lib/analytics";
import { externalLinkRel } from "@/lib/client-info";
import type { LatestOriginalReportAction } from "@/lib/school-profile-meta";

export function SchoolOriginalReportLink({
  report,
}: {
  report: LatestOriginalReportAction;
}) {
  return (
    <a
      href={report.href}
      target="_blank"
      rel={externalLinkRel(report.href)}
      className="cd-btn qf-folio-report-btn"
      data-testid="masthead-original-report"
      onClick={() =>
        trackSourceOpened({
          surface: "school_masthead",
          schoolId: report.schoolId,
          cdsYear: report.year,
          sourceFormat: report.sourceFormat,
          action: report.isDirectFile ? "download" : "view_source",
        })
      }
    >
      <span>View original report</span>
      <span className="qf-folio-report-btn__meta mono">
        {report.year.replace("-", "–")} {report.formatLabel} ↗
      </span>
    </a>
  );
}
