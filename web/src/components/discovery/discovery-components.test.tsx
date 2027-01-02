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
const { AdoptedStatus, SharedListBanner } = await import("./SharedListBanner");
const { FilterPanel } = await import("./FilterPanel");
const { PriorityPanel } = await import("./PriorityPanel");
const { RecipeBar } = await import("./RecipeBar");
const { GuidedWizard } = await import("./GuidedWizard");
const { ShortlistTray } = await import("./ShortlistTray");
const { ResearchWorkbench } = await import("./ResearchWorkbench");
const { blankSettings, moveAnnouncement } = await import("@/lib/discovery-ui");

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

  it("renders the Hybrid welcome doorway, A–Z and methodology links, and one h1", () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain("What matters <em>to you</em>?");
    expect(html).toContain("Help me get started");
    expect(html).toContain("Explore on my own");
    expect(html).toContain('href="/schools"');
    expect(html).toContain("Open the A–Z directory →");
    expect(html).toContain('href="/methodology/discovery"');
  });

  it("offers five illustrated first-person example searches plus I already have a list without stacking results", () => {
    expect(html.match(/class="dsc-starter"/g)).toHaveLength(5);
    expect(html.match(/class="dsc-starter__art"/g)).toHaveLength(5);
    expect(html).toContain("I already have a list");
    expect(html).not.toMatch(/aria-pressed="true"[^>]*class="dsc-starter"|class="dsc-starter"[^>]*aria-pressed="true"/);
    // Welcome renders cleanly without stacking the live workbench, Your search strip, or results below it.
    expect(html).not.toContain('id="dsc-workbench"');
    expect(html).not.toContain('id="dsc-results-heading"');
    expect(html).not.toContain('class="dsc-pro"');
    expect(html).toContain("Your requirements, preferences, optional community selections, and notes stay in this browser tab.");
  });
});

describe("guided setup (standalone 3 steps)", () => {
  const wizard = (step: number, customWeights?: Partial<DiscoveryWeights>) =>
    renderToStaticMarkup(
      <GuidedWizard
        step={step}
        onStep={() => {}}
        onDone={() => {}}
        onBackToWelcome={() => {}}
        onOpenPro={() => {}}
        proButtonRef={{ current: null }}
        matchCount={1608}
        loading={false}
        settings={{
          ...blankSettings(),
          weights: { ...DEFAULT_WEIGHTS, ...(customWeights ?? {}) },
        }}
        update={() => {}}
        concepts={CONCEPTS}
        askForGroups={false}
        checklist={[]}
        onChecklist={() => {}}
        excludeSpecialty
        onExcludeSpecialty={() => {}}
      />,
    );

  it("opens Step 1 (What do you already know?) with live match count, Skip ahead, and major requirement", () => {
    const html = wizard(0);
    expect(html).toMatch(/aria-current="step"[^>]*>.*What do you already know\?/);
    expect(html).toContain("1,608 matching colleges");
    expect(html).toContain("All search options");
    expect(html).toMatch(/<label for="[^"]+" class="dsc-legend">Intended major<\/label>/);
    expect(html).toContain('placeholder="Search majors, e.g. nursing"');
    expect(html.match(/Search majors/g)).toHaveLength(1);
    expect(html).toContain("Skip ahead");
    expect(html).toContain("Next: What matters most to you?");
    expect(html).toMatch(/<h2 class="dsc-wizard__steptitle" tabindex="-1">Step 1 of 3: What do you already know\?<\/h2>/);
  });

  it("keeps family income optional and contextual in Step 2, and isolates privacy/AI in Step 3", () => {
    const step2Default = wizard(1);
    expect(step2Default).toContain("Using overall average net price.");
    expect(step2Default).toContain("Choose a family income range (optional)");
    expect(step2Default).not.toContain("$0–48k");

    const step2NetPrice = wizard(1, { netPrice: "high" });
    expect(step2NetPrice).toContain("$0–48k");
    expect(step2NetPrice).toContain("Family income range (optional — stays in this browser tab)");
    expect(step2NetPrice).toContain("Remove the selectivity limit");

    const step3 = wizard(2);
    expect(step3).toContain("Stays strictly in this browser tab.");
    expect(step3).toContain("Federal records report groups separately, not combined, and do not track religious or LGBTQ+ identity.");
    expect(step3).toContain("Outside topics for a later AI prompt (optional · does not filter or reorder)");
    expect(step3).toContain("Jewish campus life");
    expect(step3).not.toContain("Graduation rate for these groups");
    expect(step3).not.toMatch(/<fieldset[^>]*disabled/);
    expect(step3).toContain("See 1,608 matching colleges");
  });
});

