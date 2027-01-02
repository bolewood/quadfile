import { reportedFall, type Observation } from "./annual-links";
import type { SchoolTrendYearRow } from "./trend-years";

export const bins = ["2-9", "10-19", "20-29", "30-39", "40-49", "50-99", "100+"];
export const topics = {
  C1: { id: "admissions-trends", label: "First-year admissions" },
  C21: { id: "early-decision", label: "Early Decision" },
  C2: { id: "wait-list", label: "Wait list" },
  I3: { id: "class-size", label: "Class size" },
};
export type Topic = keyof typeof topics;
export const topicKeys = Object.keys(topics) as Topic[];
export const number = (v: number | null) => (v == null ? "—" : v.toLocaleString("en-US"));
export const percent = (v: number | null) => (v == null ? "—" : (v * 100).toFixed(1) + "%");
export const ratio = (a: number | null, b: number | null) =>
  a != null && b != null && b > 0 && a >= 0 && a <= b ? a / b : null;

export function count(d: Observation, key: string) {
  const field = d.fields[key];
  return typeof field?.value === "number" &&
    field.status !== "Conflict" &&
    !d.withhold?.includes(key === "applied" ? "applicants" : key)
    ? field.value
    : null;
}

// Only a like-for-like pair of already reviewed sums supports this series.
function groupShare(d: Observation, key: string) {
  const parts = d.fields[key]?.inputs;
  if (
    !parts ||
    parts.map((p) => p.label.toLowerCase()).join("/") !== "men/women" ||
    parts[0].value + parts[1].value !== count(d, key)
  )
    return null;
  return ratio(parts[1].value, count(d, key));
}

export function observations(records: Observation[], topic: Topic) {
  const rows = records.filter(
    (d) =>
      d.topic === topic &&
      d.share != null &&
      !d.reason &&
      !d.withhold?.includes(topic === "C21" ? "ed_admit_rate" : "admit_rate"),
  );
  return rows
    .flatMap((d) => {
      const year = reportedFall(d.period);
      if (!year || rows.some((other) => other !== d && reportedFall(other.period) === year)) return [];
      const applied = count(d, "applied"),
        admitted = count(d, "admitted"),
        enrolled = count(d, "enrolled");
      const lower = count(d, bins[0]),
        upper = count(d, bins[1]);
      const small = lower == null || upper == null ? null : lower + upper;
      const total = count(d, "total"),
        joined = count(d, "joined");
      if (
        topic === "I3"
          ? ratio(small, total) == null
          : ratio(admitted, topic === "C2" ? joined : applied) == null
      )
        return [];
      const womenApplied = groupShare(d, "applied");
      const womenAdmitted = groupShare(d, "admitted");
      const overall =
        topic === "C21"
          ? records.filter(
              (o) =>
                o.topic === "C1" &&
                o.school === d.school &&
                o.id === d.id &&
                o.editionHash === d.editionHash &&
                reportedFall(o.period) === year &&
                o.share != null &&
                !o.reason &&
                !o.withhold?.length,
            )
          : [];
      const all =
        overall.length === 1 && ratio(applied, count(overall[0], "applied")) != null
          ? count(overall[0], "admitted")
          : null;
      return [
        {
          d,
          year,
          applied,
          admitted,
          enrolled,
          rate: d.share!,
          yieldRate: d.withhold?.includes("enrolled_share") ? null : ratio(enrolled, admitted),
          joined,
          offered: count(d, "offered"),
          small,
          total,
          all,
          allSource: all == null ? null : overall[0],
          earlyShare: ratio(admitted, all),
          womenApplied: womenAdmitted == null ? null : womenApplied,
          womenAdmitted: womenApplied == null ? null : womenAdmitted,
        },
      ];
    })
    .sort((a, b) => a.year - b.year);
}

// A reviewed series draws its own chart from three falls on. Below that, the page
// keeps the gated trend chart, so one reviewed report never removes the other years.
// A reviewed filing adds only the counts its own review can show for that fall.
export function unchartedAdmissions(rows: readonly SchoolTrendYearRow[], records: Observation[]) {
  const points = observations(records, "C1");
  if (points.length > 2) return [];
  const reviewed = new Set(records.filter((d) => d.topic === "C1").map((d) => d.id));
  const keys: Record<string, "applied" | "admitted" | "enrolled"> = {
    applicants: "applied", admitted: "admitted", enrolled: "enrolled",
  };
  return rows.filter((row) => {
    const key = keys[row.metric_key];
    return key && (!row.source_document_id || !reviewed.has(row.source_document_id) ||
      points.some((p) => p.d.id === row.source_document_id && p.year === row.year_start && p[key] != null));
  });
}

export type Point = ReturnType<typeof observations>[number];
export type Metric = Exclude<keyof Point, "d" | "year" | "allSource">;

export const labels: Record<Metric, string> = {
  applied: "Applicants",
  admitted: "Admitted",
  enrolled: "Enrolled",
  rate: "Acceptance rate",
  yieldRate: "Yield",
  joined: "Joined",
  offered: "Offered a place",
  small: "Under 20",
  total: "All sections",
  all: "All first-year offers",
  earlyShare: "ED share of offers",
  womenApplied: "Women among applicants",
  womenAdmitted: "Women among admits",
};

