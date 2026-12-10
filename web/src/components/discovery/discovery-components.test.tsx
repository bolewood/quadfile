import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FILTERS, DEFAULT_WEIGHTS, rankSchools } from "@/lib/discovery-ranker";
import type { DiscoveryWeights, MajorConcept } from "@/lib/discovery-types";
import { makeSchool } from "@/lib/__tests__/discovery-test-school";

vi.mock("next/navigation", () => ({
  usePathname: () => "/browse",
  useRouter: () => ({ push: () => {}, prefetch: () => {} }),
}));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));

const { DiscoveryStudio } = await import("./DiscoveryStudio");
const { ResultCard } = await import("./ResultCard");
const { ResultsTable } = await import("./ResultsTable");
const { ShortlistBriefing } = await import("./ShortlistBriefing");
const { FilterPanel } = await import("./FilterPanel");
const { PriorityPanel } = await import("./PriorityPanel");

const CONCEPTS: MajorConcept[] = [
  { id: "nursing", label: "Nursing (BSN)", cips: [], prefixes: [] },
  { id: "computer_science", label: "Computer science", cips: [], prefixes: [] },
];

function studioHtml() {
  return renderToStaticMarkup(
    <DiscoveryStudio coreUrl="/data/discovery/v1/schools-core.x.json" extendedUrl="/data/discovery/v1/schools-extended.y.json" concepts={CONCEPTS} coreCount={1608} />,
  );
}

describe("/browse Discovery studio (server render)", () => {
  const html = studioHtml();

  it("renders the hero, the A–Z and methodology links, and one h1", () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('href="/schools"');
    expect(html).toContain("Open the A–Z directory →");
    expect(html).toContain('href="/methodology/discovery"');
  });

  it("offers five goal presets plus Start blank and I already have a list", () => {
    expect(html.match(/class="dsc-starter"/g)).toHaveLength(5);
    expect(html).toContain("Start blank");
    expect(html).toContain("I already have a list");
    expect(html).not.toMatch(/aria-pressed="true"[^>]*class="dsc-starter"|class="dsc-starter"[^>]*aria-pressed="true"/);
  });

  it("is one full-width column: a journey strip, goals, guided setup and results, with no sidebar", () => {
    expect(html).not.toMatch(/dsc-layout|dsc-controls/);
    expect(html).toMatch(/<ol class="dsc-journey" aria-label="How it works">/);
    expect(html.match(/class="dsc-journey__step"/g)).toHaveLength(3);
    expect(html).toContain('id="dsc-wizard-heading"');
    expect(html).toContain("All filters (Pro view)");
    expect(html).toContain('id="dsc-recipe-heading"');
    // The drawer is mounted only while open.
    expect(html).not.toContain('class="dsc-pro"');
  });

  it("opens the guided setup on step 1 with the major, communities and AI topics together", () => {
    expect(html).toMatch(/aria-current="step"[^>]*>.*Major &amp; community/);
    expect(html).toContain("Search majors");
    expect(html).toContain(
      "Federal records report groups separately, not combined, and do not track religious or LGBTQ+ identity.",
    );
    expect(html).toContain("Outside topics for your AI research");
    expect(html).toContain("Jewish campus life");
    // Group weights appear only once a group is picked: never a disabled orphan.
    expect(html).not.toContain("Graduation rate for these groups");
    expect(html).not.toMatch(/<fieldset[^>]*disabled/);
  });
});

describe("Pro drawer panels", () => {
  const filtersHtml = renderToStaticMarkup(
    <FilterPanel
      filters={{ ...DEFAULT_FILTERS, majors: ["nursing"] }}
      onChange={() => {}}
      selectivity="balanced"
      onSelectivity={() => {}}
      excludeSpecialty
      onExcludeSpecialty={() => {}}
      concepts={CONCEPTS}
      extendedStatus="idle"
      majorDepth="off"
      onMajorDepth={() => {}}
    />,
  );
  const prioritiesHtml = renderToStaticMarkup(<PriorityPanel weights={DEFAULT_WEIGHTS} askForGroups={false} onChange={() => {}} />);

  it("uses native fieldset/legend radios for Off/Nice/High", () => {
    expect(prioritiesHtml).toMatch(/<fieldset[^>]*class="dsc-fieldset"/);
    expect(prioritiesHtml).toMatch(/<legend class="dsc-legend">Overall graduation rate<\/legend>/);
    expect(prioritiesHtml).toMatch(/type="radio"[^>]*value="high"/);
    expect(prioritiesHtml).not.toMatch(/Major depth/);
  });

  it("puts Major depth right under the chosen major, and defaults the universe toggle on", () => {
    const major = filtersHtml.indexOf("Intended major");
    const depth = filtersHtml.indexOf("Major depth: many degrees in my major");
    expect(major).toBeGreaterThan(0);
    expect(depth).toBeGreaterThan(major);
    expect(depth).toBeLessThan(filtersHtml.indexOf("Very selective schools"));
    expect(filtersHtml).toContain("They never change the order.");
    expect(filtersHtml).toMatch(/<input type="checkbox" checked=""\/><span>Exclude specialty, online-only &amp; tiny/);
    expect(filtersHtml).toContain("Small city or town");
    expect(filtersHtml).not.toMatch(/\(Census\)|\(NCES\)/);
  });

});

