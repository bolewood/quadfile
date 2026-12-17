"use client";

import { useState } from "react";

// Only search fields the existing reader has already released to this page.
const normalize = (text: string) => text.toLowerCase().replace(/wait[ -]?list/g, "wait list");
export function AnnualFind() {
  const [results, setResults] = useState<{ id: string; name: string }[] | null>(null);
  function search(value: string) {
    const term = normalize(value.trim());
    if (term.length < 2) {
      setResults(null);
      return;
    }
    const sections = document.querySelectorAll<HTMLElement>('.cd-fields__body [id^="sub-"]');
    setResults(
      Array.from(sections).flatMap((section) => {
        const name = section.querySelector(":scope > .meta")?.textContent?.trim();
        return name && normalize(section.textContent ?? "").includes(term) ? [{ name, id: section.id }] : [];
      }),
    );
  }
  return (
    <search className="al-find" aria-label="Annual report">
      <label>
        <span>Find a topic in the HTML tables</span>
        <input
          type="search"
          autoComplete="off"
          placeholder="Try wait list, SAT or housing"
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <div role="status">
        {results &&
          (results.length
            ? results.length + " matching " + (results.length === 1 ? "heading" : "headings")
            : "No matching headings or values in these tables.")}
      </div>
      {results?.map(({ name, id }, i) => (
        <a key={id + i} href={"#" + id}>
          {name}
        </a>
      ))}
    </search>
  );
}
