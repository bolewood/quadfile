"use client";

import { forwardRef, useId, useMemo, useState } from "react";
import { searchCatalog } from "@/lib/discovery-ranker";
import { shortlistKey } from "@/lib/discovery-ui";
import type { DiscoverySchool } from "@/lib/discovery-types";

// Quick-add search over the dataset already in memory. No request is made
// and nothing is sent to analytics: the query and the school stay local.
export const QuickAdd = forwardRef<
  HTMLInputElement,
  {
    schools: readonly DiscoverySchool[] | null;
    pins: readonly string[];
    full: boolean;
    onToggle: (school: DiscoverySchool) => void;
  }
>(function QuickAdd({ schools, pins, full, onToggle }, ref) {
  const [query, setQuery] = useState("");
  const inputId = useId();
  const listId = useId();
  const hits = useMemo(() => (schools && query.trim() ? searchCatalog(schools, query, 8) : []), [schools, query]);

  return (
    <div className="dsc-quickadd" role="search">
      <label htmlFor={inputId} className="dsc-legend">
        Add a school you already have in mind
      </label>
      <input
        ref={ref}
        id={inputId}
        type="search"
        className="dsc-input"
        placeholder={schools ? "Name, city or state" : "Loading schools…"}
        disabled={!schools}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-describedby={listId}
        autoComplete="off"
      />
      <div id={listId} aria-live="polite" className="dsc-quickadd__results">
        {query.trim() && schools && hits.length === 0 ? <p className="dsc-hint">No school matches that name.</p> : null}
        {hits.length ? (
          <ul className="dsc-quickadd__list">
            {hits.map((s) => {
              const pinned = pins.includes(shortlistKey(s));
              return (
                <li key={s.unitid}>
                  <span className="dsc-quickadd__name">
                    {s.name}
                    <span className="dsc-quickadd__place">
                      {" "}
                      · {s.city}, {s.state}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="dsc-pin"
                    aria-pressed={pinned}
                    disabled={!pinned && full}
                    onClick={() => onToggle(s)}
                  >
                    {pinned ? <span aria-hidden="true">✓ </span> : null}Pin<span className="sr-only"> {s.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </div>
  );
});
