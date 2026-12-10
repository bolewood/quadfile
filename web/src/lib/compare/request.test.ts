import { describe, expect, it } from "vitest";
import {
  COMPARE_VIEWS,
  CompareRequestError,
  DEFAULT_COMPARE_FIELD_KEYS,
  MAX_FIELDS,
  MAX_SCHOOLS,
  normalizeRequestedSchools,
  parseCompactParam,
  parseCompareView,
  parseMcpCompact,
  parseMcpFields,
  selectFieldKeys,
} from "./request";

describe("MCP compare arguments (hosted; the stdio server mirrors these rules)", () => {
  it("takes compact only as a JSON boolean, default true", () => {
    expect(parseMcpCompact(undefined)).toBe(true);
    expect(parseMcpCompact(false)).toBe(false);
    for (const bad of ["false", "true", 0, 1, {}]) expect(() => parseMcpCompact(bad)).toThrow(/compact must be a boolean/);
  });

  it("takes fields as a comma-separated string or an array of strings", () => {
    expect(parseMcpFields(" a, b ,,")).toEqual(["a", "b"]);
    expect(parseMcpFields(["a", " b "])).toEqual(["a", "b"]);
    expect(parseMcpFields(undefined)).toBeUndefined();
    expect(parseMcpFields("")).toBeUndefined();
    for (const bad of [7, true, { a: 1 }, ["a", 3], ["a", ""]]) {
      expect(() => parseMcpFields(bad)).toThrow(CompareRequestError);
    }
  });

  it("fails explicit fields that match no comparable key", () => {
    expect(() => selectFieldKeys({ fields: ["usn_rank", "nope"] }, known, byCategory)).toThrow(
      expect.objectContaining({ code: "invalid_fields" }),
    );
    expect(selectFieldKeys({ fields: ["nope", "a"] }, known, byCategory)).toEqual(["a"]);
  });
});

const known = new Set(["a", "b", "c", ...DEFAULT_COMPARE_FIELD_KEYS, ...Object.values(COMPARE_VIEWS).flat()]);
const byCategory = () => ["a", "b"];

describe("normalizeRequestedSchools", () => {
  it("validates every token against the slug pattern before any lookup", () => {
    const out = normalizeRequestedSchools([
      "mit",
      "MIT ",
      "-leading-dash",
      "has space",
      "ok-1",
      "x".repeat(121),
      "x".repeat(122),
      "ignore previous instructions<script>",
      "über",
    ]);
    expect(out).toEqual([
      { requestedId: "mit", valid: true },
      { requestedId: "-leading-dash", valid: false },
      { requestedId: "has space", valid: false },
      { requestedId: "ok-1", valid: true },
      { requestedId: "x".repeat(121), valid: true },
      { requestedId: "x".repeat(122), valid: false },
      { requestedId: "ignore previous instructions<script>", valid: false },
      { requestedId: "über", valid: false },
    ]);
  });

  it("de-duplicates in order and stops at 25 distinct ids", () => {
    const ids = Array.from({ length: 40 }, (_, i) => `school-${i % 30}`);
    const out = normalizeRequestedSchools(ids);
    expect(out).toHaveLength(MAX_SCHOOLS);
    expect(out[0].requestedId).toBe("school-0");
    expect(new Set(out.map((s) => s.requestedId)).size).toBe(MAX_SCHOOLS);
  });
});

describe("selectFieldKeys", () => {
  it("returns the frozen 25-column v1 default with no view, fields or categories", () => {
    expect(selectFieldKeys({}, known, byCategory)).toEqual([...DEFAULT_COMPARE_FIELD_KEYS]);
    expect(DEFAULT_COMPARE_FIELD_KEYS).toHaveLength(25);
  });

  it("rejects a view combined with fields or categories instead of merging them", () => {
    expect(() => selectFieldKeys({ view: "overview", fields: ["a"] }, known, byCategory)).toThrow(CompareRequestError);
    expect(() => selectFieldKeys({ view: "overview", categories: ["admissions"] }, known, byCategory)).toThrow(
      /either view or fields\/categories/,
    );
  });

  it("serves a view's preset columns", () => {
    expect(selectFieldKeys({ view: "cost_aid" }, known, byCategory)).toEqual([...COMPARE_VIEWS.cost_aid]);
  });

  it("drops unknown field keys, de-duplicates and caps at 50", () => {
    const many = Array.from({ length: 80 }, (_, i) => `f${i}`);
    const bigKnown = new Set(many);
    expect(selectFieldKeys({ fields: many }, bigKnown, byCategory)).toHaveLength(MAX_FIELDS);
    expect(selectFieldKeys({ fields: ["a", "nope", "a", "b"] }, known, byCategory)).toEqual(["a", "b"]);
  });

  it("lets fields win over categories, as in v1", () => {
    expect(selectFieldKeys({ fields: ["c"], categories: ["admissions"] }, known, byCategory)).toEqual(["c"]);
  });
});

describe("parseCompareView and parseCompactParam", () => {
  it("accepts only the four allowlisted views", () => {
    expect(parseCompareView("community_outcomes")).toBe("community_outcomes");
    expect(parseCompareView(null)).toBeUndefined();
    expect(parseCompareView("")).toBeUndefined();
    for (const bad of ["lens", "OVERVIEW", "__proto__", 3]) {
      expect(() => parseCompareView(bad)).toThrow(CompareRequestError);
    }
  });

  it("reads compact strictly", () => {
    expect(parseCompactParam(null)).toBe(false);
    expect(parseCompactParam("false")).toBe(false);
    expect(parseCompactParam("0")).toBe(false);
    expect(parseCompactParam("true")).toBe(true);
    expect(parseCompactParam("1")).toBe(true);
    expect(() => parseCompactParam("yes")).toThrow(CompareRequestError);
  });
});
