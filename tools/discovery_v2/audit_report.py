"""Markdown sanity report for a discovery dataset build (founder eyeball check)."""

from __future__ import annotations

from collections import Counter
from typing import Any, Callable, Optional

import ranker

ASSOCIATE_CODES = set(range(1, 15)) | {23}

# Named spot checks the PRD calls out.
SPOT_CHECKS = {
    170976: "University of Michigan-Ann Arbor",
    198516: "Elon University",
    199120: "UNC Chapel Hill",
    198419: "Duke University",
    168218: "Wellesley College",
    217882: "Clemson University",
    190594: "CUNY Hunter College",
    190637: "CUNY Lehman College",
    131520: "Howard University",
}


def money(v: Optional[float]) -> str:
    if v is None:
        return "—"
    return f"-${-v:,.0f}" if v < 0 else f"${v:,.0f}"


def pct(v: Optional[float]) -> str:
    return "—" if v is None else f"{v:g}%"


def outcome_text(g: Optional[dict]) -> str:
    if not g:
        return "no cohort"
    if g["rate"] is None:
        return f"too few ({g['n']})"
    small = " small" if g["n"] < 90 else ""
    gap = f", gap {g['gap']:+g}" if g["gap"] is not None else f", gap — ({g['gap_status']})"
    return f"{g['rate']:g}% of {g['n']:,}{small}{gap}"


def axis_value(school: dict, axis: str, filters: dict) -> str:
    if axis.startswith("outcome_"):
        return outcome_text(school["grad"].get(axis[len("outcome_"):]))
    if axis.startswith("community_"):
        g = axis[len("community_"):]
        n = school["enrollment"].get(g)
        if n is None:
            return "—"
        share = school["enrollment"]["pell_pct"] if g == "pell" else 100.0 * n / school["ug"]
        return f"{share:.1f}% ({n:,})"
    if axis == "overall_grad":
        return pct((school["grad"].get("overall") or {}).get("rate"))
    if axis == "major_depth":
        return ", ".join(f"{school['majors'][m][0]:,}" for m in filters["majors"] if m in school["majors"])
    if axis == "residential":
        return pct(school["campus"]["residential_pct"])
    if axis == "faculty_access":
        r = school["campus"]["student_faculty_ratio"]
        return "—" if r is None else f"{r}:1"
    if axis.startswith("net_price_"):
        return money(school["cost"]["net_price"][axis[len("net_price_"):]])
    if axis == "inst_grant":
        return money(school["cost"]["inst_grant_per_student"])
    if axis == "low_debt":
        return money(school["cost"]["median_debt"])
    if axis == "earnings":
        return money(school["cost"]["earnings_10yr"])
    raise KeyError(axis)


def coverage_rows(core: list[dict], extended: list[dict]) -> list[tuple[str, int, int]]:
    fields: list[tuple[str, Callable[[dict], Any]]] = [
        ("Overall 6-yr grad rate (N>=30)", lambda s: (s["grad"].get("overall") or {}).get("rate")),
        *[
            (f"{g} 6-yr grad rate (N>=30)", (lambda g: lambda s: (s["grad"].get(g) or {}).get("rate"))(g))
            for g in ranker.GROUPS
        ],
        *[
            (f"{g} gap published", (lambda g: lambda s: (s["grad"].get(g) or {}).get("gap"))(g))
            for g in ranker.GROUPS
        ],
        *[
            (f"{g} enrollment (EF2024A / SFA Pell)", (lambda g: lambda s: s["enrollment"].get(g))(g))
            for g in (*ranker.GROUPS, "two_or_more")
        ],
        ("Residential: ROOMCAP / UG (COST1_2024)", lambda s: s["campus"]["residential_pct"]),
        ("Student-faculty ratio (EF2024D STUFACR)", lambda s: s["campus"]["student_faculty_ratio"]),
        *[
            (f"Net price {b} (Scorecard)", (lambda b: lambda s: s["cost"]["net_price"][b])(b))
            for b in ranker.NET_PRICE_BRACKETS
        ],
        ("Institutional grant % (SFA2324 IGRNT_P)", lambda s: s["cost"]["inst_grant_pct"]),
        ("Institutional grant avg (SFA2324 IGRNT_A)", lambda s: s["cost"]["inst_grant_avg"]),
        ("Institutional grant per first-year (IGRNT_T / SCUGFFN, FTFT cohort)", lambda s: s["cost"]["inst_grant_per_student"]),
        ("Median debt (Scorecard GRAD_DEBT_MDN)", lambda s: s["cost"]["median_debt"]),
        ("10-yr median earnings (Scorecard)", lambda s: s["cost"]["earnings_10yr"]),
        ("Admit rate (any source)", lambda s: s["admit"]["rate_pct"]),
        ("Admit rate from CDS", lambda s: s["admit"]["source"] and s["admit"]["source"].startswith("CDS")),
        ("Open admission (no rate)", lambda s: s["admit"]["open_admission"] or None),
        ("Faculty block (S2024_IS)", lambda s: s["faculty"]),
        ("CDS merit published (§H2A)", lambda s: (s["cds"]["merit"] or {}).get("pct")),
        ("CDS merit published as $0 / 0%", lambda s: (s["cds"]["merit"] or {}).get("pct") == 0 or (s["cds"]["merit"] or {}).get("avg") == 0 or None),
        ("CDS intl aid avg >= $1,000 (§H6)", lambda s: (s["cds"]["merit"] or {}).get("intl_aid_avg")),
        ("CDS % classes under 20 (§I-3)", lambda s: (s["cds"]["campus"] or {}).get("small_classes_pct")),
        ("CDS housing % (§F1, F.112)", lambda s: s["campus"]["cds_housing_pct"]),
        ("Housing definitions diverge > 25 pts", lambda s: s["campus"]["housing_diverges"] or None),
        ("Grad share > 35%", lambda s: (s["grad_share_pct"] or 0) > 35 or None),
        ("Page slug (in-scope directory row)", lambda s: s["slug"]),
    ]

    def count(rows: list[dict], fn: Callable[[dict], Any]) -> int:
        return sum(1 for s in rows if fn(s) is not None and fn(s) is not False)

    return [(label, count(core, fn), count(extended, fn)) for label, fn in fields]


