import { TrackedLink } from "@/components/TrackedLink";

const OFRECORD_URL =
  "https://ofrecordhq.com/?utm_source=quadfile&utm_medium=school_page&utm_campaign=ir_callout";

export function OfRecordIrCallout({
  schoolId,
  schoolName,
  hasCds,
}: {
  schoolId: string;
  schoolName: string;
  hasCds: boolean;
}) {
  const lead = hasCds
    ? "Check your Common Data Set workbook for formula or accessibility issues, or publish a WCAG 2.2 AA web edition and tagged PDF/UA-1 with"
    : "Preparing a Common Data Set Excel workbook? Check it for formula or accessibility issues and publish a WCAG 2.2 AA web edition with";
  return (
    <p className="my-6 border-t border-[var(--rule)] pt-4 text-sm text-[var(--ink-2)]">
      {`With ${schoolName}’s institutional research office? ${lead}`}{" "}
      <TrackedLink
        external
        href={OFRECORD_URL}
        rel="noopener noreferrer"
        analyticsEvent="ofrecord_ir_callout_clicked"
        analyticsProperties={{ school_id: schoolId, has_cds: hasCds }}
      >
        OfRecord
      </TrackedLink>
      {" (a free workbook checker and paid institutional publishing service from Bolewood Group, LLC, kept separate from Quadfile’s public archive)."}
    </p>
  );
}
