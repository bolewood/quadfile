import { describe, expect, it } from "vitest";
import {
  ARCHIVE_SCALE_FALLBACK,
  archiveScaleFromStats,
  floorThreshold,
  formatThresholdNumber,
  formatThresholdPlus,
} from "./site-scale";

describe("site-scale rounded archive thresholds", () => {
  it("floors counts down to the configured step and rolls over cleanly at the boundary", () => {
    expect(floorThreshold(6390, 100)).toBe(6300);
    expect(floorThreshold(6400, 100)).toBe(6400);
    expect(floorThreshold(6401, 100)).toBe(6400);
    expect(floorThreshold(760, 50)).toBe(750);
    expect(floorThreshold(800, 50)).toBe(800);
    expect(floorThreshold(512340, 50000)).toBe(500000);
    expect(floorThreshold(550000, 50000)).toBe(550000);
    expect(floorThreshold(42, 100)).toBe(42);
    expect(floorThreshold(0, 100)).toBe(0);
  });

  it("formats threshold strings consistently", () => {
    expect(formatThresholdNumber(6390, 100)).toBe("6,300");
    expect(formatThresholdPlus(6390, 100)).toBe("6,300+");
    expect(formatThresholdPlus(760, 50)).toBe("750+");
  });

  it("produces rounded strings from live stats and rolls over automatically", () => {
    const today = archiveScaleFromStats({
      total_documents: 6390,
      total_schools: 760,
      scorecard_institution_count: 6322,
      queryable_field_count: 523410,
      browser_primary_row_count: 1184,
      browser_school_count: 642,
    });
    expect(today).toEqual({
      documents: "6,300",
      documentsPlus: "6,300+",
      schools: "750",
      schoolsPlus: "750+",
      federal: "6,300",
      federalPlus: "6,300+",
      dataPoints: "500,000",
      dataPointsPlus: "500,000+",
      browserRows: "1,100",
      browserRowsPlus: "1,100+",
      browserSchools: "600",
      browserSchoolsPlus: "600+",
    });

    const afterMilestone = archiveScaleFromStats({
      total_documents: 6405,
      total_schools: 802,
      scorecard_institution_count: 6410,
      queryable_field_count: 551000,
      browser_primary_row_count: 1205,
      browser_school_count: 651,
    });
    expect(afterMilestone.documents).toBe("6,400");
    expect(afterMilestone.schoolsPlus).toBe("800+");
    expect(afterMilestone.federal).toBe("6,400");
    expect(afterMilestone.dataPointsPlus).toBe("550,000+");
    expect(afterMilestone.browserRowsPlus).toBe("1,200+");
    expect(afterMilestone.browserSchoolsPlus).toBe("650+");
  });

  it("falls back cleanly when live stats are null or zero", () => {
    const fallback = archiveScaleFromStats(null);
    expect(fallback.documents).toBe(ARCHIVE_SCALE_FALLBACK.total_documents.toLocaleString("en-US"));
    expect(fallback.schoolsPlus).toBe(`${ARCHIVE_SCALE_FALLBACK.total_schools.toLocaleString("en-US")}+`);
    expect(fallback.federal).toBe(ARCHIVE_SCALE_FALLBACK.scorecard_institution_count.toLocaleString("en-US"));
  });
});