def render(
    *,
    core: list[dict],
    extended: list[dict],
    manifest: dict,
    meta: dict,
    personas: list[dict],
    runs: dict[str, dict[str, list[dict]]],
) -> str:
    by_id = {s["unitid"]: s for s in core + extended}
    out: list[str] = []
    w = out.append
    files = manifest["files"]
    w("# PRD 049 discovery dataset — build audit\n")
    w(f"Built {manifest['built_at']}. Core {len(core):,} schools, extended {len(extended):,}.\n")
    w("All build guards passed: GR race columns identical across GR2022–2024 (no OMB SPD-15 change), "
      "no proprietary ranking keys, no cohort under 30 carries a rate/gap/percentile, every published gap "
      "has both sides >= 90, and single-year GR rates reconcile exactly with DRVGR.\n")

    w("## Payload\n")
    w("| File | Schools | Raw bytes | Gzip bytes |\n|---|---:|---:|---:|")
    for key in ("core", "extended"):
        f = files[key]
        w(f"| `{f['file']}` | {manifest['counts'][key]:,} | {f['bytes']:,} | {f['gzip_bytes']:,} |")
    w("")

    w("## Universe funnel (HD2024 ICLEVEL=1, DEGGRANT=1)\n")
    w("| Step | Count |\n|---|---:|")
    for k, v in sorted(meta["funnel"].items()):
        w(f"| {k} | {v:,} |")
    w("")

    assoc = [s for s in core if (s["carnegie_basic"] or 0) in ASSOCIATE_CODES]
    no_cohort = sum(1 for s in assoc if not (s["grad"].get("overall") or {}).get("rate"))
    w(f"Owner decision pending: {len(assoc):,} core schools carry a Carnegie 2021 associate's-dominant or "
      f"mixed baccalaureate/associate's code (1–14, 23); {no_cohort:,} of them have no reportable bachelor's "
      "graduation cohort. They stay in core for v1. A school missing any axis set to High is flagged "
      "missing key data, which keeps them from ranking on price alone.\n")

    w("## Single-year reconciliation (GR vs. DRVGR, exact integer)\n")
    w("Zero-completer rule applied: a GRTYPE=8 row with no GRTYPE=12 row counts as 0 completers.\n")
    w("| Year | Group | Compared | Matched | Derived-only | Raw-only (no derived value) | Mismatches |\n|---|---|---:|---:|---:|---:|---:|")
    for r in meta["reconciliation"].values():
        w(f"| GR{r['year']} | {r['group']} | {r['compared']:,} | {r['matched']:,} | {r['drv_only']} | "
          f"{r['raw_only_no_derived']} | {len(r['mismatches'])} |")
    w("")

    w("## Shrinkage priors (k = 15, ordering only)\n")
    w("Group median of unshrunk pooled 6-year rates across core schools with N >= 30.\n")
    w("| Group | μ_g |\n|---|---:|")
    for g, v in meta["mu"].items():
        w(f"| {g} | {v:.2f}% |")
    w("")

    w("## Gap status (core)\n")
    w("| Group | " + " | ".join(["reportable", "too_few", "small_subgroup", "small_rest", "hbcu_pbi_mission", "extreme_majority", "no cohort"]) + " |")
    w("|---|" + "---:|" * 7)
    for g in ranker.GROUPS:
        c = Counter((s["grad"].get(g) or {}).get("gap_status", "no cohort") for s in core)
        w(f"| {g} | " + " | ".join(str(c.get(k, 0)) for k in ["reportable", "too_few", "small_subgroup", "small_rest", "hbcu_pbi_mission", "extreme_majority", "no cohort"]) + " |")
    w("")

    w("## Field coverage\n")
    w(f"| Field | Core (of {len(core):,}) | Extended (of {len(extended):,}) |\n|---|---:|---:|")
    for label, c, e in coverage_rows(core, extended):
        w(f"| {label} | {c:,} ({100 * c / len(core):.1f}%) | {e:,} ({100 * e / max(len(extended), 1):.1f}%) |")
    w("")

    w("## Spot checks\n")
    for uid, label in SPOT_CHECKS.items():
        s = by_id.get(uid)
        if not s:
            w(f"- **{label}** ({uid}): not in the dataset")
            continue
        sm = s["majors"].get("sport_management")
        nurse = s["majors"].get("nursing")
        w(f"- **{s['name']}** ({uid}, {s['universe']}): admit {pct(s['admit']['rate_pct'])} ({s['admit']['source']}); "
          f"overall {pct((s['grad'].get('overall') or {}).get('rate'))}; Black {outcome_text(s['grad'].get('black'))}; "
          f"Pell {outcome_text(s['grad'].get('pell'))}; "
          f"sport mgmt {('%s degrees (%s second), depth pct %s' % (sm[0], sm[1], sm[2] / 10)) if sm else '—'}; "
          f"nursing {nurse[0] if nurse else '—'}; residential {pct(s['campus']['residential_pct'])} vs CDS "
          f"{pct(s['campus']['cds_housing_pct'])}{' (definitions differ)' if s['campus']['housing_diverges'] else ''}; "
          f"faculty medical: {(s['faculty'] or {}).get('medical', '—')}")
    w("")

    w("## Persona top 20s\n")
    w("Columns show the exact values behind each active priority. `missing` marks schools flagged missing "
      "key data (decision D1): no value for some axis set to High, or values for under half of the active "
      "weight. They sort after every complete match, and the balanced cap never lifts them above a complete "
      "school. `<15%` counts schools with an admit rate under 15.0% in the top 20.\n")
    w("The `hbcu` flag is IPEDS HD2024; `hsi`, `pbi` and `womens` are College Scorecard institutional flags, "
      "which can differ from the Department of Education's current campus-level eligibility lists (for "
      "example, schools that cross the 25% Hispanic threshold between list years).\n")
    for p in personas:
        axes = ranker.active_axes(p["weights"], p["filters"])
        w(f"### {p['title']}\n")
        f_active = {k: v for k, v in p["filters"].items() if v not in (None, False, [])}
        w(f"Filters: `{f_active}` · Active axes: " + ", ".join(f"{a} {lvl} ×{wt}" for a, lvl, wt in axes) + "\n")
        w("| Mode | Matches | <15% in top 20 | Missing-data in top 20 |\n|---|---:|---:|---:|")
        for mode, rows in runs[p["id"]].items():
            top = rows[: ranker.TOP_N]
            sel = sum(1 for r in top if ranker.is_selective(by_id[r["unitid"]]))
            miss = sum(1 for r in top if r["missing_key_data"])
            w(f"| {mode} | {len(rows):,} | {sel} | {miss} |")
        w("")
        for mode, rows in runs[p["id"]].items():
            w(f"**{mode}**\n")
            w("| # | School | St | Admit | " + " | ".join(a for a, _, _ in axes) + " | Flags |")
            w("|---:|---|---|---:|" + "---|" * len(axes) + "---|")
            for r in rows[: ranker.TOP_N]:
                s = by_id[r["unitid"]]
                flags = [b for b in s["badges"] if b in ("hbcu", "hsi", "pbi")]
                if r["missing_key_data"]:
                    flags.append("missing")
                w(f"| {r['rank']} | {s['name']} | {s['state']} | {pct(s['admit']['rate_pct'])} | "
                  + " | ".join(axis_value(s, a, p["filters"]) for a, _, _ in axes)
                  + f" | {' '.join(flags)} |")
            w("")
    return "\n".join(out) + "\n"
