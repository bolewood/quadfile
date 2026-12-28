import { createContext, useContext, type ReactNode } from "react";
import {
  amount,
  amounts,
  balanced,
  comparablePower,
  movement,
  noun,
  openingGap,
  type Finance,
  type PeerGroup,
  type View,
  type Year,
} from "./finance-model";

// Numbered notes for the college finance page. The list below is the one record of
// which notes the current year, view and peer group need and where each is cited, so
// numbers, links and return links can't drift apart.
export type NoteKey =
  | "source" | "revenue" | "difference" | "bridge" | "previous" | "residual" | "distribution" | "peers" | "prices";
type Place = "top" | "flow" | "position" | "endowment" | "peers" | "power";
type Citation = { note: NoteKey; at: Place };
export type Note = { key: NoteKey; places: Place[]; body: ReactNode };

const PLACES: Record<Place, string> = {
  top: "Fiscal year",
  flow: "Diagram",
  position: "Balance sheet",
  endowment: "Endowment",
  peers: "Peers",
  power: "Inflation",
};
const NAMES: Record<NoteKey, string> = {
  source: "federal source",
  revenue: "what counts as revenue",
  difference: "how to read the diagram",
  bridge: "what this change covers",
  previous: "source of the earlier balance",
  residual: "other changes",
  distribution: "what distributions include",
  peers: "how peers are chosen",
  prices: "consumer prices",
};

export const hasEndowment = (year: Year) =>
  year.endowment || Object.keys(year.items).some((code) => code.startsWith("F2H") && amount(year, code) != null);

/** The balance sheet lines that explain the change in net assets, or null when one is missing. */
export const bridgeAmounts = (year: Year) =>
  year.bridge ? amounts(year, ["F2B05", "F2B06", "F2B01", "F2B02", "F2B03", "F2B07"]) : null;

/** Every citation on the page, in reading order. */
function citations(finance: Finance, year: Year, view: View, group: PeerGroup): Citation[] {
  const list: Citation[] = [];
  const cite = (at: Place, note: NoteKey, when: unknown) => { if (when) list.push({ note, at }); };
  const mode = year[view];
  const drawn = mode != null && balanced(mode);
  const endowed = finance.years.some(hasEndowment);
  cite("top", "source", true);
  cite("flow", "revenue", drawn);
  cite("flow", "difference", drawn);
  cite("flow", "source", true);
  cite("position", "bridge", bridgeAmounts(year));
  cite("position", "source", true);
  if (!endowed) return list;
  cite("endowment", "previous", openingGap(finance, year)?.gap);
  cite("endowment", "residual", movement(year));
  cite("endowment", "distribution", year.ratios.distribution.value != null);
  cite("endowment", "source", true);
  if (finance.years.some((y) => y.peers)) {
    cite("peers", "peers", year.peers?.[group]);
    cite("peers", "source", true);
  }
  const power = comparablePower(finance, year);
  cite("power", "previous", power);
  cite("power", "prices", power);
  return list;
}

function FinanceFile({ year }: { year: Year }) {
  return (
    <>
      <a href={year.source.url} target="_blank" rel="noopener">
        Fiscal {year.fy} federal finance data (ZIP, opens in a new tab)
      </a>
      , file {year.source.member}, record {year.source.record}
    </>
  );
}

function body(key: NoteKey, finance: Finance, year: Year, view: View): ReactNode {
  const school = noun(finance.name);
  const returns = amount(year, "F2D10");
  const before = finance.years.find((y) => y.fy === year.fy - 1);
  switch (key) {
    case "source":
      return <><FinanceFile year={year} />. {year.source.status.replace(/\.?$/, ".")} The {school} reported these figures to the federal government through IPEDS, separately from its Common Data Set.</>;
    case "revenue":
      return `${returns == null ? "" : `Investment returns can include ${returns < 0 ? "losses" : "gains"} on investments the ${school} still owns. `}Tuition is net of the scholarships applied to it, and donors may restrict how gifts are used.`;
    case "difference":
      return `${year[view]?.difference ? "The band marked “Balancing difference” makes both sides of the diagram match. It isn’t money earned, spent, saved or borrowed. " : ""}The filing doesn’t say which dollars paid for which expense.`;
    case "bridge":
      return "The change in net assets covers the full filing, including investment returns, whichever setting you choose for the diagram.";
    case "previous":
      return before && <><FinanceFile year={before} />, for the closing balance of fiscal {before.fy}.</>;
    case "residual":
      return "“Other changes” is what’s left after gifts, investment returns and distributions. The filing doesn’t say what caused it.";
    case "distribution":
      return "Distributions can include one-time uses. The filing doesn’t say how much the board normally plans to spend.";
    case "peers":
      return "Peers are chosen fresh each year, so the median doesn’t follow the same colleges over time. Their figures come from the same federal release.";
    case "prices":
      return `Consumer prices (CPI-U, US city average) can rise faster or slower than a ${school}’s own costs.`;
  }
}

/** Notes numbered by first citation, for the figures on screen now. */
export function financeNotes(finance: Finance, year: Year, view: View, group: PeerGroup): Note[] {
  const notes = new Map<NoteKey, Note>();
  for (const { note, at } of citations(finance, year, view, group)) {
    const found = notes.get(note);
    if (found) found.places.push(at);
    else notes.set(note, { key: note, places: [at], body: body(note, finance, year, view) });
  }
  return [...notes.values()];
}

export const NotesContext = createContext<Note[]>([]);
const noteId = (key: NoteKey) => `finances-note-${key}`;
const refId = (key: NoteKey, at: Place) => `finances-ref-${key}-${at}`;

/** A numbered link to a note. Renders nothing for a note this view doesn't list. */
export function Ref({ note, at }: { note: NoteKey; at: Place }) {
  const notes = useContext(NotesContext);
  const index = notes.findIndex((n) => n.key === note && n.places.includes(at));
  if (index < 0) return null;
  return (
    <sup className="fin-ref">
      <a
        id={refId(note, at)}
        href={`#${noteId(note)}`}
        role="doc-noteref"
        aria-label={`Note ${index + 1}, ${NAMES[note]}`}
        onClick={() => {
          // Expose the destination before the browser moves focus to the fragment.
          const disclosure = document.getElementById(noteId(note))?.closest("details");
          if (disclosure) disclosure.open = true;
        }}
      >
        {index + 1}
      </a>
    </sup>
  );
}

/** Names the filing under an exhibit and links to the note that holds the file. */
export function Cite({ year, at }: { year: Year; at: Place }) {
  return (
    <span className="fin-source">
      Source: federal IPEDS filing, fiscal {year.fy}
      <Ref note="source" at={at} />
    </span>
  );
}

export function NoteList({ notes }: { notes: Note[] }) {
  return (
    <ol className="fin-notes" role="list">
      {notes.map(({ key, places, body }, i) => (
        <li key={key} id={noteId(key)} tabIndex={-1}>
          <span className="fin-notes__number" aria-hidden="true">{i + 1}</span>
          <div>
            <span className="sr-only">Note {i + 1}. </span>
            {body}{" "}
            <span className="fin-notes__back">
              {places.map((at) => (
                <a key={at} href={`#${refId(key, at)}`} role="doc-backlink" aria-label={`${PLACES[at]}, back from note ${i + 1}`}>
                  ↩ {PLACES[at]}
                </a>
              ))}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}
