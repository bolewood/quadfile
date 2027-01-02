"use client";
import { Fragment, useState, useEffect, type ReactNode } from "react";
import { septemberOnly, annualHref, reportedFall, type Observation } from "@/lib/annual-links";
import {
  absence,
  absences,
  type Absence,
  fallAbsence,
  bins,
  count,
  display,
  label,
  metrics,
  number,
  observations,
  percent,
  perspectives,
  topics,
  topicKeys,
  type Metric,
  type Point,
  type Topic,
} from "@/lib/almanac";
import { Plot } from "./AlmanacPlot";
import Library from "./Library";

type Series = Record<Topic, Point[]>;
function cite(p: Point, text: ReactNode = p.year) {
  return <a href={annualHref(p.d)}>{text}</a>;
}

function Distribution({ point, max }: { point: Point; max: number }) {
  return (
    <>
      <ul className="sr-only" role="list" aria-label={`Undergraduate sections in fall ${point.year}`}>
        {bins.map((key) => {
          const n = count(point.d, key);
          const range = key === "100+" ? "100 or more" : key.replace("-", " to ");
          const amount = n == null ? "Count unavailable" : `${number(n)} ${n === 1 ? "section" : "sections"}`;
          return <li key={key}>{`${range} students per section. ${amount}.`}</li>;
        })}
      </ul>
      <div className="al-bins" aria-hidden="true">
        {bins.map((key, i) => {
          const n = count(point.d, key);
          return (
            <div key={key}>
              <span>{number(n)}</span>
              <div
                style={{
                  height: ((n ?? 0) / Math.max(max, 1)) * 128,
                  background: i < 2 ? "var(--ink-a)" : "var(--ink-3)",
                }}
              />
              <span>{key.replace("-", "–")}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

function delta(a: number, b: number, noun: string) {
  if (Math.abs(b - a) === 1) noun = noun.replace(/s$/, "");
  return a === b
    ? "the same number of " + noun
    : number(Math.abs(b - a)) + (b > a ? " more " : " fewer ") + noun;
}

// Report years order reports. They never say which fall a report describes:
// only a reviewed period does.
function editionStart(edition?: string | null) {
  const match = edition?.match(/^(\d{4})-(\d{2})$/);
  return match && (Number(match[1]) + 1) % 100 === Number(match[2]) ? Number(match[1]) : null;
}
const editionName = (edition: string) => edition.replace("-", "–");
// A parsed report year later than the shown report's. Otherwise make no claim.
const isNewer = (edition: string | null | undefined, shown?: Point) => {
  const latest = editionStart(edition);
  return latest != null && (!shown || latest > (editionStart(shown.d.source.edition) ?? latest));
};

const newer: Record<Absence, string> = {
  unreviewed: "haven’t been reviewed yet",
  incomparable: "have no comparable figure here",
  disputed: "disagree within the report",
  withheld: "are withheld here",
};

// Why the newer report's admissions counts are not shown. Its fall comes only
// from a reviewed period. Without one, no fall is named.
function newerAbsence(records: Observation[], edition: string): Absence {
  const found = records.filter((d) => d.topic === "C1" && d.source.edition === edition);
  if (!found.length) return "unreviewed";
  const falls = [...new Set(found.map((d) => reportedFall(d.period)))];
  return falls.length === 1 && falls[0] != null ? absence(records, "C1", falls[0], "rate") : "incomparable";
}

// A newer report never lends its year to older counts. The section label
// already names the shown fall, so the note names only the newer report.
function Newer({ records, edition }: { records: Observation[]; edition: string }) {
  return (
    <p role="note" className="al-note">
      The {editionName(edition)} admissions counts {newer[newerAbsence(records, edition)]}.{" "}
      <a href={"/schools/" + records[0].school + "/" + edition}>Read the {editionName(edition)} report →</a>
    </p>
  );
}

function Opening({
  series,
  records,
  latestEdition,
}: {
  series: Series;
  records: Observation[];
  latestEdition?: string | null;
}) {
  const data = series.C1,
    a = data[0],
    b = data.at(-1),
    sizes = series.I3.at(-1);
  if (!sizes && (!a || !b)) return <div id="library" />;
  const many = data.length > 2;
  const stale = isNewer(latestEdition, b);
  return (
    <section className="al-open" id="library">
      {!a || !b ? (
        <div>
          <div className="al-cap">01 / First-year admissions</div>
          <h2>First-year admissions coverage</h2>
          {stale ? (
            <Newer records={records} edition={latestEdition!} />
          ) : (
            <p>No entering class is reviewed here yet.</p>
          )}
        </div>
      ) : (
        <div>
          <div className="al-cap">01 / First-year admissions · Fall {b.year}</div>
          {a === b ? (
            <>
              <h2>First-year admissions at a glance</h2>
              {!stale && <p>The only entering class in this series so far.</p>}
            </>
          ) : (
            <>
              <h2>
                {a.enrolled != null && b.enrolled != null
                  ? "How have applications and enrollment changed?"
                  : "How have applications and offers changed?"}
              </h2>
              <p>
                Compared with fall {cite(a)}, fall {cite(b)} had{" "}
                {delta(a.applied!, b.applied!, "applicants")} and{" "}
                {a.enrolled != null && b.enrolled != null
                  ? delta(a.enrolled, b.enrolled, "first-years")
                  : delta(a.admitted!, b.admitted!, "offers")}
                .{" "}
                {many
                  ? `Explore ${data.length} entering classes in the Common Data Set.`
                  : b.year - a.year > 1
                    ? "These two reports leave the intervening years open."
                    : ""}
              </p>
            </>
          )}
          {stale && <Newer records={records} edition={latestEdition!} />}
          {septemberOnly(b.d.note) && <p>{b.d.note}</p>}
          <div className="al-trio">
            {(["applied", "admitted", "enrolled"] as const).map((k) => (
              <div key={k}>
                <span>{label("C1", k)}</span>
                <strong>{b[k] == null ? "—" : cite(b, number(b[k]))}</strong>
                {b[k] == null && <small>{absences[absence(records, "C1", b.year, k)]}</small>}
                {many && (
                  <Plot points={data} keys={[k]} mini why={(yr, key) => absence(records, "C1", yr, key)} />
                )}
                {a !== b && (
                  <small>
                    {a[k] == null ? "No count" : number(a[k])} in {a.year}
                  </small>
                )}
              </div>
            ))}
          </div>
          {many && <p className="al-note">Each scale starts at zero. Gaps mark missing or disputed counts.</p>}
          <a href="#admissions-trends">Explore admissions →</a>
        </div>
      )}
      {sizes && (
        <div>
          <div className="al-cap">02 / Inside the classroom</div>
          <h2>How big are undergraduate classes?</h2>
          <p>
            In fall {sizes.year}, {cite(sizes, number(sizes.small) + " of " + number(sizes.total))}{" "}
            undergraduate sections ({percent(sizes.rate)}) had fewer than 20 students.
          </p>
          <Distribution point={sizes} max={Math.max(...bins.map((k) => count(sizes.d, k) ?? 0))} />
          <p className="al-note">Students per section · A dash marks an unavailable count.</p>
          <a href="#class-size">Compare class sizes →</a>
        </div>
      )}
    </section>
  );
}

function Comparison({ series, topic, a, b }: { series: Series; topic: Topic; a: Point; b: Point }) {
  function table(others: boolean) {
    const included = others ? topicKeys.filter((t) => t !== topic) : [topic];
    const scoped = included.flatMap((t) => series[t].filter((p) =>
      (p.year === a.year || p.year === b.year) && septemberOnly(p.d.note)));
    const rows = included.flatMap((t) => {
      const pair = [a, b].map((p) => series[t].find((v) => v.year === p.year));
      return metrics(t, series[t])
        .filter((k) => pair.some((p) => p && p[k] != null))
        .map((k) => (
          <tr key={t + k}>
            <th scope="row">
              {others ? topics[t].label + " · " : ""}
              {label(t, k)}
            </th>
            {pair.map((p, i) => (
              <td key={i}>{p && p[k] != null ? cite(p, display(p, k)) : "—"}</td>
            ))}
          </tr>
        ));
    });
    return rows.length ? (
      <div className="al-scroll" tabIndex={0}>
        <table>
          <caption>
            {others ? "In the same two years" : topics[topic].label + " · §" + topic}
            {scoped.map((p) => (
              <span key={p.year + p.d.topic}> · Fall {p.year} · {p.d.note}</span>
            ))}
          </caption>
          <thead>
            <tr>
              <th>Measure</th>
              <th>{cite(a)}</th>
              <th>{cite(b)}</th>
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </table>
      </div>
    ) : null;
  }
  return (
    <div
      className="al-pair"
      role="region"
      aria-label={topics[topic].label + " comparison, fall " + a.year + " and fall " + b.year}
      tabIndex={-1}
      id={"compare-" + topic}
    >
      <div>
        {table(false)}
        <p className="al-note">
          Select a number to read its annual report. A dash marks an unavailable figure.
        </p>
        <details>
          <summary>Calculations and sources</summary>
          {[a, b].map((p) => (
            <div key={p.year}>
              <p>
                {cite(p, p.d.period)} · {p.d.source.edition} · §{topic}
              </p>
              <p>
                {topic === "I3"
                  ? `(${number(count(p.d, "2-9"))} + ${number(count(p.d, "10-19"))}) ÷ ${number(p.total)}`
                  : `${number(p.admitted)} ÷ ${number(topic === "C2" ? p.joined : p.applied)}`}{" "}
                = {percent(p.rate)}
              </p>
              {p.yieldRate != null && (
                <p>
                  Yield · {number(p.enrolled)} ÷ {number(p.admitted)} = {percent(p.yieldRate)}
                </p>
              )}
              {p.earlyShare != null && (
                <p>
                  Early share · {number(p.admitted)} ÷ {number(p.all)} = {percent(p.earlyShare)}
                </p>
              )}
              {Object.entries(p.d.fields).map(
                ([name, c]) =>
                  c?.inputs && (
                    <p key={name}>
                      {name} · {c.inputs.map((v) => v.label + " " + number(v.value)).join(" + ")}
                    </p>
                  ),
              )}
              {p.d.note}
            </div>
          ))}
        </details>
      </div>
      {table(true)}
    </div>
  );
}

function Investigation({
  topic,
  series,
  docs,
  latestEdition,
  children,
}: {
  topic: Topic;
  series: Series;
  docs: Observation[];
  latestEdition?: string | null;
  children?: ReactNode;
}) {
  const rows = series[topic],
    first = rows[0],
    latest = rows.at(-1);
  const { id, label: title } = topics[topic];
  const [year, select] = useState(latest?.year),
    [from, compare] = useState<number | null>(rows.length === 2 ? first.year : null),
    [unknown, setUnknown] = useState<string[]>([]);
  const find = (v?: number | null) => rows.find((p) => p.year === v);
  useEffect(() => {
    function restore() {
      const [fragment, a, b] = location.hash.slice(1).split("/");
      if (fragment !== id || !a) return;
      const valid = (yr: number) => rows.some((p) => p.year === yr);
      // "#chapter/base/fall" or "#chapter/fall": keep whichever linked fall exists.
      const shown = [b, a].find((v) => v && valid(+v));
      if (shown) {
        select(+shown);
        compare(b && shown === b && valid(+a) && a !== b ? +a : null);
      }
      // A linked fall outside the series is named, never silently replaced.
      setUnknown([a, b].filter((v): v is string => !!v && !valid(+v)));
      document.getElementById(id)?.scrollIntoView();
    }
    restore();
    window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, [id, rows]);
  if (!docs.length) return null;
  const point = find(year) ?? latest,
    base = find(from);
  function choose(next: number, compareYear = from) {
    setUnknown([]);
    const baseline =
      compareYear === next
        ? point && point.year !== next
          ? point.year
          : (rows.find((p) => p.year !== next)?.year ?? null)
        : compareYear;
    compare(baseline);
    select(next);
    window.history.replaceState(
      window.history.state,
      "",
      "#" + id + "/" + (baseline ? baseline + "/" : "") + next,
    );
  }
  const prompts = perspectives(rows);
  // "Recently" would date older falls to a newer report.
  const recentName = latest && isNewer(latestEdition, latest) ? "Latest reviewed" : "Recently";
  const pair = (name: string, p: Point[] | null) =>
    p && (
      <div>
        <div className="al-cap">{name === "Recently" ? recentName : name}</div>
        <button
          aria-label={p[0].year + " to " + p[1].year + " · Compare " + title}
          onClick={() => choose(p[1].year, p[0].year)}
        >
          {p[0].year} to {p[1].year} ↗
        </button>
        <p>
          {topic === "C21" && "ED acceptance rate · "}
          {percent(p[0].rate)} to {percent(p[1].rate)}{" "}
          {name === "Historically"
            ? `· ${topic === "C2" ? "Students joining" : topic === "I3" ? "Total sections" : "Applications"} went from ${number(topic === "C2" ? p[0].joined : topic === "I3" ? p[0].total : p[0].applied)} to ${number(topic === "C2" ? p[1].joined : topic === "I3" ? p[1].total : p[1].applied)}.`
            : name === "Recently"
              ? `· ${number(topic === "I3" ? p[1].small : p[1].admitted)} of ${number(topic === "C2" ? p[1].joined : topic === "I3" ? p[1].total : p[1].applied)} ${topic === "C2" ? "who joined got in" : topic === "I3" ? "sections had under 20 students" : "applicants got in"} in ${p[1].year}.`
              : `· A change of ${Math.abs((p[1].rate - p[0].rate) * 100).toFixed(1)} percentage points.`}
        </p>
      </div>
    );
  const fields = metrics(topic, rows);
  const why = (yr: number, key: Metric) => absence(docs, topic, yr, key);
  const plot = (keys: Metric[], bars = false) => (
    <Plot
      why={why}
      points={rows}
      keys={keys}
      bars={bars}
      selected={point?.year}
      onPick={(yr) => {
        if (find(yr)) choose(yr);
      }}
    />
  );
  const panel = (heading: string, text: string, keys: Metric[], bars = false) =>
    keys.some((k) => fields.includes(k)) && (
      <div>
        <h3>{heading}</h3>
        <p className="al-note">{text}</p>
        {plot(keys, bars)}
      </div>
    );
  const sizes = [base ?? first, point].filter((p, i, all) => p && all.indexOf(p) === i);
  const max = topic === "I3" ? Math.max(...rows.flatMap((p) => bins.map((k) => count(p.d, k) ?? 0))) : 0;
  const withYield = rows.filter((p) => p.yieldRate != null);
  const groups = rows.filter((p) => p.womenApplied != null && p.womenAdmitted != null);
  const name = {
    C1: "How have first-year admissions changed?",
    C21: point?.earlyShare == null
      ? "How many applied through Early Decision?"
      : "What share of offers came through Early Decision?",
    C2: "How many students got in from the wait list?",
    I3: "How have class sizes changed?",
  }[topic];
  return (
    <section className="al-chapter" id={id}>
      <div className="al-cap">
        {title} · §{topic}
      </div>
      <h2>{point && rows.length > 1 ? name : title}</h2>
      {children}
      {!point ? (
        <p>
          {docs[0].reason ?? "There is no comparable rate in these reports."}{" "}
          <a href={annualHref(docs[0])}>Read the annual response →</a>
        </p>
      ) : (
        <>
          {topic === "C21" && (
            <p>
              For fall {point.year},{" "}
              {point.earlyShare != null && point.allSource ? (
                <>
                  {cite(point, number(point.admitted))} of{" "}
                  <a href={annualHref(point.allSource)}>{number(point.all)}</a> first-year offers came
                  through Early Decision ({percent(point.earlyShare)}).
                </>
              ) : (
                <>
                  {cite(point, number(point.applied))} applied through Early Decision and{" "}
                  {number(point.admitted)} got in ({percent(point.rate)}).
                </>
              )}
            </p>
          )}
          {topic === "C21" && (
            <p>
              Early Decision is usually binding. Recruited athletes and institutional priorities can affect
              who applies early. These group rates cannot tell you how applying early would change your
              chances. <a href="#al-cost">Check the cost first →</a>
            </p>
          )}
          {topic === "C2" && (
            <p>
              For fall {point.year}, {cite(point, number(point.admitted) + " of " + number(point.joined))}{" "}
              {point.joined === 1 ? "student" : "students"} who joined the wait list got in (
              {percent(point.rate)}).
            </p>
          )}
          {topic === "C2" && (
            <p>
              If you’re waiting, ask about housing and aid, and keep track of deadlines at a college that
              has already admitted you.
            </p>
          )}
          {topic === "I3" && (
            <p>
              A lecture and a seminar each count once. The share of small sections can differ from the share
              of a student’s time spent in them. Labs reported as subsections are separate.
            </p>
          )}
          {rows.length > 2 && (
            <div className="al-perspectives">
              {pair("Recently", prompts.recent)}
              {pair("Historically", prompts.span)}
              {pair("Largest annual change", prompts.unusual)}
            </div>
          )}
          {rows.length > 1 && (
            <div className="al-tools" role="group" aria-label={title + " years"}>
              <button
                aria-label={"Earlier fall · " + title}
                aria-disabled={point === first}
                onClick={() => {
                  if (point !== first) choose(rows[rows.indexOf(point) - 1].year);
                }}
              >
                ←
              </button>
              <select
                autoComplete="off"
                name={id + "-fall"}
                aria-label={"Inspect fall · " + title}
                value={point.year}
                onChange={(e) => choose(+e.target.value)}
              >
                {rows.map((p) => (
                  <option value={p.year} key={p.year}>
                    Fall {p.year}
                  </option>
                ))}
              </select>
              <button
                aria-label={"Later fall · " + title}
                aria-disabled={point === latest}
                onClick={() => {
                  if (point !== latest) choose(rows[rows.indexOf(point) + 1].year);
                }}
              >
                →
              </button>
              <button
                aria-label={"Compare years · " + title}
                aria-expanded={!!base}
                onClick={() => choose(point.year, base ? null : first.year)}
              >
                Compare years
              </button>
              {base && (
                <>
                  <label>
                    with{" "}
                    <select
                      autoComplete="off"
                      name={id + "-baseline"}
                      aria-label={"Baseline fall · " + title}
                      value={base.year}
                      onChange={(e) => choose(point.year, +e.target.value)}
                    >
                      {rows
                        .filter((p) => p !== point)
                        .map((p) => (
                          <option value={p.year} key={p.year}>
                            Fall {p.year}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    aria-label={"See tables · " + title}
                    onClick={() => document.getElementById("compare-" + topic)?.focus()}
                  >
                    See tables ↓
                  </button>
                </>
              )}
            </div>
          )}
          <div className="al-read" role="status" aria-atomic="true">
            <strong>Fall {point.year}</strong>
            {fields
              .filter((k) => !k.startsWith("women"))
              .map((k) => (
                <span key={k}>
                  {label(topic, k)} <b>{display(point, k)}</b>
                </span>
              ))}
            {cite(point, "Read §" + topic + " →")}
            {unknown.length > 0 && (
              <p className="al-unknown">
                {unknown
                  .map((v) =>
                    /^\d{4}$/.test(v)
                      ? `Fall ${v} · ${absences[fallAbsence(docs, topic, +v)]}.`
                      : "That fall isn’t in this series.",
                  )
                  .join(" ")}{" "}
                Showing fall {point.year}
                {base ? " compared with fall " + base.year : ""}.
              </p>
            )}
          </div>
          {point.d.note && <p className="al-note">{point.d.note}</p>}
          {point.d.fields.enrolled?.status === "Conflict" && (
            <p>Enrollment counts disagree. We’ve left yield blank for this fall.</p>
          )}
          {rows.length > 2 ? (
            <>
              {topic === "C1" && (
                <>
                  <Plot
                    why={why}
                    points={rows}
                    keys={["applied", "admitted", "enrolled"]}
                    selected={point.year}
                    baseline={base ?? first}
                    onPick={(yr) => {
                      if (find(yr)) choose(yr);
                    }}
                  />
                  <p className="al-note">
                    Change from fall {(base ?? first).year} to fall {point.year}. Enrollment measures who
                    arrived. The college’s intended capacity is unknown. Breaks mark missing or disputed
                    counts.{" "}
                    {!(base ?? first).enrolled &&
                      "Choose a baseline with a positive enrollment count to compare class growth."}
                  </p>
                  <div className="al-pair">
                    {panel("Share of applicants admitted", "Acceptance rate · offers ÷ applicants", ["rate"])}
                    {panel("Share of admitted students who enrolled", "Yield · enrolled students ÷ offers", ["yieldRate"])}
                  </div>
                  {withYield.length > 1 && (
                    <p>
                      Of every 100 students offered a place, about {Math.round(withYield[0].yieldRate! * 100)}{" "}
                      enrolled in {cite(withYield[0])} and {Math.round(withYield.at(-1)!.yieldRate! * 100)} in{" "}
                      {cite(withYield.at(-1)!)}. Yield tells you how often students took up an offer.
                    </p>
                  )}
                  {groups.length >= 3 && (
                    <>
                      <h3>Who applied and who got in?</h3>
                      <p>
                        In {cite(groups.at(-1)!)}, women accounted for {percent(groups.at(-1)!.womenApplied)}{" "}
                        of applicants and {percent(groups.at(-1)!.womenAdmitted)} of offers. Only reports with
                        the same two groups behind both totals appear here.
                      </p>
                      <div className="al-pair">
                        {panel("Women among applicants", "Women ÷ all first-year applicants", ["womenApplied"])}
                        {panel("Women among admitted students", "Women admitted ÷ all admitted students", ["womenAdmitted"])}
                      </div>
                    </>
                  )}
                </>
              )}
              {topic === "C21" && (
                <>
                  {panel(
                    "Early Decision’s share of offers",
                    "Early Decision offers ÷ all first-year offers for the same entering class",
                    ["earlyShare"],
                    true,
                  )}
                  <div className="al-pair">
                    {panel(
                      "Early Decision applications and offers",
                      "Outline shows applicants. Solid ink shows offers.",
                      ["applied", "admitted"],
                      true,
                    )}
                    {panel(
                      "Early Decision acceptance rate",
                      "Early Decision offers ÷ Early Decision applicants",
                      ["rate"],
                    )}
                  </div>
                </>
              )}
              {topic === "C2" && (
                <div className="al-pair">
                  {panel("Students who joined the wait list", "Students accepting a place on the list", [
                    "joined",
                  ], true)}
                  {panel("Share admitted from the wait list", "Admitted from the list ÷ students who joined", [
                    "rate",
                  ])}
                </div>
              )}
              {topic === "I3" &&
                panel("Share of sections with fewer than 20 students", "Sections with 2–19 students ÷ all undergraduate sections", [
                  "rate",
                ])}
            </>
          ) : (
            rows.length === 2 && (
              <p>
                We have two observations, {cite(first)} and {cite(latest!)}.{" "}
                {latest!.year - first.year > 1 ? "The intervening years are missing." : ""}
              </p>
            )
          )}
          {topic === "I3" && (
            <div className="al-pair">
              {sizes.map((p) => (
                <div key={p!.year}>
                  <h3>
                    {cite(p!)} · {percent(p!.rate)} under 20
                  </h3>
                  <Distribution point={p!} max={max} />
                </div>
              ))}
            </div>
          )}
          {base && <Comparison topic={topic} series={series} a={base} b={point} />}
          <details>
            <summary>Chart data and annual reports · {rows.length} falls</summary>
            <div className="al-scroll" tabIndex={0}>
              <table>
                <caption>{title} · calculated percentages</caption>
                <thead>
                  <tr>
                    <th>Fall</th>
                    {fields.map((k) => (
                      <th key={k}>{label(topic, k)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.year}>
                      <th scope="row">{cite(p)}{septemberOnly(p.d.note) && " · September admits only"}</th>
                      {fields.map((k) => (
                        <td key={k}>
                          {display(p, k)}
                          {p.d.fields[k]?.status === "Calculated" ? "*" : ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              * Total calculated from reported groups. A dash marks an unavailable figure. See the source
              ledger for the underlying responses.
            </p>
          </details>
        </>
      )}
      <Library almanac records={docs} />
    </section>
  );
}

// One set of links in the document. Wider layouts and no-script readers
// get the full controls, narrow layouts can disclose them in place.
export function AlmanacToggle({ panel }: { panel: "actions" | "sections" }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <button
      type="button"
      className={"al-toggle al-toggle-" + panel}
      aria-expanded={expanded}
      aria-controls={"al-" + panel}
      onClick={() => setExpanded(!expanded)}
    >
      {panel === "actions" ? "Save & share" : "Sections"}
      <svg width="13" height="8" viewBox="0 0 13 8" fill="none" aria-hidden="true">
        <path d="m1 1 5.5 5.5L12 1" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </button>
  );
}

export function Almanac({
  records,
  links,
  admissions,
  latestEdition,
}: {
  records: Observation[];
  links: ReactNode;
  admissions: ReactNode;
  // The newest report year linked on the page, e.g. "2025-26".
  latestEdition?: string | null;
}) {
  const series = Object.fromEntries(topicKeys.map((t) => [t, observations(records, t)])) as Series;
  const disputed = records.filter(
    (d) => d.topic === "C21" && d.share == null && d.reason && d.withhold?.length,
  );
  const qualification = disputed.length ? (
    <div role="note" className="al-caution">
      <strong>Which class do these reports describe?</strong>
      {[...new Set(disputed.map((d) => d.reason))].map((reason) => (
        <p key={reason}>{reason}</p>
      ))}
      {disputed.map((d) => (
        <a key={d.id} href={annualHref(d)}>
          {d.source.edition} · §C21 →
        </a>
      ))}
    </div>
  ) : null;
  return (
    <div className="al-body">
      <Opening series={series} records={records} latestEdition={latestEdition} />
      {links}
      {topicKeys.map((t) => (
        <Fragment key={t}>
          <Investigation
            topic={t}
            series={series}
            docs={records.filter((d) => d.topic === t)}
            latestEdition={latestEdition}
          >
            {t === "C21" ? qualification : null}
          </Investigation>
          {t === "C2" && admissions}
        </Fragment>
      ))}
      <a className="cd-btn cd-btn--ghost" href={"/schools/" + records[0].school + "/history.xlsx"}>
        Download histories in Excel
      </a>
    </div>
  );
}
