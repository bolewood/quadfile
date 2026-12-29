import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { gain, heldRatios, loss, M, school } from "@/lib/__fixtures__/finance-fixture";
import { FinanceChapter } from "./FinanceChapter";
import { PeerComparison } from "./FinancePeers";
import { financeCsv, againstMedian, percent, ticks, type Finance, type Peer, type PeerGroup, type Peers, type Power, type Year } from "./finance-model";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const chapter = (finance: Finance) => renderToStaticMarkup(createElement(FinanceChapter, { finance }));
const comparison = (finance: Finance, year: Year, group: PeerGroup = "byBand") =>
  renderToStaticMarkup(createElement(PeerComparison, { finance, year, group, choose: () => {}, setGroup: () => {} }));

const peer = (q1: number, median: number, q3: number, extra: Partial<Peer> = {}): Peer => ({
  count: 45, zeros: 0, ends: { "2023-06": 45 }, excluded: { "The selected school": 1, "Different fiscal period": 12 }, q1, median, q3, ...extra,
});
const few = peer(0, 0, 0, { count: 19, q1: null, median: null, q3: null, reason: "Only 19 peers qualified; 20 are required" });
const peers = (extra: Partial<Peers> = {}): Peers => ({
  band: "$50M to <$250M", bandChanged: false,
  byBand: {
    investmentReturn: peer(0.06, 0.082, 0.099),
    distribution: peer(0.03, 0.045, 0.05, { count: 60, zeros: 4, ends: { "2023-05": 15, "2023-06": 45 } }),
  },
  broader: { investmentReturn: peer(0.05, 0.07, 0.09, { count: 300 }), distribution: peer(0.02, 0.04, 0.06, { count: 400 }) },
  ...extra,
});
const power: Power = { from: "2022-06", to: "2023-06", start: 120 * M, end: 130 * M, cpiStart: 200, cpiEnd: 206, nominal: 130 / 120 - 1, real: (130 / 120) * (200 / 206) - 1 };
const before = { ...loss, peers: peers() };
const now = { ...gain, peers: peers(), power };

describe("peer arithmetic", () => {
  it("keeps exact ties, tiny gaps and real gaps apart", () => {
    expect(againstMedian(0.05, 0.05)).toContain("same as");
    expect(againstMedian(0.0503, 0.05)).toContain("within 0.1 percentage point");
    expect(againstMedian(0.0497, 0.05)).toContain("within 0.1 percentage point");
    expect(againstMedian(0.051, 0.05)).toContain("0.1 percentage point above");
    expect(againstMedian(-0.06, 0.05)).toContain("11.0 percentage points below");
    expect(percent(-0.00001, 2)).toBe("0.00%");
  });

  it("spaces ticks evenly, covers every value and includes zero", () => {
    for (const values of [[-0.06, 0.1], [0.042, 0.05], [-0.2, -0.1], [0], [0.004]]) {
      const { at } = ticks(values);
      expect(at.some((n) => Math.abs(n) < 1e-12)).toBe(true);
      expect(at[0]).toBeLessThanOrEqual(Math.min(...values) + 1e-9);
      expect(at.at(-1)!).toBeGreaterThanOrEqual(Math.max(...values) - 1e-9);
      at.slice(2).forEach((n, i) => expect(n - at[i + 1]).toBeCloseTo(at[1] - at[0], 10));
      expect(at.length).toBeLessThanOrEqual(7);
    }
  });
});