describe("ResearchWorkbench and All search options panels", () => {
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
  const wbHtml = renderToStaticMarkup(
    <ResearchWorkbench
      mobileOpen={false}
      settings={blankSettings()}
      update={() => {}}
      concepts={CONCEPTS}
      askForGroups={false}
      excludeSpecialty
      onOpenAll={() => {}}
      proButtonRef={{ current: null }}
    />,
  );

  it("renders two clear lanes (Must have | What matters most) with contextual income in ResearchWorkbench", () => {
    expect(wbHtml).toContain("Must have");
    expect(wbHtml).toContain("What matters most");
    expect(wbHtml).toContain("Cost uses overall average net price.");
    expect(wbHtml).toContain("Optional student community outcomes (private in tab)");
    expect(wbHtml).not.toContain("$0–48k");
  });

  it("uses native fieldset/legend radios for Off / Nice to have / Very important", () => {
    expect(prioritiesHtml).toContain("What matters most");
    expect(prioritiesHtml).toMatch(/<fieldset[^>]*class="dsc-fieldset"/);
    expect(prioritiesHtml).toMatch(/<legend class="dsc-legend">Overall graduation rate<\/legend>/);
    expect(prioritiesHtml).toMatch(/type="radio"[^>]*value="high"/);
    expect(prioritiesHtml).toContain("Very important");
    expect(prioritiesHtml).toContain("Nice to have");
    expect(prioritiesHtml).not.toMatch(/Major depth/);
  });

  it("puts Major depth right under the chosen major, and defaults the universe toggle on", () => {
    expect(filtersHtml).toContain("Must have");
    const major = filtersHtml.indexOf("Intended major");
    const depth = filtersHtml.indexOf("Major depth: many degrees in my major");
    expect(major).toBeGreaterThan(0);
    expect(depth).toBeGreaterThan(major);
    expect(depth).toBeLessThan(filtersHtml.indexOf("Very selective schools"));
    expect(filtersHtml).toContain("Only colleges meeting these appear in results.");
    expect(filtersHtml).toMatch(/<input type="checkbox" checked=""\/><span>Exclude specialty, online-only &amp; tiny/);
    expect(filtersHtml).toContain("Small city or town");
    expect(filtersHtml).toContain('href="/scholarships"');
    expect(filtersHtml).not.toMatch(/\(Census\)|\(NCES\)/);
  });
});

