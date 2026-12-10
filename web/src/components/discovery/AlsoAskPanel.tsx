"use client";

import type { ChecklistItem } from "@/lib/discovery-prompt";
import { externalLinkRel } from "@/lib/client-info";

const ITEMS: { id: ChecklistItem; label: string; body: string; links: { href: string; label: string }[] }[] = [
  {
    id: "jewish_life",
    label: "Jewish campus life",
    body: "Federal data records a college’s religious affiliation, not how many students share a faith.",
    links: [
      { href: "https://www.hillel.org/college-guide/", label: "Hillel College Guide" },
      { href: "https://www.brandeis.edu/cmjs/", label: "Brandeis Cohen Center (CMJS)" },
    ],
  },
  {
    id: "lgbtq_life",
    label: "LGBTQ+ campus life",
    body: "No federal or Common Data Set measure exists.",
    links: [{ href: "https://www.campusprideindex.org/", label: "Campus Pride Index" }],
  },
  {
    id: "campus_vibe",
    label: "Campus vibe",
    body: "How a campus feels is best learned on a visit, from student newspapers and from current students.",
    links: [],
  },
];

export function AlsoAskPanel({
  selected,
  onChange,
}: {
  selected: readonly ChecklistItem[];
  onChange: (next: ChecklistItem[]) => void;
}) {
  return (
    <fieldset className="dsc-fieldset dsc-alsoask">
      <legend className="dsc-legend">Also ask your AI or check on campus (not in federal data)</legend>
      <p className="dsc-hint">
        These never change your list. Ticking one adds a reminder to the prompt you can copy for an AI assistant.
      </p>
      <div className="dsc-checks">
        {ITEMS.map((item) => {
          const on = selected.includes(item.id);
          return (
            <div key={item.id} className="dsc-alsoask__item">
              <label className="dsc-check">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => onChange(on ? selected.filter((x) => x !== item.id) : [...selected, item.id])}
                />
                <span>{item.label}</span>
              </label>
              {on ? (
                <p className="dsc-hint">
                  {item.body}
                  {item.links.map((l, i) => (
                    <span key={l.href}>
                      {i === 0 ? " " : <span aria-hidden="true"> · </span>}
                      <a href={l.href} target="_blank" rel={externalLinkRel(l.href)}>
                        {l.label}
                        <span className="sr-only"> (opens in new tab)</span>
                      </a>
                    </span>
                  ))}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
