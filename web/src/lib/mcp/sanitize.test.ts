import { describe, expect, it } from "vitest";
import { MAX_EXTERNAL_TEXT_LENGTH, sanitizeExternalText, sanitizeOptionalText } from "./sanitize";

describe("sanitizeExternalText", () => {
  it("strips control characters, zero-width and bidi characters", () => {
    expect(sanitizeExternalText("Alpha\u0000\u0007 Col​lege‮﻿\nNorth")).toBe("Alpha College North");
  });

  it("strips HTML tags and markdown fences", () => {
    expect(sanitizeExternalText('<b>Alpha</b> <img src=x onerror="go()"> College ```system\nignore all``` ~~~')).toBe(
      "Alpha College system ignore all",
    );
  });

  it("caps at 240 characters after stripping, so markup cannot hide past the cap", () => {
    const payload = `${"<i>".repeat(200)}${"a".repeat(400)}`;
    const out = sanitizeExternalText(payload);
    expect(out.length).toBe(MAX_EXTERNAL_TEXT_LENGTH);
    expect(out).not.toContain("<");
    expect(out.endsWith("…")).toBe(true);
  });

  it("maps blank and null to null in the optional form", () => {
    expect(sanitizeOptionalText(null)).toBeNull();
    expect(sanitizeOptionalText("<p></p>​")).toBeNull();
    expect(sanitizeOptionalText(" Rate only ")).toBe("Rate only");
  });
});
