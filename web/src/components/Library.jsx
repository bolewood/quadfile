"use client";
import "./library.css";
import { formatTrendValue } from "@/lib/rate-trend";
import { csvEscape } from "@/lib/csv";
import React, { useState, useRef } from "react";

import { septemberOnly, annualHref, questionTarget } from "@/lib/annual-links";
import { observations, topics as chapters } from "@/lib/almanac";

// Return from an annual response to the same chapter, and to its fall when
// that fall is a point in the reviewed series.
function chapterHref(d) {
  const chapter = chapters[d.topic];
  if (!chapter) return null;
  const point = observations([d], d.topic)[0];
  return {
    href: "/schools/" + d.school + "#" + chapter.id + (point ? "/" + point.year : ""),
    text: point ? "Compare fall " + point.year + " with other years →" : "Compare other years →",
  };
}
import { RateTrendChart } from "@/components/RateTrendChart";

const titles = { C1: "Admissions", I3: "Class size", C2: "Wait list", C21: "Early Decision" };
const base = (d) => (d.topic === "C2" ? "joined" : "applied");
const year = (d) => parseInt(d.source.edition);
const percent = (d) => (d.share == null ? "—" : formatTrendValue(d.share, "pct"));
const count = (d, key) =>
  d.fields[key]?.value?.toLocaleString("en-US") ?? d.fields[key]?.status ?? "See form";
const sizes = ["2-9", "10-19", "20-29", "30-39", "40-49", "50-99", "100+"];
const classSize = (d) => d.topic === "I3";
const headings = (d) =>
  classSize(d)
    ? { ...Object.fromEntries(sizes.map((k) => [k, k.replace("-", "–")])), total: "Total" }
    : d.topic === "C1"
      ? { applied: "Applied", admitted: "Admitted", enrolled: "Enrolled" }
      : d.topic === "C21"
        ? { applied: "Applied", admitted: "Admitted" }
        : { offered: "Offered a place", joined: "Joined", admitted: "Admitted" };
const small = (d) => (d.fields["2-9"].value + d.fields["10-19"].value).toLocaleString("en-US");
const operands = (d) => (classSize(d) ? ["2-9", "10-19", "total"] : ["admitted", base(d)]);

const periodOf = (d) => d.period;
const hasSum = (d) => operands(d).some((k) => d.fields[k]?.status === "Calculated");
function Evidence({ field, title, almanac }) {
  const parts = field.inputs;
  if (almanac && !parts?.length)
    return (
      <p>
        {title} · {field.value?.toLocaleString("en-US")} · {field.status}
      </p>
    );
  return (
    <details open={field.status === "Calculated"}>
      <summary>
        {title} · {field.value?.toLocaleString("en-US")} · {field.status}
      </summary>
      {parts && (
        <>
          <p className="num">
            {parts.map((f) => f.value.toLocaleString("en-US")).join(" + ")} ={" "}
            {parts.reduce((n, f) => n + f.value, 0).toLocaleString("en-US")}
          </p>
          {parts.map((f) => (
            <p key={f.pointer}>
              {f.label} · <strong>{f.value.toLocaleString("en-US")}</strong>
            </p>
          ))}
        </>
      )}
    </details>
  );
}

function Source({ d, showReport, almanac }) {
  const columns = headings(d);
  const url = d.source.source_url?.split("#")[0];
  return (
    <>
      <small>
        Common Data Set · {d.source.edition} · §{d.topic}
      </small>
      <h2 id={"source-" + d.topic}>{d.source.institution}</h2>

      {d.reason ? (
        <p className="note">{d.reason}</p>
      ) : (
        <div className="note">
          <strong>How we calculated the share</strong>
          <p className="num">
            {classSize(d) ? (
              <>
                ({count(d, "2-9")} + {count(d, "10-19")}) ÷ {count(d, "total")}
              </>
            ) : (
              <>
                {count(d, "admitted")} admitted ÷ {count(d, base(d))} {base(d)}
              </>
            )}{" "}
            = {percent(d)}
          </p>
          {operands(d).map((k) => (
            <Evidence almanac={almanac} key={k} title={columns[k]} field={d.fields[k]} />
          ))}
        </div>
      )}
      {d.note && <p>{d.note}</p>}
      {showReport && <a href={annualHref(d)}>Read the {d.source.edition} Common Data Set →</a>}
      <h3>Check the original</h3>
      <p>
        {d.period || d.source.edition} · §{d.topic}
      </p>
      {/^https?:\/\//i.test(url) &&
        d.pages.map((page) => (
          <a key={page} href={url + "#page=" + page} target="_blank" rel="noreferrer">
            PDF page {page} ↗
          </a>
        ))}
      {d.locations?.length > 0 && (
        <p>
          {/^https?:\/\//i.test(url) && (
            <a href={url} target="_blank" rel="noreferrer">
              Original document ↗
            </a>
          )}
          {" · "}
          {d.locations.join(" · ")}
        </p>
      )}
      {Object.entries(d.fields).map(([key, f]) => (
        <p key={key}>
          {columns[key] || "Policy"} · {count(d, key)}
          {f.inputs && (d.reason || !operands(d).includes(key)) && (
            <span> ({f.inputs.map((i) => i.label + " " + i.value).join(" + ")})</span>
          )}
        </p>
      ))}
      <details>
        <summary>Document identity</summary>
        <p>Quadfile {d.id}</p>
        <p>Source SHA-256 {d.source.source_sha256}</p>
        <p>Edition SHA-256 {d.editionHash}</p>
        <code>{d.path}</code>
        {Object.entries(d.fields).map(([key, f]) =>
          [f, ...(f.inputs ?? [])].map(
            (part) =>
              part.pointer && (
                <p key={part.pointer}>
                  {columns[key] || "Policy"} · {part.label ? part.label + " · " : ""}
                  <code>{part.pointer}</code>
                </p>
              ),
          ),
        )}
      </details>
      <h3>Take a copy</h3>
      <Export docs={[d]} />
    </>
  );
}

