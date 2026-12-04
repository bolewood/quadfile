// CPI-U annual averages for the hub's inflation-adjusted cost chart (PRD 041).
//
// Series: CUUR0000SA0, Consumer Price Index for All Urban Consumers (CPI-U),
// all items, U.S. city average, not seasonally adjusted, 1982-84 = 100.
// Source: U.S. Bureau of Labor Statistics, "Summary of annual and semi-annual
// indexes", https://www.bls.gov/regions/mid-atlantic/data/consumerpriceindexannualandsemiannual_table.htm
// Checked 2026-12-04 against https://data.bls.gov/timeseries/CUUR0000SA0
// (data extracted 2026-12-04) and FRED CPIAUCNS (last updated 2026-11-10).
//
// 2025 caveat: BLS published no October 2025 index (2025 lapse in
// appropriations; special notice of 2026-01-14), so the 2025 annual average is
// the mean of the 11 published months. BLS prints it as the annual average.
//
// To add a year: append the BLS annual average once January's release
// publishes it, and move CPI_U_BASE_YEAR forward only if the page should
// restate every adjusted figure in the newer year's dollars.

export const CPI_U_SERIES_ID = "CUUR0000SA0";
export const CPI_U_SOURCE_URL =
  "https://www.bls.gov/regions/mid-atlantic/data/consumerpriceindexannualandsemiannual_table.htm";

export const CPI_U_ANNUAL_AVERAGE: Readonly<Record<number, number>> = {
  2015: 237.017,
  2016: 240.007,
  2017: 245.12,
  2018: 251.107,
  2019: 255.657,
  2020: 258.811,
  2021: 270.97,
  2022: 292.655,
  2023: 304.702,
  2024: 313.689,
  2025: 321.943,
};

/** Years whose BLS annual average does not cover twelve months, and why. */
export const CPI_U_PARTIAL_YEARS: Readonly<Record<number, string>> = {
  2025: "the 2025 average covers 11 months because BLS did not publish an October 2025 index",
};

/** Adjusted figures are stated in this year's dollars. */
export const CPI_U_BASE_YEAR = 2025;

/**
 * Which CPI-U year deflates an academic year: the calendar year the academic
 * year starts in (2024-25 uses the 2024 annual average). Stated on the page.
 */
export function cpiYearForAcademicYear(yearStart: number): number {
  return yearStart;
}

/**
 * Nominal dollars for an academic year, restated in base-year dollars. Null
 * when the table has no CPI-U average for that year: never extrapolated.
 */
export function toBaseYearDollars(
  nominal: number,
  yearStart: number,
  baseYear: number = CPI_U_BASE_YEAR,
): number | null {
  const from = CPI_U_ANNUAL_AVERAGE[cpiYearForAcademicYear(yearStart)];
  const to = CPI_U_ANNUAL_AVERAGE[baseYear];
  if (from == null || to == null || !Number.isFinite(nominal)) return null;
  return (nominal * to) / from;
}
