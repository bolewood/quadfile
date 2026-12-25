import { classLabel, fallLabel } from "@/lib/acceptance-rate-copy";

/** Table year label: "Fall 2025", with "(Class of 2029)" on its own line so the column stays narrow. */
export function FallClassLabel({ yearStart }: { yearStart: number }) {
  return (
    <span className="acc-table__fall">
      {fallLabel({ yearStart })} <span className="acc-table__class">({classLabel(yearStart)})</span>
    </span>
  );
}