function Export({ docs }) {
  const classes = classSize(docs[0]),
    columns = headings(docs[0]),
    title = titles[docs[0].topic];
  const rows = docs.map((r) => ({
    ...r,
    formula: r.share == null ? null : classes ? "(2-9 count + 10-19 count) / total" : "admitted / " + base(r),
  }));
  const file =
    docs[0].school +
    "-" +
    title.toLowerCase().replaceAll(" ", "-") +
    (docs.length === 1 ? "-" + year(docs[0]) : "");
  const keys = Object.keys(columns);
  const csv = [
    [
      "school",
      "report",
      "period",
      ...keys,
      ...keys.map((k) => k + "_status"),
      classes ? "share_of_sections_2_to_19" : "admitted_divided_by_" + base(docs[0]),
      "why_unavailable",
      "physical_pages",
      docs.some((r) => r.locations) ? "source_sha256" : "pdf_sha256",
      "edition_sha256",
      "question_pointer",
      "source_url",
      "source_locations",
      "note",
    ],
    ...rows.map((r) => [
      r.school,
      r.source.edition,
      r.period,
      ...keys.map((k) => r.fields[k]?.value),
      ...keys.map((k) => r.fields[k]?.status ?? "See form"),
      r.share,
      r.reason,
      r.pages.join(" / "),
      r.source.source_sha256,
      r.editionHash,
      r.path,
      r.source.source_url,
      r.locations?.join(" | "),
      r.note,
    ]),
  ]
    .map((row) => row.map((cell) => csvEscape(cell == null ? null : String(cell))).join(","))
    .join("\r\n");
  return (
    <>
      <a
        className="cd-btn cd-btn--ghost"
        download={file + ".csv"}
        href={"data:text/csv;charset=utf-8," + encodeURIComponent(csv)}
      >
        {title} CSV
      </a>
      <a
        className="cd-btn cd-btn--ghost"
        download={file + ".json"}
        href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(rows, null, 2))}
      >
        {title} JSON
      </a>
    </>
  );
}

function History({ docs, inspect, onYear }) {
  const classes = classSize(docs[0]);
  const points = docs
    .filter((d) => d.share != null)
    .reverse()
    .map((d) => ({
      yearStart: year(d),
      value: d.share,
      detail: classes
        ? small(d) + " of " + count(d, "total")
        : count(d, "admitted") + " of " + count(d, base(d)),
    }));
  if (!points.length) return null;
  const first = year(docs.at(-1)),
    last = year(docs[0]);
  const byYear = new Map(docs.map((d) => [year(d), d]));
  const slots = Array.from({ length: last - first + 1 }, (_, i) => {
    const yearStart = i + first,
      d = byYear.get(yearStart);
    return { yearStart, gap: d?.share != null ? null : { hasReport: !!d } };
  });
  return (
    <RateTrendChart
      dek={
        classes
          ? "Share of undergraduate sections with 2–19 students"
          : docs[0].topic === "C1"
            ? "First-year acceptance rate"
            : docs[0].topic === "C21"
              ? "Early Decision acceptance rate"
              : "Of the students who joined, what share got in?"
      }
      slots={slots}
      series={[
        {
          key: "share",
          name: classes ? "2–19 students" : "Admitted",
          tone: "ink",
          marker: "circle",
          points,
        },
      ]}
      format="pct"
      domain="zero"
      yearLabel={classes ? "Fall term" : undefined}
      onYear={onYear}
      onSource={(y) => inspect(byYear.get(y))}
      ariaLabel={points
        .map((p) => p.yearStart + " · " + p.detail + (classes ? " sections with 2–19 students" : " admitted"))
        .join(". ")}
      footnote={
        "We can calculate a share for " +
        points.length +
        " of " +
        docs.length +
        " reports here. Gaps mark years without a comparable figure."
      }
    />
  );
}