describe("ResultCard and ShortlistTray", () => {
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
    expect(html).not.toMatch(/759|76\.0|75\.9/);
  });

  it("renders Save button naming the school and 'How it fits your search' with role badges", () => {
    expect(html).toContain('href="/schools/school-42"');
    expect(html).toMatch(/<button type="button" class="dsc-pin dsc-pin--card" aria-pressed="false">/);
    expect(html).toContain('<span aria-hidden="true">+ </span>Save<span class="sr-only">: Example College</span>');
    expect(html).toContain("How it fits your search");
    expect(html).toContain("Very important");
    expect(html).toContain("Nice to have");
    expect(html).not.toContain("Why it’s on your list");
    expect(html).not.toContain("Why it surfaced");
  });

  it("associates the two-or-more-races note directly inside the demographic metric even when suppressed", () => {
    const olinLike = makeSchool(43, {
      name: "Olin Example",
      majors: { computer_science: [29, 0, 500] },
      enrollment: { black: 20, hispanic: null, pell: null, intl: null, asian: null, two_or_more: 31, pell_pct: null },
      grad: {
        overall: { n: 80, rate: 89, years: 3 },
        black: { n: 12, rate: null, years: 3, rest_n: 68, gap: null, gap_status: "too_few" },
        hispanic: null,
        pell: null,
        intl: null,
        asian: null,
      },
    });
    const wGroups: DiscoveryWeights = { ...DEFAULT_WEIGHTS, groups: ["black"], outcomes: "nice" };
    const fMajor = { ...DEFAULT_FILTERS, majors: ["computer_science"] };
    const [olinRanked] = rankSchools([olinLike], fMajor, wGroups, "balanced");
    const olinHtml = renderToStaticMarkup(
      <ResultCard
        ranked={olinRanked}
        weights={wGroups}
        filters={fMajor}
        concepts={CONCEPTS}
        ordered
        referenceCount={1608}
        pinned={false}
        pinDisabled={false}
        onTogglePin={() => {}}
        onOpenSchool={() => {}}
      />,
    );
    const demoIdx = olinHtml.indexOf("Fewer than 30 students in the reporting period");
    const noteIdx = olinHtml.indexOf("31 students report two or more races; federal records count them separately.");
    const majorIdx = olinHtml.indexOf("Computer science bachelor’s degrees");
    expect(demoIdx).toBeGreaterThan(0);
    expect(noteIdx).toBeGreaterThan(demoIdx);
    expect(majorIdx).toBeGreaterThan(noteIdx);
    expect(olinHtml).not.toContain("dsc-why__foot");
  });

  it("keeps faculty share inside the ordering drawer only", () => {
    const drawerStart = html.indexOf('<details class="dsc-drawer">');
    expect(drawerStart).toBeGreaterThan(0);
    expect(html.slice(0, drawerStart)).not.toMatch(/faculty/i);
    const drawer = html.slice(drawerStart);
    expect(drawer).toContain("How this result is ordered");
    expect(drawer).toContain("91st percentile");
    expect(drawer).toContain("Includes medical school faculty (37% of the federal total)");
  });

  it("defaults ShortlistTray collapsed without claiming 3–10 makes a balanced list", () => {
    const trayHtml = renderToStaticMarkup(
      <ShortlistTray
        items={[
          { key: "duke", name: "Duke University" },
          { key: "emory", name: "Emory University" },
        ]}
        onUnpin={() => {}}
        onOpen={() => {}}
        onClear={() => {}}
      />,
    );
    expect(trayHtml).toContain('data-expanded="false"');
    expect(trayHtml).toContain("Saved");
    expect(trayHtml).toContain("Show list ▾");
    expect(trayHtml).toContain("Compare saved colleges");
    expect(trayHtml).not.toContain("balanced list");
    expect(trayHtml).not.toMatch(/3–10/);
  });
});

