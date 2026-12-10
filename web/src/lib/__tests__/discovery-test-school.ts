// Synthetic DiscoverySchool builder shared by the PRD 049 unit tests.
import type { DiscoverySchool, PercentileKey } from "../discovery-types";

type Overrides = Omit<Partial<DiscoverySchool>, "pct"> & { pct?: Partial<Record<PercentileKey, number | null>> };

export function makeSchool(unitid: number, overrides: Overrides = {}): DiscoverySchool {
  const { pct, ...rest } = overrides;
  const base: DiscoverySchool = {
    unitid,
    slug: `school-${unitid}`,
    name: `School ${unitid}`,
    aliases: [],
    city: "Town",
    state: "OH",
    control: 2,
    region: 3,
    locale: 32,
    carnegie_basic: 21,
    relaffil: null,
    universe: "core",
    extended_reasons: [],
    ug: 2000,
    bachelors: 450,
    grad_share_pct: 5,
    badges: [],
    admit: { rate_pct: 50, source: "IPEDS Fall 2024", open_admission: false },
    enrollment: { black: 100, hispanic: 100, intl: 50, asian: 60, two_or_more: 40, pell: 400, pell_pct: 20 },
    majors: {},
    campus: { residential_pct: 80, cds_housing_pct: null, housing_diverges: false, student_faculty_ratio: 12 },
    cost: {
      net_price: { avg: 20000, "0_48k": 10000, "48_75k": 14000, "75_110k": 20000, "110k_plus": 30000 },
      inst_grant_pct: 90,
      inst_grant_avg: 20000,
      inst_grant_per_student: 18000,
      median_debt: 20000,
      earnings_10yr: 60000,
    },
    faculty: null,
    cds: { admissions: null, merit: null, campus: null },
    grad: { overall: { n: 1200, rate: 70, years: 3 }, black: null, hispanic: null, pell: null, intl: null, asian: null },
    pct: {} as DiscoverySchool["pct"],
  };
  return { ...base, ...rest, pct: { ...(pct ?? {}) } as DiscoverySchool["pct"] };
}
