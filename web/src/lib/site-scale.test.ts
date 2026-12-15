import { describe, expect, it } from "vitest";
import {
  inventoryDate,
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

  it("separates reviewed reports from raw files and keeps live field counts", () => {
    const today = archiveScaleFromStats({
      total_documents: 6627,
      total_schools: 765,
      scorecard_institution_count: 6322,
      queryable_field_count: 523410,
      browser_primary_row_count: 1184,
      browser_school_count: 642,
    });
    expect(today).toEqual({
      documents: "6,500",
      documentsPlus: "6,500+",
      schools: "750",
      schoolsPlus: "750+",
      federal: "6,200",
      federalPlus: "6,200+",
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
      scorecard_institution_count: 6150,
      queryable_field_count: 551000,
      browser_primary_row_count: 1205,
      browser_school_count: 651,
    });
    expect(afterMilestone.documents).toBe("6,500");
    expect(afterMilestone.schoolsPlus).toBe("750+");
    expect(afterMilestone.federal).toBe("6,100");
    expect(afterMilestone.dataPointsPlus).toBe("550,000+");
    expect(afterMilestone.browserRowsPlus).toBe("1,200+");
    expect(afterMilestone.browserSchoolsPlus).toBe("650+");
  });

  it("keeps the dated inventory when stats are unavailable", () => {
    const fallback = archiveScaleFromStats(null);
    expect(fallback.documentsPlus).toBe("6,500+");
    expect(fallback.schoolsPlus).toBe("750+");
    expect(inventoryDate).toBe("December 15, 2026");
    expect(fallback.federalPlus).toBe("");
  });

  it.each([null, 0, -1, NaN, Infinity])("omits invalid federal counts (%s)", (count) => {
    expect(archiveScaleFromStats({ scorecard_institution_count: count }).federalPlus).toBe("");
  });
});
