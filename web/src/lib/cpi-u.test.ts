import { describe, expect, it } from "vitest";
import {
  CPI_U_ANNUAL_AVERAGE,
  CPI_U_BASE_YEAR,
  CPI_U_PARTIAL_YEARS,
  cpiYearForAcademicYear,
  toBaseYearDollars,
} from "./cpi-u";

describe("CPI-U table", () => {
  it("pins the BLS annual averages it was checked against", () => {
    expect(CPI_U_ANNUAL_AVERAGE[2022]).toBe(292.655);
    expect(CPI_U_ANNUAL_AVERAGE[2024]).toBe(313.689);
    expect(CPI_U_ANNUAL_AVERAGE[2025]).toBe(321.943);
    expect(CPI_U_BASE_YEAR).toBe(2025);
  });

  it("flags only 2025 as a partial-year average", () => {
    expect(Object.keys(CPI_U_PARTIAL_YEARS)).toEqual(["2025"]);
    expect(CPI_U_PARTIAL_YEARS[2025]).toMatch(/11 months/);
  });

  it("rises every year in the table (a typo would usually break this)", () => {
    const years = Object.keys(CPI_U_ANNUAL_AVERAGE).map(Number).sort((a, b) => a - b);
    for (let i = 1; i < years.length; i++) {
      expect(years[i]).toBe(years[i - 1] + 1);
      expect(CPI_U_ANNUAL_AVERAGE[years[i]]).toBeGreaterThan(CPI_U_ANNUAL_AVERAGE[years[i - 1]]);
    }
  });
});

describe("toBaseYearDollars", () => {
  it("deflates an academic year by the CPI-U year it starts in", () => {
    expect(cpiYearForAcademicYear(2022)).toBe(2022);
    // $71,200 in 2022-23 is 71,200 × 321.943 / 292.655 in 2025 dollars.
    expect(toBaseYearDollars(71_200, 2022)).toBeCloseTo(78_325.47, 2);
    expect(Math.round(toBaseYearDollars(71_200, 2022)!)).toBe(78_325);
  });

  it("leaves base-year dollars unchanged", () => {
    expect(toBaseYearDollars(50_000, CPI_U_BASE_YEAR)).toBe(50_000);
  });

  it("supports another base year", () => {
    expect(toBaseYearDollars(10_000, 2022, 2024)).toBeCloseTo((10_000 * 313.689) / 292.655, 6);
  });

  it("refuses years with no published average instead of extrapolating", () => {
    expect(toBaseYearDollars(50_000, 2026)).toBeNull();
    expect(toBaseYearDollars(50_000, 2010)).toBeNull();
    expect(toBaseYearDollars(Number.NaN, 2022)).toBeNull();
  });
});