describe("peer comparison", () => {
  it("gives the selected year's value, difference, spread, count and dates in text", () => {
    const out = text(comparison(school(before, now), now));
    for (const s of ["1.8 percentage points above the peer median of 8.2%", "6.0% to 9.9%", "45 peers", "June 2023", "$50M to", "4 reported no distribution"])
      expect(out).toContain(s);
  });

  it("names the metric, year, school value and comparison on every year control", () => {
    const buttons = comparison(school(before, now), now).match(/<button[^>]*aria-label="Fiscal[^>]*>/g)!;
    expect(buttons).toHaveLength(4);
    for (const b of buttons) expect(b).toMatch(/aria-label="Fiscal 202[23], Example College .+%\. Peer median .+ peers\."/);
    expect(buttons.filter((b) => b.includes('aria-pressed="true"')).every((b) => b.includes("Fiscal 2023"))).toBe(true);
    expect(buttons[0]).toContain("estimate negative 6.0%");
  });

  it("puts the plotted figures, closing months and exclusions in dated tables", () => {
    const html = comparison(school(before, now), now);
    for (const caption of html.match(/<caption>.*?<\/caption>/g)!) expect(caption).toMatch(/Example College.*2023/);
    const out = text(html);
    for (const s of ["Peer median 8.20% 4.50%", "School minus peer median +1.80 points", "ending May 2023 0 15", "Different fiscal period 12 12"])
      expect(out).toContain(s);
  });

  it("changes every figure with the peer group", () => {
    const out = text(comparison(school(before, now), now, "broader"));
    expect(out).toContain("peer median of 7.0%");
    expect(out).not.toMatch(/8\.2%|\$50M/);
  });

  it("holds one thin measure without losing the other or the school's own figure", () => {
    const thin = { ...now, peers: peers({ byBand: { ...peers().byBand, investmentReturn: few } }) };
    const html = comparison(school(before, thin), thin);
    const out = text(html);
    expect(out).toContain("Only 19 peers qualified");
    expect(out).toContain("was 10.0%");
    expect(out).toContain("peer median of 4.5%");
    expect(html).not.toMatch(/NaN|undefined|Infinity/);
  });

  it("shows peers when the school's own ratios are held", () => {
    const held = { ...now, ratios: heldRatios("Components do not reconcile") };
    const out = text(comparison(school(before, held), held));
    expect(out).toContain("Components do not reconcile. The peer median was 8.2%");
    expect(out).toContain("School minus peer median Unavailable Unavailable");
  });

  it("joins the school's points only across matching balances", () => {
    const joined = school(before, now);
    expect(comparison(joined, now).match(/<line/g)).toHaveLength(2);
    joined.series.endowment[0].gap = -M;
    expect(comparison(joined, now)).not.toContain("<line");
  });

  it("avoids attributing an unavailable comparison to the size of the endowment", () => {
    const data = school(before, gain);
    for (const group of ["broader", "byBand"] as const) {
      const out = text(comparison(data, gain, group));
      expect(out).toContain("can’t establish a peer comparison");
      expect(out).not.toContain("has no opening endowment band");
    }
  });

  it("marks a changed endowment band only where it applies", () => {
    const moved = { ...now, peers: peers({ bandChanged: true }) };
    expect(comparison(school(before, moved), moved)).toContain("New band");
    expect(comparison(school(before, moved), moved, "broader")).not.toContain("New band");
  });
});

describe("purchasing power", () => {
  it("dates both changes and shows the balances and index values behind them", () => {
    const html = chapter(school(before, now));
    const out = text(html);
    for (const s of ["From June 2022 to June 2023", "grew 8.3%", "5.2% after inflation", "estimated investment return was 10.0%", "$120,000,000", "not seasonally adjusted 206"]) expect(out).toContain(s);
    expect(html).toContain("https://fred.stlouisfed.org/series/CPIAUCNS");
  });

  it("does not give a rounded zero a plus sign", () => {
    const html = chapter(school(before, { ...now, power: { ...power, real: 0.00001 } }));
    expect(text(html)).toContain("Under 0.1%");
    expect(text(html)).not.toContain("+0.0%");
  });

  it("withholds the comparison across a break and says why", () => {
    const close = { ...before.items.F2H02, value: 130 * M, raw: String(130 * M) };
    const broken = school({ ...before, items: { ...before.items, F2H02: close } }, now);
    broken.series.endowment[0].gap = -10 * M;
    const html = chapter(broken);
    expect(text(html)).toMatch(/left out the inflation comparison for fiscal 2023\. The opening balance was \$10 million below/);
    expect(html).not.toContain("CPIAUCNS");
    const exportText = financeCsv(broken, now, "included");
    expect(exportText).not.toContain("CPIAUCNS");
    expect(exportText).toContain("Opening balance minus prior close: −$10,000,000");
  });

  it("leaves filings without peer or price data as they were", () => {
    const html = chapter(school(loss, gain));
    expect(html).not.toMatch(/finances-(peers|power)/);
  });
});

describe("selected comparison download", () => {
  it("exports both independent populations, closing months, zeros, exclusions and the actual CPI interval", () => {
    const csv = financeCsv(school(before, now), now, "excluded", "byBand");
    expect(csv).toContain("Similar endowment size");
    expect(csv).toContain("Investment return peers,Calculated,Eligible peers,F2H03B / F2H01,45,");
    expect(csv).toContain("Distribution peers,Calculated,Peers with zero ratio,(0 - F2H03C) / F2H01,4,");
    expect(csv).toContain("Peers ending 2023-05,(0 - F2H03C) / F2H01,15,");
    expect(csv).toContain("Excluded: Different fiscal period");
    expect(csv).toContain("CPI-U 2022-06,CPIAUCNS,200,");
    expect(csv).toContain(String(power.real));
    const wide = financeCsv(school(before, now), now, "included", "broader");
    expect(wide).toContain("All eligible private nonprofits");
    expect(wide).toContain("Eligible peers,F2H03B / F2H01,300,");
    expect(wide).not.toContain("Similar endowment size");
  });

  it("withholds below the floor and keeps a break out of growth and CSV", () => {
    const held = { ...now, power: undefined, peers: peers() };
    held.peers.byBand.investmentReturn.count = 19;
    const data = school(before, held);
    data.series.endowment[0].reason = "Definition change";
    const csv = financeCsv(data, held, "included");
    expect(csv).toContain("Investment return peers,Withheld,Median,F2H03B / F2H01,,");
    expect(csv).toContain("Distribution peers,Calculated,Median,");
    expect(csv).toContain("Definition change");
    expect(csv).not.toContain("CPIAUCNS");
  });
});
