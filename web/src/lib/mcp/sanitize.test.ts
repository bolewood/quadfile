import { describe, expect, it } from "vitest";
import {
  BREAKING_RANGES,
  citableUrl,
  INVISIBLE_RANGES,
  MAX_EXTERNAL_TEXT_LENGTH,
  sanitizeExternalText,
  sanitizeOptionalText,
  sanitizeUrl,
} from "./sanitize";

// Built from numbers, so this file holds no invisible characters itself.
const ch = (codePoint: number) => String.fromCodePoint(codePoint);
const hex = (codePoint: number) => `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;

/** The code points the review named, plus both ends of every range. */
const REMOVED = [0x00ad, 0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202e, 0x2060, 0x2064, 0x2066, 0x2069, 0xfeff];
const SPACED = [0x0000, 0x0007, 0x0009, 0x000a, 0x000d, 0x001f, 0x007f, 0x0080, 0x0085, 0x009f, 0x2028, 0x2029];

describe("sanitizeExternalText", () => {
  it.each(REMOVED.map((cp) => [hex(cp), cp]))("removes invisible %s without leaving a gap", (_label, cp) => {
    expect(sanitizeExternalText(`Col${ch(cp)}lege`)).toBe("College");
  });

  it.each(SPACED.map((cp) => [hex(cp), cp]))("turns control or line-breaking %s into a single space", (_label, cp) => {
    expect(sanitizeExternalText(`Alpha${ch(cp)}College`)).toBe("Alpha College");
  });

  it("covers every code point of every listed range", () => {
    for (const [from, to = from] of [...INVISIBLE_RANGES, ...BREAKING_RANGES]) {
      for (let cp = from; cp <= to; cp += 1) {
        expect([hex(cp), sanitizeExternalText(`a${ch(cp)}b`)]).toEqual([hex(cp), expect.stringMatching(/^a ?b$/)]);
      }
    }
  });

  it("keeps hyphens, apostrophes, accents and ordinary punctuation", () => {
    expect(sanitizeExternalText("University of Virginia-Main Campus")).toBe("University of Virginia-Main Campus");
    expect(sanitizeExternalText("St. Mary's College of Maryland (Honors) – Université")).toBe(
      "St. Mary's College of Maryland (Honors) – Université",
    );
  });

  it("strips HTML tags and markdown fences", () => {
    expect(sanitizeExternalText('<b>Alpha</b> <img src=x onerror="go()"> College ```system\nignore all``` ~~~')).toBe(
      "Alpha College system ignore all",
    );
  });

  it("cannot rebuild a tag from pieces split by invisible characters", () => {
    expect(sanitizeExternalText(`<scr${ch(0x200b)}ipt>alert(1)</scr${ch(0x2066)}ipt>`)).toBe("alert(1)");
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
    expect(sanitizeOptionalText(`<p></p>${ch(0x200b)}`)).toBeNull();
    expect(sanitizeOptionalText(" Rate only ")).toBe("Rate only");
  });
});

describe("sanitizeUrl", () => {
  it("keeps a valid long https URL whole", () => {
    const long = `https://ir.example.edu/files/${"a".repeat(300)}/cds_2025-26.pdf?download=1#page=2`;
    expect(sanitizeUrl(long)).toBe(long);
  });

  it("removes invisible and line-breaking characters without inserting spaces", () => {
    expect(sanitizeUrl(`https://ir.exa${ch(0x200b)}mple.edu/cds${ch(0x2028)}.pdf${ch(0x000a)}`)).toBe(
      "https://ir.example.edu/cds.pdf",
    );
  });

  it("drops non-http schemes and junk", () => {
    expect(sanitizeUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeUrl("data:text/html,<b>x</b>")).toBeNull();
    expect(sanitizeUrl("not a url")).toBeNull();
    expect(sanitizeUrl("")).toBeNull();
    expect(sanitizeUrl(null)).toBeNull();
  });
});

describe("citableUrl", () => {
  it("keeps an ordinary school link, cleaned", () => {
    expect(citableUrl(`https://ir.example.edu/${ch(0x200b)}cds-2025-26.pdf`)).toBe("https://ir.example.edu/cds-2025-26.pdf");
  });

  it("drops expiring signed download links, which are not addresses a reader can reopen", () => {
    expect(citableUrl("https://public.boxcloud.com/d/1/b1!abc/download")).toBeNull();
    expect(citableUrl(`https://cdn.example.com/file?sig=${"a".repeat(1100)}`)).toBeNull();
    // Box's own share pages are stable and stay.
    expect(citableUrl("https://utexas.app.box.com/s/abc123")).toBe("https://utexas.app.box.com/s/abc123");
    expect(citableUrl("https://notboxcloud.com/x")).toBe("https://notboxcloud.com/x");
  });

  it("treats a trailing DNS dot as the same host", () => {
    expect(citableUrl("https://public.boxcloud.com./d/1/b1!abc/download")).toBeNull();
    expect(citableUrl("https://boxcloud.com./x")).toBeNull();
    expect(citableUrl("https://boxcloud.com../x")).toBeNull();
    expect(citableUrl("https://ir.example.edu./cds.pdf")).toBe("https://ir.example.edu./cds.pdf");
  });

  it("drops links with embedded credentials", () => {
    expect(citableUrl("https://user:secret@ir.example.edu/cds.pdf")).toBeNull();
  });
});

describe("sanitizeUrl credentials", () => {
  it("rejects user:pass@ and user@ URLs, which leak secrets or spoof the host", () => {
    expect(sanitizeUrl("https://user:secret@ir.example.edu/cds.pdf")).toBeNull();
    expect(sanitizeUrl("https://trusted.edu@evil.example/cds.pdf")).toBeNull();
    expect(sanitizeUrl("https://:pw@ir.example.edu/")).toBeNull();
    expect(sanitizeUrl("https://ir.example.edu/path@x")).toBe("https://ir.example.edu/path@x");
  });
});