function Story({ docs, inspect }) {
  const [latest, previous] = docs;
  const joined = latest.fields.joined?.value,
    admitted = latest.fields.admitted?.value;
  const fact = (d) => (
    <button onClick={() => inspect(d)}>
      {count(d, "admitted")} of {count(d, "joined")} ({percent(d)})
    </button>
  );
  if (
    latest.reason &&
    admitted != null &&
    joined == null &&
    previous?.fields.admitted?.value != null &&
    previous?.fields.joined?.value == null
  )
    return (
      <p className="lead">
        The college reported{" "}
        <button onClick={() => inspect(latest)}>
          {count(latest, "admitted")} wait-list admissions in {latest.source.edition}
        </button>{" "}
        and{" "}
        <button onClick={() => inspect(previous)}>
          {count(previous, "admitted")} in {previous.source.edition}
        </button>
        . Without the number who joined each list, we can’t say which group had a higher admission rate.
      </p>
    );
  if (latest.reason)
    return (
      <p className="lead">
        The <button onClick={() => inspect(latest)}>{latest.source.edition} report</button>{" "}
        {admitted != null
          ? "lists " + count(latest, "admitted") + " students admitted from the wait list."
          : joined != null
            ? "lists " + count(latest, "joined") + " students who joined."
            : "doesn’t give us a comparable rate."}{" "}
        {latest.reason}
      </p>
    );
  return (
    <p className="lead">
      Of the students who joined the wait list for fall {year(latest)}, the college admitted {fact(latest)}.{" "}
      {previous?.share != null && (
        <>
          For fall {year(previous)}, it admitted {fact(previous)}.
        </>
      )}
    </p>
  );
}

function ClassStory({ docs, inspect }) {
  const d = docs[0];
  return (
    <p className="lead">
      {d.reason ? (
        <>
          <button onClick={() => inspect(d)}>The {d.source.edition} report</button> has no comparable share.{" "}
          {d.reason}
        </>
      ) : (
        <>
          In fall {year(d)},{" "}
          <button onClick={() => inspect(d)}>
            {small(d)} of {count(d, "total")} sections ({percent(d)})
          </button>{" "}
          had 2–19 students.
        </>
      )}{" "}
      Each section counts once. A lecture with 200 students and a seminar with eight carry the same weight.
    </p>
  );
}

function Distribution({ docs, inspect, selected, onYear }) {
  const d = docs.find((r) => year(r) === selected);
  if (!d)
    return (
      <aside>
        <h2>{selected}</h2>No report for this year in the collection.
      </aside>
    );
  const max = Math.max(1, ...docs.flatMap((r) => sizes.map((k) => r.fields[k]?.value ?? 0)));
  return (
    <aside className="distribution">
      {docs.some((r) => r.share != null) ? (
        <strong>Section sizes · {d.source.edition}</strong>
      ) : (
        <label>
          Section sizes{" "}
          <select value={year(d)} onChange={(e) => onYear(Number(e.target.value))}>
            {docs.map((r) => (
              <option key={r.id} value={year(r)}>
                {r.source.edition}
              </option>
            ))}
          </select>
        </label>
      )}
      <p>Students per section · Section count</p>
      {sizes.map((k) => (
        <div key={k}>
          <span>{headings(d)[k]}</span>
          <i style={{ width: (100 * (d.fields[k]?.value ?? 0)) / max + "%" }} />
          {count(d, k)}
        </div>
      ))}
      <p>Bar lengths use the same scale across years at this college.</p>
      <button onClick={() => inspect(d)}>See the source ↗</button>
    </aside>
  );
}