describe("table view", () => {
  const schools = [1, 2, 3].map((i) => makeSchool(i, { pct: { overall_grad: 1000 - i * 100 } }));
  const weights = { ...DEFAULT_WEIGHTS, overallGrad: "high" as const };
  const rows = rankSchools(schools, DEFAULT_FILTERS, weights, "balanced");

  it("is a semantic table with aria-sort and an accessible in-cell mobile bookmark", () => {
    const html = renderToStaticMarkup(
      <ResultsTable
        rows={rows}
        weights={weights}
        filters={DEFAULT_FILTERS}
        concepts={CONCEPTS}
        ordered
        sort={{ key: "rank", dir: "asc" }}
        onSort={() => {}}
        bracket="avg"
        pins={[]}
        pinsFull={false}
        onTogglePin={() => {}}
        onOpenSchool={() => {}}
      />,
    );
    expect(html.match(/aria-sort=/g)).toHaveLength(1);
    expect(html).toMatch(/<th scope="col" class="dsc-stick dsc-stick--rank" aria-sort="ascending"><button[^>]*>#/);
    expect(html).toContain("SAT 25–75 (CDS)");
    expect(html).toContain('class="dsc-table-bookmark"');
    expect(html).toContain('aria-label="Save college: School 1"');
    expect(html.match(/Overall 6-yr grad/g)).toHaveLength(1);
    expect(html).not.toContain("Overall 6-year graduation rate");
    expect(html.indexOf("School 1")).toBeLessThan(html.indexOf("School 3"));
  });

  it("falls back to A–Z, not admit rate, when no priority is on", () => {
    const az = rankSchools(schools, DEFAULT_FILTERS, DEFAULT_WEIGHTS, "balanced");
    const html = renderToStaticMarkup(
      <ResultsTable
        rows={az}
        weights={DEFAULT_WEIGHTS}
        filters={DEFAULT_FILTERS}
        concepts={CONCEPTS}
        ordered={false}
        sort={{ key: "name", dir: "asc" }}
        onSort={() => {}}
        bracket="avg"
        pins={[]}
        pinsFull={false}
        onTogglePin={() => {}}
        onOpenSchool={() => {}}
      />,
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

  it("says 'your shortlist' for your own list and 'a shared list' for a shared link, heading and caption alike", () => {
    expect(html).toContain("Your shortlist, side by side");
    expect(html).toContain("Figures in your shortlist order.");
    expect(html).toMatch(/<h1[^>]*tabindex="-1"/);
    const sharedSingle = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[{ key: "small-college", school: small }]}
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
        isShared
      />,
    );
    expect(sharedSingle).toContain("Shared list · 1 college");
    expect(sharedSingle).toContain("Small College</h1>");
    expect(sharedSingle).not.toMatch(/side[- ]by[- ]side/i);
    expect(sharedSingle).toContain("Figures in the list’s order.");
    expect(sharedSingle).toContain("this list’s verified figures, in the list’s order,");
    expect(sharedSingle).not.toMatch(/Your shortlist, side by side|your shortlist order|your shortlist’s|in your order/);

    const sharedPair = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[
          { key: "small-college", school: small },
          { key: "bowdoin", school: { ...small, unitid: 161004, slug: "bowdoin", name: "Bowdoin College" } },
        ]}
        slugs={["small-college", "bowdoin"]}
        status="ready"
        onRetry={() => {}}
        notes=""
        onNotesChange={() => {}}
        onRemove={() => {}}
        weights={DEFAULT_WEIGHTS}
        checklist={[]}
        onBack={() => {}}
        onSchoolsChange={() => {}}
        isShared
      />,
    );
    expect(sharedPair).toContain("Shared list · 2 colleges");
    expect(sharedPair).toContain("A shared list, side by side");
    expect(sharedPair).not.toMatch(/Your shortlist, side by side|your shortlist order|your shortlist’s|in your order/);
  });

  it("names what the shared-list banner replaces, and offers Undo after", () => {
    const banner = renderToStaticMarkup(
      <SharedListBanner savedCount={4} onMerge={() => {}} onReplace={() => {}} onSave={() => {}} onOpenSaved={() => {}} />,
    );
    expect(banner.replace(/<[^>]+>/g, "")).toContain("Replace my 4 with these");
    expect(banner).not.toContain("Use as my shortlist");
    const empty = renderToStaticMarkup(
      <SharedListBanner savedCount={0} onMerge={() => {}} onReplace={() => {}} onSave={() => {}} onOpenSaved={() => {}} />,
    );
    expect(empty).toContain("Save to my shortlist");
    const done = renderToStaticMarkup(<AdoptedStatus text="Replaced your 4 saved schools with these 2." onUndo={() => {}} />);
    expect(done).toContain("Replaced your 4 saved schools with these 2.");
    expect(done).toContain(">Undo</button>");
    expect(renderToStaticMarkup(<AdoptedStatus text="Saved 2 schools as your shortlist." />)).not.toContain("Undo");
  });

  it("renders the actions, the back link and the AI Prompt Studio (closed) below Compare with its local notes box", () => {
    for (const label of ["Build custom AI prompt", "Print or save PDF", "Download CSV", "Copy shareable link", "← Back to Browse"]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain("Copy data + prompt for your AI");
    expect(html).toMatch(/aria-expanded="false" aria-controls="[^"]+">Build custom AI prompt/);
    expect(html).toMatch(/<section id="[^"]+" class="dsc-ai"[^>]*hidden=""/);
    expect(html).toContain("Personal notes for your AI (never sent to Quadfile)");
    expect(html).toMatch(/<textarea/);
    expect(html.indexOf('id="shortlist-ai"')).toBeGreaterThan(html.indexOf('class="dsc-briefing__cds"'));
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

  it("orders rows with ↑ ↓ and Make #1, and names #1 as the comparison reference", () => {
    expect(html).toContain('aria-label="Move Small College up" disabled=""');
    expect(html).toContain('aria-label="Move No Page College down" disabled=""');
    // No Page College has no Common Data Set page, so its Make #1 never promises a comparison.
    expect(html).toContain('Make #1<span class="sr-only"> on your shortlist: No Page College</span>');
    expect(html).not.toContain("reference college for comparison: No Page College");
    // Row 1 is the reference and has no Make #1.
    expect(html).not.toContain("reference college for comparison: Small College");
    expect(html.match(/class="dsc-order__anchor"/g)).toHaveLength(1);
    expect(html).toMatch(/data-testid="dsc-anchor-note">Charts and headlines below compare every college against <strong>#1 \(Small College\)<\/strong>/);
  });

  it("never claims a school without a Common Data Set page anchors the comparison when it moves to #1", () => {
    // The state after Make #1 on No Page College.
    const moved = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[
          { key: "unitid:8", school: noPage },
          { key: "small-college", school: small },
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
    // The Reference tag stays on the actual reference (Small College, now #2), never on No Page College.
    const rows = moved.split("<tr data-row-key=").slice(1);
    const mainRows = rows.filter((r) => r.includes("dsc-order"));
    expect(mainRows[0]).toMatch(/^"unitid:8"/);
    expect(mainRows[0]).not.toContain("dsc-order__anchor");
    expect(mainRows[1]).toMatch(/^"small-college" class="dsc-briefing__anchor"/);
    expect(mainRows[1]).toContain('<span class="dsc-order__anchor">Reference</span>');
    expect(moved).toMatch(
      /data-testid="dsc-anchor-note">Charts and headlines below compare every college against <strong>#2 \(Small College\)<\/strong>, the first saved college with a Common Data Set report\./,
    );
    expect(moved).not.toMatch(/against <strong>#1 \(No Page College\)/);
    // The live announcement for that move.
    expect(moveAnnouncement("unitid:8", "No Page College", 0, "top")).toBe("Moved No Page College to #1 on your shortlist.");
    expect(moveAnnouncement("unitid:8", "No Page College", 0, "top")).not.toMatch(/anchor|side-by-side/i);
    expect(moveAnnouncement("small-college", "Small College", 0, "top")).toBe(
      "Moved Small College to #1. Side-by-side comparisons now anchor on Small College.",
    );
    expect(moveAnnouncement("small-college", "Small College", 2, "down")).toBe("Moved Small College down to #3.");
  });

  it("fits the default columns in one compact table and moves wordy fields to a snapshot table", () => {
    const main = html.slice(html.indexOf('data-testid="dsc-briefing-main"'), html.indexOf('data-testid="dsc-briefing-snapshot"'));
    const heads = [...main.matchAll(/<th scope="col"[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    expect(heads).toEqual([
      "Order",
      "School",
      "Admit rate",
      "Undergrads",
      "6-yr grad",
      "Average net price",
      "Grants",
      "Median debt",
      "10-yr earnings",
    ]);
    // A space separates each figure from its label, so copied text reads "2,000 IPEDS Fall 2024".
    expect(main).toMatch(/data-label="Undergrads">[\d,—]+ <span class="dsc-table__place">IPEDS Fall 2024<\/span>/);
    // Every figure cell carries its column name for the phone card layout.
    for (const label of ["Admit rate", "Undergrads", "6-yr grad", "Average net price", "Grants", "Median debt", "10-yr earnings"]) {
      expect(main).toContain(`data-label="${label}"`);
    }
    const snapshot = html.slice(html.indexOf('data-testid="dsc-briefing-snapshot"'));
    for (const h of ["Housing (federal)", "Students per faculty", "From the Common Data Set"]) {
      expect(main).not.toContain(h);
      expect(snapshot).toContain(h);
    }
  });

  it("keeps secondary export tools in the topbar, moves AI below Compare, and keeps privacy with the sources", () => {
    const actions = html.slice(html.indexOf('aria-label="Export and share actions"'), html.indexOf("dsc-briefing__head"));
    expect(actions.match(/class="cd-btn cd-btn--ghost dsc-btn--compact"/g)).toHaveLength(3);
    expect(actions).toContain('data-testid="dsc-share-toggle"');
    expect(actions).toContain("Share &amp; export");
    expect(actions).toContain("Print or save PDF");
    expect(actions).not.toContain("dsc-btn-forest");
    const fed = html.slice(html.indexOf('aria-labelledby="dsc-brief-fed"'), html.indexOf('class="dsc-dontshow"'));
    expect(fed).toContain("Opening this briefing asks Quadfile for these schools’ Common Data Set reports");
    const cds = html.slice(html.indexOf('class="dsc-briefing__cds"'), html.indexOf('id="shortlist-ai"'));
    expect(cds).not.toContain("Opening this briefing asks Quadfile");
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
    expect(html).toContain('data-testid="dsc-briefing-nav"');
    expect(html).toContain('href="#shortlist-compare"');
  });

  it("renders deterministic overview and empty/1-school readiness states cleanly", () => {
    const twoPlus = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[
          { key: "small-college", school: small },
          { key: "bowdoin", school: { ...small, unitid: 161004, slug: "bowdoin", name: "Bowdoin College", admit: { rate_pct: 7.1, source: "CDS 2025-26", open_admission: false } } },
        ]}
        slugs={["small-college", "bowdoin"]}
        status="ready"
        onRetry={() => {}}
        weights={DEFAULT_WEIGHTS}
        checklist={[]}
        notes=""
        onNotesChange={() => {}}
        earlyRoundPlans={{ bowdoin: { kind: "early-decision", label: "ED I+II" } }}
        onRemove={() => {}}
        onBack={() => {}}
        onSchoolsChange={() => {}}
      />,
    );
    expect(twoPlus).toContain('data-testid="dsc-saved-strip"');
    expect(twoPlus).toContain('data-testid="dsc-shortlist-overview"');
    expect(twoPlus).toContain("A few things worth noticing.");
    expect(twoPlus).toContain('href="/match?scope=shortlist"');
    expect(twoPlus).toContain('data-testid="dsc-reference-select"');
    expect(twoPlus).toContain("Compare your 2 colleges");
    expect(twoPlus).toContain("Download .txt");
    expect(twoPlus).toContain("/schools/bowdoin/early-decision");

    const selectiveHtml = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[
          { key: "school-a", school: { ...small, unitid: 11, slug: "school-a", name: "Harvard University", admit: { rate_pct: 3.6, source: "CDS", open_admission: false } } },
          { key: "school-b", school: { ...small, unitid: 12, slug: "school-b", name: "Bowdoin College", admit: { rate_pct: 6.8, source: "CDS", open_admission: false } } },
        ]}
        slugs={["school-a", "school-b"]}
        status="ready"
        onRetry={() => {}}
        weights={DEFAULT_WEIGHTS}
        checklist={[]}
        notes=""
        onNotesChange={() => {}}
        earlyRoundPlans={{ "school-a": { kind: "early-action", label: "REA" }, "school-b": { kind: "early-decision", label: "ED I+II" } }}
        onRemove={() => {}}
        onBack={() => {}}
        onExploreHigherAdmit={() => {}}
        onSchoolsChange={() => {}}
      />,
    );
    expect(selectiveHtml).toContain("Explore colleges admitting 50%+ in Browse");
    const overviewSlice = selectiveHtml.slice(0, selectiveHtml.indexOf('id="dsc-brief-fed"'));
    expect(overviewSlice.match(/under 15%/gi)).toHaveLength(1);
    expect(overviewSlice).not.toContain("Harvard University (REA), Bowdoin");

    const singleHtml = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[{ key: "small-college", school: small }]}
        slugs={["small-college"]}
        status="ready"
        onRetry={() => {}}
        weights={DEFAULT_WEIGHTS}
        checklist={[]}
        notes=""
        onNotesChange={() => {}}
        onRemove={() => {}}
        onBack={() => {}}
        onSchoolsChange={() => {}}
      />,
    );
    expect(singleHtml).toContain("Small College</h1>");
    expect(singleHtml).toContain('data-testid="dsc-single-readiness"');
    expect(singleHtml).not.toMatch(/side[- ]by[- ]side/i);

    const emptyHtml = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[]}
        slugs={[]}
        status="ready"
        onRetry={() => {}}
        weights={DEFAULT_WEIGHTS}
        checklist={[]}
        notes=""
        onNotesChange={() => {}}
        onRemove={() => {}}
        onBack={() => {}}
        onSchoolsChange={() => {}}
      />,
    );
    expect(emptyHtml).toContain("Start your college shortlist");
    expect(emptyHtml).toContain('data-testid="dsc-empty-shortlist"');
    expect(emptyHtml).toContain("Save up to 25 colleges");
    expect(emptyHtml).toContain("2 to 10 side by side");
    expect(emptyHtml).not.toContain("Compare scores in Match");
    expect(emptyHtml).toContain("Saved only in this browser");

    const fourPlusHtml = renderToStaticMarkup(
      <ShortlistBriefing
        entries={[
          { key: "small-college", school: small },
          { key: "school-two", school: { ...small, unitid: 2, slug: "school-two", name: "Purdue University-Main Campus" } },
          { key: "school-three", school: { ...small, unitid: 3, slug: "school-three", name: "University of California-Berkeley" } },
          { key: "school-four", school: { ...small, unitid: 4, slug: "school-four", name: "Bowdoin College" } },
        ]}
        slugs={["small-college", "school-two", "school-three", "school-four"]}
        status="ready"
        onRetry={() => {}}
        weights={DEFAULT_WEIGHTS}
        checklist={[]}
        notes=""
        onNotesChange={() => {}}
        onRemove={() => {}}
        onBack={() => {}}
        onSchoolsChange={() => {}}
      />,
    );
    expect(fourPlusHtml).toContain('data-testid="dsc-saved-strip-toggle"');
    expect(fourPlusHtml).toContain("Show all 4 colleges");
    expect(fourPlusHtml).toContain("Purdue");
    expect(fourPlusHtml).toContain("UC Berkeley");
    expect(fourPlusHtml).toContain("dsc-saved-chip--overflow");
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
        expect([
          "discovery_priority_changed",
          "discovery_copy_prompt",
          "discovery_csv_download",
          "discovery_school_opened",
          "shortlist_pin",
          "shortlist_open",
          "shortlist_shared_view",
        ]).toContain(m[1]);
        expect(m[2], `${file}: ${m[0]}`).not.toMatch(/slug|unitid|school_id|preset|group|major|name/i);
      }
    }
  });

  it("never logs a starter id and never writes anything but school slugs to the URL", () => {
    const all = sources.map(([, s]) => s).join("\n");
    expect(all).not.toMatch(/discovery_starter/);
    // A shared view's link (briefingPath), plain /browse, or the saved-list
    // view (?view=shortlist, via the constant or shortlistHref).
    for (const m of all.matchAll(/history\.(?:push|replace)State\([^)]*\)[^;]*;/g)) {
      expect(m[0]).toMatch(
        /^history\.(push|replace)State\(null, "", (briefingPath\([\w.]+\)|"\/browse"|SHORTLIST_VIEW_PATH|shortlistHref\(\w+\)|toView \? SHORTLIST_VIEW_PATH : "\/browse")\);$/,
      );
    }
  });

  it("writes only school keys to browser storage, never priorities, groups or notes", () => {
    const all = sources.map(([, s]) => s).join("\n");
    expect(all).not.toMatch(/localStorage|sessionStorage/);
    for (const m of all.matchAll(/(?:writeShortlist|replaceShortlistKeys|mergeShortlistKeys)\(([^)]*)\)/g)) {
      expect(m[1], m[0]).not.toMatch(/notes|weights|settings|groups|checklist/);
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

describe("result card net price disclosure", () => {
  const weights: DiscoveryWeights = { ...DEFAULT_WEIGHTS, netPrice: "high", netPriceBracket: "avg" };
  const render = (control: 1 | 2) => {
    const school = makeSchool(7, { control, state: "IN" });
    const [ranked] = rankSchools([school], DEFAULT_FILTERS, weights, "balanced");
    return renderToStaticMarkup(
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
  };
  const panel = (html: string) => {
    const m = html.match(/<details class="cd-npd">[\s\S]*?<\/details>/);
    expect(m).not.toBeNull();
    return m![0];
  };

  it("opens the full definition beside the net price reason, with the in-state tuition definition at a public college", () => {
    const p = panel(render(1));
    expect(p).toContain("Average net price");
    expect(p).toContain("paying in-state tuition");
    expect(p).not.toMatch(/20\d\d/);
  });

  it("uses the private wording at a private college", () => {
    const p = panel(render(2));
    expect(p).not.toContain("Indiana");
    expect(p).not.toContain("in-state");
    expect(p).toContain("first-time, full-time students");
  });
});

describe("Library Browse plain vocabulary & role clarity (Phase 4 Hybrid)", () => {
  it("labels Your search pills clearly with Must have and What matters most", () => {
    const html = renderToStaticMarkup(
      <RecipeBar
        pills={[
          { id: "f:majors:nursing", label: "Nursing (BSN)", kind: "filter" },
          { id: "w:netPrice", label: "Lower net price (Under $48k): Very important", kind: "priority" },
          { id: "ai:jewish_life", label: "Jewish campus life", kind: "research" },
        ]}
        notes={[]}
        pulse={0}
        onOpenAll={() => {}}
        onRemove={() => {}}
        onBlank={() => {}}
      />,
    );
    expect(html).toContain("Your search");
    expect(html).toContain("All search options");
    expect(html).toContain("Start over");
    expect(html).toContain("dsc-recipe__pill--filter");
    expect(html).toContain("dsc-recipe__pill--priority");
    expect(html).toContain("Must have:");
    expect(html).toContain("What matters most:");
    expect(html).toContain("AI export topics:");
    expect(html).not.toContain("Active recipe");
  });

  it("avoids retired UI jargon anywhere in src/components/discovery", () => {
    const dir = join(process.cwd(), "src/components/discovery");
    const files = readdirSync(dir).filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"));
    for (const f of files) {
      const text = readFileSync(join(dir, f), "utf8");
      expect(text, f).not.toMatch(/Active recipe|All filters \(Pro view\)|Why it surfaced|Why it’s on your list|How your list is ordered|Unconstrained|balanced list/);
    }
  });
});

it("labels the matching CDS rate in cards, tables and exports and excludes it from comparisons", async () => {
  const { scopeDiscoverySchool } = await import("./useDiscoveryData");
  const { effectiveAdmitRate, isSelective } = await import("@/lib/discovery-ranker");
  const { buildDiscoveryCsv } = await import("@/lib/discovery-csv");
  const plans = { "school-42": { septemberEdition: "2025-26" } };
  const admit = { rate_pct: 12, open_admission: false, source: "CDS 2025-26" };
  const raw = makeSchool(42, { admit });
  const scoped = scopeDiscoverySchool(raw, plans);
  expect(effectiveAdmitRate(raw)).toBe(12);
  expect(effectiveAdmitRate(scoped)).toBeNull();
  expect(isSelective(scoped)).toBe(false);
  const rows = rankSchools([scoped], DEFAULT_FILTERS, DEFAULT_WEIGHTS, "balanced");
  const props = { weights: DEFAULT_WEIGHTS, filters: DEFAULT_FILTERS, concepts: CONCEPTS, ordered: true,
    onTogglePin: () => {}, onOpenSchool: () => {} };
  const card = renderToStaticMarkup(<ResultCard {...props} ranked={rows[0]} referenceCount={1} pinned={false} pinDisabled={false} />);
  const table = renderToStaticMarkup(<ResultsTable {...props} rows={rows} sort={{ key: "rank", dir: "asc" }}
    onSort={() => {}} bracket="avg" pins={[]} pinsFull={false} />);
  for (const output of [card, table, buildDiscoveryCsv([scoped])]) {
    expect(output).toMatch(/12.*September admits only ÷ all applicants/);
  }
  for (const control of [
    makeSchool(43, { admit }), makeSchool(42, { admit: { ...admit, source: "CDS 2024-25" } }),
    makeSchool(42, { admit: { ...admit, rate_pct: null } }), makeSchool(42),
  ]) expect(scopeDiscoverySchool(control, plans)).toBe(control);
});