describe("/browse Discovery studio (server render), results", () => {
  const html = studioHtml();

  it("has a single polite live summary, a privacy note, and no lowest-acceptance default", () => {
    expect(html.match(/class="dsc-summary nums" aria-live="polite"/g)).toHaveLength(1);
    expect(html).toContain("Your choices stay in this tab.");
    expect(html).not.toMatch(/Lowest acceptance/i);
    expect(html).not.toMatch(/\b(LOCALE|STUFACR|C21BASIC|GRTYPE|SISCAT)\b/);
  });
});

describe("result card", () => {
  const weights: DiscoveryWeights = { ...DEFAULT_WEIGHTS, overallGrad: "high", earnings: "nice" };
  const school = makeSchool(42, {
    name: "Example College",
    admit: { rate_pct: 14.84, source: "CDS 2025-26", open_admission: false },
    pct: { overall_grad: 912, earnings: 455 },
    faculty: { total: 300, black_pct: 7, hispanic_pct: 9, asian_pct: 11, intl_pct: 2, medical: "bundled", medical_share_pct: 36.8 },
  });
  const [ranked] = rankSchools([school], DEFAULT_FILTERS, weights, "balanced");
  const html = renderToStaticMarkup(
    <ResultCard
      ranked={ranked}
      weights={weights}
      filters={DEFAULT_FILTERS}
      concepts={CONCEPTS}
      ordered
      referenceCount={1608}
      pinned={false}
      pinDisabled={false}
      onTogglePin={() => {}}
      onOpenSchool={() => {}}
    />,
  );

  it("shows a position and the admit rate, never a score", () => {
    expect(html).toContain('<span class="sr-only">Number </span>1');
    expect(html).toContain("14.8%");
    expect(html).toContain("Common Data Set 2025-26");
    expect(html).not.toMatch(/score/i);
    // The weighted average (912*2 + 455) / 3 = 759.67 must not leak anywhere.
    expect(html).not.toMatch(/759|76\.0|75\.9/);
  });

  it("links the school page and offers + Add to shortlist, naming the school for screen readers", () => {
    expect(html).toContain('href="/schools/school-42"');
    expect(html).toMatch(/<button type="button" class="dsc-pin dsc-pin--card" aria-pressed="false">/);
    expect(html).toContain('<span aria-hidden="true">+ </span>Add to shortlist<span class="sr-only">: Example College</span>');
    expect(html).not.toMatch(/>Pin</);
  });

  it("keeps faculty share inside the ordering drawer only", () => {
    const drawerStart = html.indexOf('<details class="dsc-drawer">');
    expect(drawerStart).toBeGreaterThan(0);
    expect(html.slice(0, drawerStart)).not.toMatch(/faculty/i);
    const drawer = html.slice(drawerStart);
    expect(drawer).toContain("How your list is ordered");
    expect(drawer).toContain("91st percentile");
    expect(drawer).toContain("Includes medical school faculty (37% of the federal total)");
  });
});