function Summary({ docs, inspect }) {
  const d = docs[0];
  if (classSize(d)) return <ClassStory docs={docs} inspect={inspect} />;
  if (d.topic === "C2") return <Story docs={docs} inspect={inspect} />;
  const oldest = docs.findLast((row) => row.share != null);
  if (d.reason && d.fields.admitted?.value != null && d.fields.applied?.value != null)
    return (
      <p className="lead">
        The <button onClick={() => inspect(d)}>{d.source.edition} report</button> lists {count(d, "applied")}{" "}
        applications and {count(d, "admitted")} admissions
        {periodOf(d) && <> for “{periodOf(d)}”</>}. {d.reason}
      </p>
    );
  return (
    <p className="lead">
      {d.reason ? (
        <>
          <button onClick={() => inspect(d)}>{d.source.edition} report</button> · {d.reason}
        </>
      ) : (
        <>
          In fall {year(d)}, the college admitted{" "}
          <button onClick={() => inspect(d)}>
            {count(d, "admitted")} of {count(d, "applied")}{" "}
            {d.topic === "C21" ? "Early Decision" : "first-year"} applicants ({percent(d)})
          </button>
          .
          {d.fields.enrolled?.value != null &&
            d.fields.enrolled.value <= d.fields.admitted.value &&
            " Of those, " +
              count(d, "enrolled") +
              " enrolled" +
              (d.fields.enrolled.status === "Calculated" ? " (calculated from the reported groups)." : ".")}
          {hasSum(d) && " We added the reported groups to calculate totals."}
          {oldest && year(d) - year(oldest) >= 5 && (
            <>
              {" "}
              In fall {year(oldest)}, it admitted{" "}
              <button onClick={() => inspect(oldest)}>
                {count(oldest, "admitted")} of {count(oldest, "applied")} ({percent(oldest)})
              </button>
              {hasSum(oldest) ? " using totals calculated from the reported groups" : ""}.
            </>
          )}
        </>
      )}
    </p>
  );
}

