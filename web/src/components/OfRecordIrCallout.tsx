import { TrackedLink } from "@/components/TrackedLink";

const OFRECORD_URL = "https://ofrecordhq.com/?ref=quadfile";

export type OfRecordCalloutSurface = "school_year" | "coverage" | "about_cds" | "about";

export function OfRecordIrCallout({
  surface,
  schoolId,
}: {
  surface: OfRecordCalloutSurface;
  schoolId?: string;
}) {
  return (
    <p
      className="my-6 border-t border-[var(--rule)] pt-4 text-sm text-[var(--ink-3)]"
      style={{ marginTop: "1.5rem", marginBottom: "1.5rem" }}
    >
      For institutional research offices: Bolewood Group, LLC also builds{" "}
      <TrackedLink
        external
        href={OFRECORD_URL}
        target="_blank"
        rel="noopener noreferrer nofollow"
        analyticsEvent="ofrecord_ir_callout_clicked"
        analyticsProperties={schoolId ? { surface, school_id: schoolId } : { surface }}
      >
        OfRecord
      </TrackedLink>{", a separate tool for checking Common Data Set workbooks and publishing accessible web and PDF editions (free workbook check; paid publishing). It is kept separate from Quadfile’s public archive. Whether a school uses OfRecord has no effect on how Quadfile archives or displays its data."}
    </p>
  );
}
