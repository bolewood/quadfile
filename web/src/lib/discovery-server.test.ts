// PRD 049 Phase 2: the in-memory Discovery reader, against the real checked-in dataset.

import { describe, expect, it } from "vitest";
import {
  aliasForms,
  cohortTier,
  discoverySchoolFor,
  enrollmentShare,
  facultyShare,
  graduationWindowLabel,
  graduationWindowVintage,
  majorDegrees,
  missionBadges,
  residentialCapacity,
  subgroupGraduation,
  suggestSchools,
} from "./discovery-server";

function school(slug: string) {
  const record = discoverySchoolFor({ schoolId: slug });
  if (!record) throw new Error(`missing ${slug}`);
  return record;
}

describe("discoverySchoolFor", () => {
  it("joins on the IPEDS unitid first, then the slug", () => {
    expect(discoverySchoolFor({ ipedsId: "131520" })?.slug).toBe("howard-university");
    // A stale slug still finds the school through its unitid.
    expect(discoverySchoolFor({ ipedsId: "131520", schoolId: "not-a-slug" })?.slug).toBe("howard-university");
    expect(discoverySchoolFor({ schoolId: "spelman-college" })?.unitid).toBe(141060);
    expect(discoverySchoolFor({ ipedsId: "999999999", schoolId: "nowhere" })).toBeNull();
  });

  it("reads the graduation window from the manifest", () => {
    expect(graduationWindowLabel()).toBe("2016–18 entering classes");
    expect(graduationWindowVintage()).toBe("2016-18");
  });
});

describe("subgroup graduation (Howard University)", () => {
  const howard = school("howard-university");

  it("suppresses the Black gap at an HBCU but keeps the rate", () => {
    const black = subgroupGraduation(howard, "black")!;
    expect(black.rate).toBeCloseTo(0.688, 5);
    expect(black.tier).toBe("REPORTED");
    expect(black.gap).toBeNull();
    expect(black.gapStatus).toBe("hbcu_pbi_mission");
  });

  it("marks a 30–89 cohort as a small group and keeps its rate", () => {
    const hispanic = subgroupGraduation(howard, "hispanic")!;
    expect(hispanic.n).toBe(33);
    expect(hispanic.tier).toBe("SMALL_30_89");
    expect(hispanic.rate).toBeCloseTo(0.576, 5);
    expect(hispanic.gap).toBeNull();
  });

  it("never returns a rate for a cohort under 30", () => {
    const asian = subgroupGraduation(howard, "asian")!;
    expect(asian.n).toBe(29);
    expect(asian.tier).toBe("TOO_FEW");
    expect(asian.rate).toBeNull();
  });

  it("returns a reportable gap in points, signed", () => {
    const pell = subgroupGraduation(howard, "pell")!;
    expect(pell.gap).toBe(-9.6);
  });

  it("tiers at the manifest's 30 and 90 boundaries", () => {
    expect(cohortTier(29, 30, 90)).toBe("TOO_FEW");
    expect(cohortTier(30, 30, 90)).toBe("SMALL_30_89");
    expect(cohortTier(89, 30, 90)).toBe("SMALL_30_89");
    expect(cohortTier(90, 30, 90)).toBe("REPORTED");
  });

  it("suppresses a gap where the group is an extreme majority", () => {
    expect(subgroupGraduation(school("university-of-houston-downtown"), "hispanic")?.gapStatus).toBe("extreme_majority");
  });
});

describe("enrollment, mission, faculty and housing", () => {
  it("returns undergraduate headcount and share", () => {
    const share = enrollmentShare(school("howard-university"), "black")!;
    expect(share.count).toBe(7768);
    expect(share.share).toBeCloseTo(7768 / 11519, 6);
  });

  it("lists only the four shown mission badges", () => {
    expect(missionBadges(school("spelman-college"))).toEqual(["hbcu", "womens"]);
  });

  it("labels a separate medical campus and never invents a zero for a missing faculty file", () => {
    expect(facultyShare(school("auburn-university"), "black")?.medicalNote).toBe(
      "Medical-school faculty: 0% (separate medical campus).",
    );
    expect(facultyShare(school("howard-university"), "black")?.medicalNote).toBe(
      "Includes medical-school faculty (19.2% of the total).",
    );
    expect(facultyShare(school("spelman-college"), "black")?.medicalNote).toBeNull();
    expect(facultyShare(school("woodbury-university"), "black")).toBeNull();
  });

  it("flags graduate-heavy campuses on the housing ratio", () => {
    const uab = residentialCapacity(school("university-of-alabama-at-birmingham"))!;
    expect(uab.gradHeavy).toBe(true);
    expect(uab.share).toBeCloseTo(0.291, 5);
    expect(residentialCapacity(school("spelman-college"))!.gradHeavy).toBe(false);
  });

  it("lists bachelor's degrees by audited concept with its caveat", () => {
    const majors = majorDegrees(school("howard-university"));
    expect(majors.find((m) => m.concept.id === "biology")?.degrees).toBe(202);
  });
});

describe("suggestSchools (did_you_mean)", () => {
  const ids = (token: string) => suggestSchools(token).map((s) => s.school_id);

  it("recovers the natural slugs from the 15-school benchmark", () => {
    expect(ids("wustl")[0]).toBe("washington-university-in-st-louis");
    expect(ids("bu")[0]).toBe("boston-university");
    expect(ids("uiuc")[0]).toBe("university-of-illinois-urbana-champaign");
    expect(ids("williams")[0]).toBe("williams-college");
    expect(ids("howard")[0]).toBe("howard-university");
    expect(ids("spelman")).toEqual(["spelman-college"]);
  });

  it("offers two candidates for ambiguous names", () => {
    expect(ids("miami")).toEqual(["university-of-miami", "miami-university-oxford"]);
    expect(ids("howard")).toHaveLength(2);
    expect(ids("washington")).toHaveLength(2);
  });

  it("returns at most two suggestions with name and state, and nothing for noise", () => {
    expect(suggestSchools("bu")[0]).toEqual({ school_id: "boston-university", name: "Boston University", state: "MA" });
    expect(suggestSchools("university").length).toBeLessThanOrEqual(2);
    expect(suggestSchools("zzzz")).toEqual([]);
  });

  it("puts an exact slug first, and leaves it out only when asked", () => {
    expect(ids("harvard")[0]).toBe("harvard");
    expect(ids("spelman-college")[0]).toBe("spelman-college");
    expect(suggestSchools("spelman-college", { excludeExact: true }).map((s) => s.school_id)).not.toContain("spelman-college");
  });

  it("indexes a multi-word alias in lower, hyphenated and compact forms", () => {
    expect(aliasForms("Wash U")).toEqual(["wash u", "wash-u", "washu"]);
    expect(aliasForms("W&M")).toEqual(["w&m", "w-m", "wm"]);
    expect(aliasForms("penn")).toEqual(["penn"]);
  });
});