export default function Library({ records, annual = false, almanac = false }) {
  const available = Object.keys(titles).filter((key) => records.some((r) => r.topic === key));
  const [selectedTopic, change] = useState(available[0]),
    [source, setSource] = useState(null),
    [selected, setYear] = useState(null);
  const dialog = useRef();
  function inspect(d) {
    setSource(d);
    dialog.current.showModal();
    dialog.current.scrollTop = 0;
  }
  const topic = available.includes(selectedTopic) ? selectedTopic : available[0];
  const docs = records.filter((d) => d.topic === topic);
  const classes = topic === "I3",
    columns = headings(docs[0]);
  const ledger = !annual && (
    <>
      <table className="ledger">
        <thead>
          <tr>
            <th>Report</th>
            {Object.values(columns).map((n) => (
              <th key={n}>{n}</th>
            ))}
            <th>{classes ? "2–19 share" : "Share admitted"}</th>
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => (
            <tr key={d.id}>
              <th scope="row">
                <a
                  href={
                    almanac ? annualHref(d) : "/schools/" + d.school + "/" + d.source.edition + "#library"
                  }
                >
                  {d.source.edition}
                </a>{" "}
                <button onClick={() => inspect(d)} aria-label={"See source for " + d.source.edition}>
                  See source
                </button>
                {periodOf(d) && (almanac || !periodOf(d).includes(String(year(d)))) && (
                  <span>{periodOf(d)}</span>
                )}
                {septemberOnly(d.note) && <span>September admits only</span>}
              </th>
              {Object.keys(columns).map((k) => (
                <td data-label={columns[k]} key={k}>
                  {d.fields[k]?.status === "Calculated" ? (
                    <button onClick={() => inspect(d)}>
                      {count(d, k)}
                      <span>Calculated</span>
                    </button>
                  ) : (
                    count(d, k)
                  )}
                </td>
              ))}
              <td data-label={classes ? "2–19 share" : "Share admitted"}>
                {d.reason || d.share == null ? (
                  <button onClick={() => inspect(d)}>{classes ? "Why no share?" : "Why no rate?"}</button>
                ) : (
                  <button onClick={() => inspect(d)}>{percent(d)}</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="key">
        Blank means the edition contains an empty answer. N/A is the recorded entry. “See form” means we
        couldn’t identify a comparable value. A printed zero stays zero.
      </p>
      <Export docs={docs} />
    </>
  );
  const chapter = almanac && !annual;
  return (
    <section id={chapter ? undefined : "library"} className="qf-library">
      {!chapter && (
        <>
          <small>Common Data Set</small>
          <h2>{annual ? "Inside this report" : "Through the years"}</h2>
        </>
      )}
      {annual ? (
        <>
          <div className="annual">
            {almanac
              ? records.map((d) => {
                  const id = questionTarget(d.editionHash, d.path);
                  return (
                    <article key={d.id + d.topic} id={id ?? undefined} tabIndex={-1}>
                      <h3>
                        {titles[d.topic]} · §{d.topic}
                      </h3>
                      <p>{d.period}</p>
                      {d.reason ? (
                        <p>{d.reason}</p>
                      ) : d.share != null ? (
                        <p className="lead">
                          {classSize(d) ? (
                            <>
                              {small(d)} of {count(d, "total")} sections had fewer than 20 students
                            </>
                          ) : (
                            <>
                              {count(d, "admitted")} admitted of {count(d, base(d))} who {base(d)}
                            </>
                          )}{" "}
                          ({percent(d)}, calculated).
                        </p>
                      ) : null}
                      {d.note && <p>{d.note}</p>}
                      <table aria-label={titles[d.topic] + " counts"}>
                        <tbody>
                          {Object.entries(headings(d)).map(([key, title]) => (
                            <tr key={key}>
                              <th scope="row">{title}</th>
                              <td>
                                {d.fields[key]?.status === "Calculated" ? "Calculated · " : ""}
                                {count(d, key)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <button onClick={() => inspect(d)}>See the source · {d.topic}</button>
                      {chapterHref(d) && (
                        <a className="al-return" href={chapterHref(d).href}>
                          {chapterHref(d).text}
                        </a>
                      )}
                    </article>
                  );
                })
              : records.map((d) => (
                  <article key={d.id + d.topic}>
                    <h3>{titles[d.topic]}</h3>
                    <Summary docs={[d]} inspect={inspect} />
                    <button onClick={() => inspect(d)}>See the source · {d.topic}</button>
                  </article>
                ))}{" "}
          </div>
          <a href={"/schools/" + docs[0].school + "#library"}>Compare years at this college →</a>
        </>
      ) : (
        <>
          {!almanac && (
            <>
              <nav aria-label="Compare years">
                {available.map((key) => (
                  <button
                    key={key}
                    aria-pressed={key === topic}
                    onClick={() => {
                      change(key);
                      setYear(null);
                    }}
                  >
                    {titles[key]}
                  </button>
                ))}
              </nav>
              <Summary docs={docs} inspect={inspect} />
              <div className={docs.some((d) => d.share != null) ? "shelf" : "compact"}>
                <History onYear={setYear} key={topic} docs={docs} inspect={inspect} />
                {classes ? (
                  <Distribution
                    selected={selected ?? year(docs[0])}
                    onYear={setYear}
                    docs={docs}
                    inspect={inspect}
                  />
                ) : topic === "C2" ? (
                  <aside>
                    <small>At the reference desk</small>
                    {docs[0].fields.policy?.value === "No" ? (
                      <>
                        <h2>Check this year’s policy</h2>
                        <p>
                          The school answered No in the latest report here. Check with admissions about this
                          year’s options before making plans.
                        </p>
                      </>
                    ) : (
                      <>
                        <h2>Should I stay on the list?</h2>
                        <p>
                          Would you still choose this school if a place opened in June? Ask when you’d hear
                          back and whether aid and housing would still be available.
                        </p>
                        <p>
                          Keep track of deadlines at a college that has already offered you a place. Past
                          results can’t tell you your own chances.
                        </p>
                      </>
                    )}
                  </aside>
                ) : (
                  <aside>
                    <small>At the reference desk</small>
                    <p>
                      {topic === "C21"
                        ? "Early Decision is usually binding. The people who apply early may differ from other applicants. Comparing these rates can’t tell you how applying early would change your own chances."
                        : "The acceptance rate uses everyone admitted, including students who enrolled elsewhere. The enrollment count tells you how many students started here."}
                    </p>
                  </aside>
                )}
              </div>
              <h3>
                {classes
                  ? "Sections with undergraduates, excluding separately reported subsections"
                  : "Follow each class"}
              </h3>
              {topic === "C1" && (
                <p>
                  Choose a calculated count to see the addition. Other numbers in the three count columns come
                  directly from the report. A conflict leaves that count open for review.
                </p>
              )}
            </>
          )}
          {almanac ? (
            <details className="al-ledger">
              <summary>
                All {docs.length} reports · counts, calculations &amp; sources · §{topic}
              </summary>
              {ledger}
            </details>
          ) : (
            ledger
          )}
        </>
      )}
      {!chapter && (
        <a className="cd-btn cd-btn--ghost" href={"/schools/" + records[0].school + "/history.xlsx"}>
          Download histories in Excel
        </a>
      )}
      <dialog ref={dialog} aria-labelledby={"source-" + source?.topic}>
        <form method="dialog">
          <button className="cd-btn">Close</button>
        </form>
        {source && (
          <Source key={source.id + source.topic} almanac={almanac} showReport={chapter} d={source} />
        )}
      </dialog>
    </section>
  );
}
