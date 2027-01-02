import { renderToStaticMarkup as render } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { admissionsScope, withAdmissionsScope } from "@/lib/admissions-scope";
import { cdsHistory } from "@/lib/cds-history";
import { series } from "@/lib/__fixtures__/trend-row-fixtures";
import { buildTrendBandCells } from "@/lib/metric-band";
import type { ManifestRow } from "@/lib/types";
import { Almanac } from "./Almanac";
import { Glance } from "./AlmanacDetails";
import Library from "./Library";
import { KeyStats } from "./KeyStats";

vi.mock("@/lib/supabase", () => ({ supabase: {}, STORAGE_BASE_URL: "https://example.invalid/sources" }));

const school = "middlebury-college";
const edition = "2025-26";

it("qualifies only the reviewed edition and admissions topics, without replacing evidence", () => {
  expect(admissionsScope(school, edition)).toMatch(/September.*February.*applicant/i);
  expect(admissionsScope(school, "2024-25")).toBeNull();
  expect(admissionsScope(school, "2026-27")).toBeNull();
  expect(admissionsScope("northeastern", edition)).toBeNull();
  const published = require("../data/cds-history.json")[school];
  const docs = Object.entries<{ pdf: string; year: string }>(published).map(([id, filing]) => ({
    school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published",
  } as ManifestRow));
  const raw = cdsHistory(school, docs);
  const records = withAdmissionsScope(raw);
  expect(records.filter((d, i) => d !== raw[i]).map((d) => d.topic)).toEqual(["C1"]);
  const current = records.filter((d) => d.source.edition === edition);
  const annual = render(<Library annual almanac records={current} />);
  expect(annual).toMatch(/1,511 admitted of 11,831.*12.8%.*September/);
  expect(render(<Glance records={records} cells={[]} />)).toMatch(/12.8%.*September.*all applicants/);
  const hub = render(<Almanac records={records} links={null} admissions={null} />);
  expect(hub).toContain("42.0%");
  expect(hub).toMatch(/<caption>In the same two years.*Fall 2025.*September/);
  expect(hub).toMatch(/<th scope="row">[^]*?2025-26[^]*?September admits only/);
  expect(withAdmissionsScope(cdsHistory(school, docs.map((d) => ({ ...d, source_storage_path: null }))))).toEqual([]);
});

it("keeps the original operands and omits misleading admission and yield changes", () => {
  const rows = [...series("admit_rate", { 2022: 0.127, 2023: 0.13, 2024: 0.12, 2025: 1511 / 11831 }),
    ...series("enrolled_share", { 2022: 0.4, 2023: 0.41, 2024: 0.39, 2025: 634 / 1511 })];
  const band = (schoolId: string) => buildTrendBandCells({ schoolId, schoolName: "Example", rows, control: "private" });
  expect(band(school).map((c) => c.value)).toEqual(["12.8%", "42.0%"]);
  for (const cell of band(school)) {
    expect(cell.note).toMatch(/September/);
    expect(cell.deltaText).toBeNull();
    expect(cell.sparkline).toBeNull();
  }
  expect(band("example")[0].deltaText).toContain("2022");
  const ribbon = render(<KeyStats values={{}} producer={null} currentYearStart={2025}
    admissionsNote={admissionsScope(school, edition)} c1={{ applied: 11831, admitted: 1511, enrolled: 634 }} />);
  expect(ribbon).toMatch(/September.*12.8%.*1,511 of 11,831.*42.0%/);
});
