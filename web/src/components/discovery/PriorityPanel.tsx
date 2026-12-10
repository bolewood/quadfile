"use client";

import { BRACKET_LABEL, GROUP_CHIP_LABEL, MAJOR_CAVEAT } from "@/lib/discovery-ui";
import type { DiscoveryFilters, DiscoveryWeights, NetPriceBracket } from "@/lib/discovery-types";
import { NET_PRICE_BRACKETS, SUBGROUPS } from "@/lib/discovery-types";
import { CheckList, LevelControl, RadioSegment, Section } from "./controls";

const BRACKET_OPTIONS = (["0_48k", "48_75k", "75_110k", "110k_plus", "avg"] as const satisfies readonly NetPriceBracket[]).map(
  (id) => ({ id, label: BRACKET_LABEL[id] }),
);

export function PriorityPanel({
  weights,
  filters,
  onChange,
  askForGroups,
}: {
  weights: DiscoveryWeights;
  filters: DiscoveryFilters;
  onChange: (next: DiscoveryWeights) => void;
  askForGroups: boolean;
}) {
  const set = <K extends keyof DiscoveryWeights>(key: K, value: DiscoveryWeights[K]) => onChange({ ...weights, [key]: value });
  const noGroups = weights.groups.length === 0;
  const majorChosen = filters.majors.length > 0;

  return (
    <section className="dsc-panel" aria-labelledby="dsc-priorities-heading">
      <h2 id="dsc-priorities-heading" className="dsc-panel__title">
        Priorities
      </h2>
      <p className="dsc-hint">Each one you switch on helps order the list. Off leaves it out.</p>

      <Section title="Community & outcomes" open>
        <CheckList
          legend="Groups that describe the student"
          options={SUBGROUPS.map((g) => ({ id: g, label: GROUP_CHIP_LABEL[g] }))}
          selected={weights.groups}
          onChange={(groups) => set("groups", SUBGROUPS.filter((g) => groups.includes(g)))}
          hint="Federal records report groups separately, not combined, and do not track religious or LGBTQ+ identity."
        />
        {askForGroups && noGroups ? (
          <p className="dsc-prompt" role="note">
            Pick one or more groups above to order by how students like you graduate and how many share the campus.
          </p>
        ) : null}
        <LevelControl
          legend="Graduation rate for these groups"
          value={weights.outcomes}
          onChange={(v) => set("outcomes", v)}
          disabled={noGroups}
        />
        <LevelControl
          legend="Campus community size & share"
          value={weights.community}
          onChange={(v) => set("community", v)}
          disabled={noGroups}
        />
      </Section>

      <Section title="Graduation" open>
        <LevelControl legend="Overall graduation rate" value={weights.overallGrad} onChange={(v) => set("overallGrad", v)} />
      </Section>

      <Section title="Major depth">
        <LevelControl
          legend="Many degrees in my major"
          value={majorChosen ? weights.majorDepth : "off"}
          onChange={(v) => set("majorDepth", v)}
          disabled={!majorChosen}
          hint={majorChosen ? MAJOR_CAVEAT : "Choose an intended major under Filters to use this."}
        />
      </Section>

      <Section title="Campus life & feel">
        <LevelControl
          legend="Residential campus"
          value={weights.residential}
          onChange={(v) => set("residential", v)}
          hint="Housing capacity relative to undergrads, federal."
        />
        <LevelControl
          legend="Smaller classes & faculty access"
          value={weights.smallClasses}
          onChange={(v) => set("smallClasses", v)}
          hint="Students per faculty member."
        />
      </Section>

      <Section title="Cost">
        <RadioSegment
          legend="Family income for net price"
          value={weights.netPriceBracket}
          options={BRACKET_OPTIONS}
          onChange={(v) => set("netPriceBracket", NET_PRICE_BRACKETS.includes(v) ? v : "avg")}
        />
        <LevelControl legend="Lower net price" value={weights.netPrice} onChange={(v) => set("netPrice", v)} />
        <LevelControl legend="Institutional grant generosity" value={weights.instGrant} onChange={(v) => set("instGrant", v)} />
        <LevelControl legend="Lower graduate debt" value={weights.lowDebt} onChange={(v) => set("lowDebt", v)} />
        <LevelControl legend="10-year median earnings" value={weights.earnings} onChange={(v) => set("earnings", v)} />
      </Section>
    </section>
  );
}
