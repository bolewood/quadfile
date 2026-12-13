"use client";

import { useState } from "react";
import { BRACKET_LABEL, GROUP_CHIP_LABEL } from "@/lib/discovery-ui";
import type { DiscoveryWeights, Level, NetPriceBracket } from "@/lib/discovery-types";
import { NET_PRICE_BRACKETS, SUBGROUPS } from "@/lib/discovery-types";
import { CheckList, LevelControl, RadioSegment, Section } from "./controls";

export const BRACKET_OPTIONS = (["0_48k", "48_75k", "75_110k", "110k_plus", "avg"] as const satisfies readonly NetPriceBracket[]).map(
  (id) => ({ id, label: BRACKET_LABEL[id] }),
);

const on = (...levels: Level[]) => levels.filter((l) => l !== "off").length;

/**
 * Student groups and the two weights that use them. The weights appear only
 * once a group is picked, right under the groups, so there is never a disabled
 * control waiting on something elsewhere on the page. Picking the first group
 * switches graduation for that group on at Nice, so the pick changes the list.
 */
export function GroupControls({
  weights,
  onChange,
  askForGroups,
}: {
  weights: DiscoveryWeights;
  onChange: (next: DiscoveryWeights) => void;
  askForGroups: boolean;
}) {
  const set = <K extends keyof DiscoveryWeights>(key: K, value: DiscoveryWeights[K]) => onChange({ ...weights, [key]: value });
  const noGroups = weights.groups.length === 0;
  // Says so when the first group pick switches a weight on by itself.
  const [woke, setWoke] = useState("");
  return (
    <>
      <div className="dsc-community-privacy">
        <p className="dsc-hint dsc-community-privacy__note">
          <strong>Optional · Stays strictly in this browser tab.</strong> Never sent to Quadfile or stored. Federal records report groups separately, not combined, and do not track religious or LGBTQ+ identity.
        </p>
      </div>
      <CheckList
        legend="Student groups to highlight (optional)"
        options={SUBGROUPS.map((g) => ({ id: g, label: GROUP_CHIP_LABEL[g] }))}
        selected={weights.groups}
        onChange={(picked) => {
          const groups = SUBGROUPS.filter((g) => picked.includes(g));
          const wake = noGroups && groups.length > 0 && weights.outcomes === "off" && weights.community === "off";
          setWoke(wake ? "Graduation rate for these groups is now set to Nice to have." : "");
          onChange({ ...weights, groups, ...(wake ? { outcomes: "nice" as Level } : {}) });
        }}
      />
      <p className="dsc-hint dsc-woke" role="status">
        {noGroups ? "" : woke}
      </p>
      {askForGroups && noGroups ? (
        <p className="dsc-prompt" role="note">
          Pick one or more groups above to order by how students like you graduate and how many share the campus.
        </p>
      ) : null}
      {noGroups ? null : (
        <div className="dsc-reveal dsc-groupweights">
          <LevelControl legend="Graduation rate for these groups" value={weights.outcomes} onChange={(v) => set("outcomes", v)} />
          <LevelControl legend="Campus community size & share" value={weights.community} onChange={(v) => set("community", v)} />
        </div>
      )}
    </>
  );
}

export function PriorityPanel({
  weights,
  onChange,
  askForGroups,
}: {
  weights: DiscoveryWeights;
  onChange: (next: DiscoveryWeights) => void;
  askForGroups: boolean;
}) {
  const set = <K extends keyof DiscoveryWeights>(key: K, value: DiscoveryWeights[K]) => onChange({ ...weights, [key]: value });
  const noGroups = weights.groups.length === 0;

  return (
    <section className="dsc-panel" aria-labelledby="dsc-priorities-heading">
      <div className="dsc-panel__head">
        <h2 id="dsc-priorities-heading" className="dsc-panel__title">
          What matters most
        </h2>
      </div>
      <p className="dsc-hint">Lifts stronger matches higher without hiding any school or estimating personal admission chances (Off leaves it out).</p>

      <Section title="Community & outcomes" open active={noGroups ? 0 : on(weights.outcomes, weights.community)}>
        <GroupControls weights={weights} onChange={onChange} askForGroups={askForGroups} />
      </Section>

      <Section title="Graduation" open active={on(weights.overallGrad)}>
        <LevelControl legend="Overall graduation rate" value={weights.overallGrad} onChange={(v) => set("overallGrad", v)} />
      </Section>

      <Section title="Campus life & feel" active={on(weights.residential, weights.smallClasses)}>
        <LevelControl
          legend="Residential campus"
          value={weights.residential}
          onChange={(v) => set("residential", v)}
          hint="Share of undergraduates the college has campus beds for, from federal data."
        />
        <LevelControl
          legend="Smaller classes & faculty access"
          value={weights.smallClasses}
          onChange={(v) => set("smallClasses", v)}
          hint="Students per faculty member."
        />
      </Section>

      <Section title="Cost" active={on(weights.netPrice, weights.instGrant, weights.lowDebt, weights.earnings)}>
        <RadioSegment
          legend="Family income for net price (optional)"
          value={weights.netPriceBracket}
          options={BRACKET_OPTIONS}
          layout="wrap"
          onChange={(v) => set("netPriceBracket", NET_PRICE_BRACKETS.includes(v) ? v : "avg")}
          hint="Defaults to the overall average net price. Selecting an income range stays in this browser tab and updates the cost column and Lower net price ordering."
        />
        <LevelControl legend="Lower net price" value={weights.netPrice} onChange={(v) => set("netPrice", v)} />
        <LevelControl legend="Grants from the college" value={weights.instGrant} onChange={(v) => set("instGrant", v)} />
        <LevelControl legend="Lower graduate debt" value={weights.lowDebt} onChange={(v) => set("lowDebt", v)} />
        <LevelControl legend="10-year median earnings" value={weights.earnings} onChange={(v) => set("earnings", v)} />
      </Section>
    </section>
  );
}