describe("table view", () => {
  const schools = [1, 2, 3].map((i) => makeSchool(i, { pct: { overall_grad: 1000 - i * 100 } }));
  const weights = { ...DEFAULT_WEIGHTS, overallGrad: "high" as const };
  const rows = rankSchools(schools, DEFAULT_FILTERS, weights, "balanced");

  it("is a semantic table with aria-sort on one column, in priority order", () => {
    const html = renderToStaticMarkup(
      <ResultsTable rows={rows} weights={weights} filters={DEFAULT_FILTERS} concepts={CONCEPTS} ordered sort={{ key: "rank", dir: "asc" }} onSort={() => {}} bracket="avg" pins={[]} pinsFull={false} onTogglePin={() => {}} onOpenSchool={() => {}} />,
    );
    expect(html.match(/aria-sort=/g)).toHaveLength(1);
    expect(html).toMatch(/<th scope="col" class="dsc-stick dsc-stick--rank" aria-sort="ascending"><button[^>]*>#/);
    expect(html).toContain("SAT 25–75 (CDS)");
    // Overall graduation is a fixed column, so the priority does not add a duplicate.
    expect(html.match(/Overall 6-yr grad/g)).toHaveLength(1);
    expect(html).not.toContain("Overall 6-year graduation rate");
    expect(html.indexOf("School 1")).toBeLessThan(html.indexOf("School 3"));
  });

  it("falls back to A–Z, not admit rate, when no priority is on", () => {
    const az = rankSchools(schools, DEFAULT_FILTERS, DEFAULT_WEIGHTS, "balanced");
    const html = renderToStaticMarkup(
      <ResultsTable rows={az} weights={DEFAULT_WEIGHTS} filters={DEFAULT_FILTERS} concepts={CONCEPTS} ordered={false} sort={{ key: "name", dir: "asc" }} onSort={() => {}} bracket="avg" pins={[]} pinsFull={false} onTogglePin={() => {}} onOpenSchool={() => {}} />,
    );
    expect(html).toMatch(/aria-sort="ascending"><button[^>]*>School/);
  });
});

describe("shortlist briefing", () => {
  const small = makeSchool(7, {
    slug: "small-college",
    name: "Small College",
    grad: { overall: { n: 43, rate: 88, years: 3 }, black: null, hispanic: null, pell: null, intl: null, asian: null },
  });
  const noPage = makeSchool(8, { slug: null, name: "No Page College" });
  const html = renderToStaticMarkup(
    <ShortlistBriefing
      entries={[
        { key: "small-college", school: small },
        { key: "unitid:8", school: noPage },
      ]}
      slugs={["small-college"]}
      status="ready"
      onRetry={() => {}}
      notes=""
      onNotesChange={() => {}}
      onRemove={() => {}}
      weights={DEFAULT_WEIGHTS}
      checklist={[]}
      onBack={() => {}}
      onSchoolsChange={() => {}}
    />,
  );

  it("renders the actions, the back link and the AI Prompt Studio (closed) with its local notes box", () => {
    for (const label of ["Build custom AI prompt", "Print or save PDF", "Download CSV", "Copy shareable link", "← Back to Discovery"]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain("Copy data + prompt for your AI");
    expect(html).toMatch(/aria-expanded="false" aria-controls="[^"]+">Build custom AI prompt/);
    expect(html).toMatch(/<section id="[^"]+" class="dsc-ai"[^>]*hidden=""/);
    expect(html).toContain("Personal notes for your AI (never sent to Quadfile)");
    expect(html).toMatch(/<textarea/);
  });

  it("offers four output styles with the visual deck checked, three research topics, a preview and launchers", () => {
    expect(html.match(/class="dsc-ai__style"/g)).toHaveLength(4);
    expect(html).toMatch(/value="deck" checked=""|checked="" value="deck"|value="deck"[^>]*checked/);
    for (const t of ["Jewish campus life", "LGBTQ+ campus life", "Campus vibe &amp; student experience"]) expect(html).toContain(t);
    expect(html).toContain("Preview prompt before copying");
    expect(html).toContain("Copy personalized prompt &amp; data");
    for (const href of ["https://claude.ai/new", "https://chatgpt.com/", "https://gemini.google.com/app"]) {
      expect(html).toContain(`<a href="${href}" target="_blank" rel="noopener noreferrer">`);
    }
    expect(html).toContain("(opens in new tab)");
  });

  it("orders rows with ↑ ↓ and Make #1, and names #1 as the comparison anchor", () => {
    expect(html).toContain('aria-label="Move Small College up" disabled=""');
    expect(html).toContain('aria-label="Move No Page College down" disabled=""');
    expect(html).toContain("Make #1<span class=\"sr-only\"> for side-by-side comparison: No Page College</span>");
    // Row 1 is the anchor and has no Make #1.
    expect(html).not.toContain("side-by-side comparison: Small College");
    expect(html).toMatch(/data-testid="dsc-anchor-note">Charts and headlines below compare every school against <strong>#1 \(Small College\)<\/strong>/);
  });

  it("shows raw figures with small-group wording, in shortlist order, with no score", () => {
    expect(html).toContain("88% of 43 students; small group");
    expect(html.indexOf("Small College")).toBeLessThan(html.indexOf("No Page College"));
    // The Compare dossier below has its own SAT score columns, and the prompt
    // preview forbids scores by name; the briefing table itself carries no score.
    const start = html.indexOf('aria-labelledby="dsc-brief-fed"');
    const briefing = html.slice(start, html.indexOf('class="dsc-briefing__cds"'));
    expect(start).toBeGreaterThan(0);
    expect(briefing).not.toMatch(/\bscore\b|percentile/i);
    expect(html).toContain("What the numbers don’t show");
    expect(html).toContain("Questions for a campus visit");
  });

  it("says which pins cannot travel in the share link", () => {
    expect(html).toContain(
      "1 school on your list doesn’t have a Quadfile page yet, so the shareable link includes the other 1; the CSV and the AI copy still include it.",
    );
    // …and it can still be removed here, since the comparison below can't show it.
    expect(html).toContain('Remove<span class="sr-only"> No Page College from your shortlist</span>');
  });

  it("uses plain web attribution, not CSV column names, with a real license link", () => {
    expect(html).not.toMatch(/admit_rate_pct|admit_rate_source|cds_\*/);
    expect(html).toContain('<a href="https://creativecommons.org/licenses/by/4.0/"');
    expect(html).toContain("U.S. Department of Education records (IPEDS and the College Scorecard)");
  });

  it("prints non-empty notes and says the briefing requests Common Data Set reports", () => {
    expect(html).not.toContain("dsc-notes-print");
    const withNotes = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[{ key: "small-college", school: small }]}
        slugs={["small-college"]}
        status="ready"
        onRetry={() => {}}
        weights={DEFAULT_WEIGHTS}
        checklist={[]}
        notes={"  Visit in April  "}
        onNotesChange={() => {}}
        onRemove={() => {}}
        onBack={() => {}}
        onSchoolsChange={() => {}}
      />,
    );
    expect(withNotes).toMatch(/class="dsc-notes-print"[^>]*>.*Visit in April<\/p>/);
    expect(withNotes).toContain("Opening this briefing asks Quadfile for these schools’ Common Data Set reports");
  });

  it("hands slugs to the existing Compare dossier, which renders as the comparison and steps its heading down", () => {
    expect(html).toContain('data-testid="comparison-dossier"');
    expect(html.match(/<h1/g)).toHaveLength(1);
    // As-entered order: the dossier's sort is not applied until the family picks one.
    expect(html).toContain('data-testid="browser-selected-schools-bar"');
  });
});

describe("Discovery privacy contract (source scan)", () => {
  const dir = join(process.cwd(), "src/components/discovery");
  const files = readdirSync(dir).filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"));
  const sources = files.map((f) => [f, readFileSync(join(dir, f), "utf8")] as const);

  it("sends analytics only through the coarse discovery helpers", () => {
    for (const [file, src] of sources) {
      expect(src, file).not.toMatch(/trackEvent\(|trackSchoolSearchSelected|trackSourceOpened|@vercel\/analytics/);
      for (const m of src.matchAll(/trackDiscovery\(\s*"([a-z_]+)"\s*,\s*([^)]*\))/g)) {
        expect(["discovery_priority_changed", "discovery_pin_action", "discovery_copy_prompt", "discovery_csv_download", "discovery_school_opened"]).toContain(m[1]);
        expect(m[2], `${file}: ${m[0]}`).not.toMatch(/slug|unitid|school_id|preset|group|major|name/i);
      }
    }
  });

  it("never logs a starter id and never writes anything but school slugs to the URL", () => {
    const all = sources.map(([, s]) => s).join("\n");
    expect(all).not.toMatch(/discovery_starter/);
    for (const m of all.matchAll(/history\.(?:push|replace)State\([^)]*\)/g)) {
      expect(m[0]).toMatch(/^history\.(push|replace)State\(null, "", (briefingPath\(\w+\)|"\/browse"\))$/);
    }
  });

  it("never sends the priority counter from a preset or Start blank (the count would identify the starter)", () => {
    const studio = sources.find(([f]) => f === "DiscoveryStudio.tsx")![1];
    for (const fn of ["applyPreset", "startBlank"]) {
      const body = studio.slice(studio.indexOf(`function ${fn}(`), studio.indexOf("\n  }\n", studio.indexOf(`function ${fn}(`)));
      expect(body.length, fn).toBeGreaterThan(20);
      expect(body, fn).not.toMatch(/trackDiscovery|update\(/);
    }
    // One call site, inside update() (the manual-edit path), not an effect that
    // also fires when a preset changes the count.
    expect(studio.match(/"discovery_priority_changed"/g)).toHaveLength(1);
    const start = studio.indexOf("const update = ");
    const end = studio.indexOf("\n  };", start);
    const at = studio.indexOf("\"discovery_priority_changed\"");
    expect(start).toBeGreaterThan(0);
    expect(at > start && at < end).toBe(true);
  });

  it("does not reuse the header school search, which emits school ids", () => {
    const all = sources.map(([, s]) => s).join("\n");
    expect(all).not.toMatch(/HeaderSchoolSearch|SchoolSearch"/);
  });
});