export function metrics(topic: Topic, points: Point[]): Metric[] {
  const fields: Record<Topic, Metric[]> = {
    C1: ["applied", "admitted", "enrolled", "rate", "yieldRate", "womenApplied", "womenAdmitted"],
    C21: ["applied", "admitted", "rate", "all", "earlyShare"],
    C2: ["offered", "joined", "admitted", "rate"],
    I3: ["small", "total", "rate"],
  };
  return fields[topic].filter((key) => points.some((p) => p[key] != null));
}

export const isRate = (key: Metric) =>
  ["rate", "yieldRate", "womenApplied", "womenAdmitted", "earlyShare"].includes(key);
export const display = (p: Point, key: Metric) => (isRate(key) ? percent : number)(p[key]);
export function label(topic: Topic, key: Metric) {
  if (key === "rate" && topic === "I3") return "Share under 20";
  if (key === "rate" && topic === "C21") return "ED acceptance rate";
  if (key === "rate" && topic === "C2") return "Admitted ÷ joined";
  return labels[key];
}

export function perspectives(points: Point[]) {
  const first = points[0],
    last = points.at(-1),
    prior = points.at(-2);
  const adjacent = points.slice(1).flatMap((b, i) => {
    const a = points[i];
    return b.year === a.year + 1 ? [{ a, b, delta: Math.abs(a.rate - b.rate) }] : [];
  });
  const peak = adjacent.sort((a, b) => b.delta - a.delta || b.b.year - a.b.year)[0];
  return {
    recent: prior && last && last.year === prior.year + 1 ? [prior, last] : null,
    span: first && last && last.year - first.year >= 5 ? [first, last] : null,
    // Avoid repeating the most recent pair or singling out a tiny change.
    unusual: adjacent.length >= 5 && peak.delta >= 0.05 && peak.b !== last ? [peak.a, peak.b] : null,
  };
}

// Why a plotted measure has no value for a fall. Only the records the series
// already reads are consulted, so a reason never reveals a held figure.
export type Absence = "unreviewed" | "incomparable" | "disputed" | "withheld";
export const absences: Record<Absence, string> = {
  unreviewed: "No reviewed figure",
  incomparable: "No comparable figure",
  disputed: "Counts disagree",
  withheld: "Withheld",
};
function operands(topic: Topic, key: Metric): string[] | null {
  if (key === "rate")
    return topic === "I3" ? [bins[0], bins[1], "total"] : topic === "C2" ? ["admitted", "joined"] : ["applied", "admitted"];
  if (key === "yieldRate") return ["enrolled", "admitted"];
  if (key === "small") return [bins[0], bins[1]];
  return ["applied", "admitted", "enrolled", "joined", "offered", "total"].includes(key) ? [key] : null;
}
// The withhold names a record uses for one of its own counts.
const held = (topic: Topic, k: string) =>
  topic === "C21"
    ? ({ applied: "ed_applicants", admitted: "ed_admitted" } as Record<string, string>)[k] ?? k
    : k === "applied"
      ? "applicants"
      : k;

const withheld = (d: Observation, topic: Topic, key: Metric) =>
  (key === "rate" && !!d.withhold?.includes(topic === "C21" ? "ed_admit_rate" : "admit_rate")) ||
  (key === "yieldRate" && !!d.withhold?.includes("enrolled_share")) ||
  !!operands(topic, key)?.some((k) => d.withhold?.includes(held(topic, k)));

// "Withheld" and "Counts disagree" name this measure's own hold or conflict.
// Reports that all hold the measure read "Withheld". Otherwise two reports for
// one fall stay "No comparable figure": the series picks neither.
export function absence(records: Observation[], topic: Topic, year: number, key: Metric): Absence {
  const found = records.filter((d) => d.topic === topic && reportedFall(d.period) === year);
  if (!found.length) return "unreviewed";
  if (found.every((d) => withheld(d, topic, key))) return "withheld";
  if (found.length > 1) return "incomparable";
  const d = found[0];
  const keys = operands(topic, key);
  if (keys?.some((k) => d.fields[k]?.status === "Conflict")) return "disputed";
  if (!keys || d.reason || d.share == null) return "incomparable";
  return keys.every((k) => count(d, k) != null) ? "incomparable" : "unreviewed";
}

// Why a fall is not in a chapter's series. The series is defined by the
// chapter's own rate, so its operands differ by topic (C2 uses joined, I3 sections).
export const fallAbsence = (records: Observation[], topic: Topic, year: number) =>
  absence(records, topic, year, "rate");

// 2005, 2006, 2007, 2009 → "2005–2007 and 2009"
export function spans(years: number[]) {
  const runs: string[] = [];
  for (let i = 0; i < years.length; ) {
    let j = i;
    while (j + 1 < years.length && years[j + 1] === years[j] + 1) j++;
    runs.push(j > i ? years[i] + "–" + years[j] : String(years[i]));
    i = j + 1;
  }
  return runs.length > 1 ? runs.slice(0, -1).join(", ") + " and " + runs.at(-1) : (runs[0] ?? "");
}
