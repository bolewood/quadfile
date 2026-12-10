"""Python copy of the public.search_institutions ranking.

Mirrors supabase/migrations/20260824120000_search_institutions_brand_colors.sql
so the shared acronym fixture (data/search-acronym-fixture.json) can be checked
without a database. Keep the two in step: if the SQL ranking changes, change
this file in the same pull request.

Rows are institution_cds_coverage rows as the refresh writes them: `aliases`
already holds the crosswalk aliases plus the search-only aliases.
"""

from __future__ import annotations

import re
from typing import Any, Iterable, Optional


def sql_compact(text: str) -> str:
    """regexp_replace(lower(x), '[^a-z0-9]', '', 'g')."""
    return re.sub(r"[^a-z0-9]", "", text.lower())


def search_text(row: dict[str, Any]) -> str:
    return " ".join(
        [row["school_name"], " ".join(row.get("aliases") or []), row.get("city") or "", row.get("state") or ""]
    ).lower()


def _tier(row: dict[str, Any], qstr: str, qcompact: str) -> Optional[int]:
    slug = sql_compact(row["school_id"])
    aliases = [sql_compact(a) for a in row.get("aliases") or []]
    name = row["school_name"].lower()
    word_prefix = re.search(r"\b" + re.escape(qstr), name) is not None
    matched = (
        slug.startswith(qcompact)
        or any(a.startswith(qcompact) for a in aliases)
        or word_prefix
        or (len(qstr) > 4 and qstr in search_text(row))
    )
    if not matched:
        return None
    if slug == qcompact or qcompact in aliases:
        return 0
    if slug.startswith(qcompact) or any(a.startswith(qcompact) for a in aliases):
        return 1
    if word_prefix:
        return 2
    if qstr in name:
        return 3
    return 4


def search(
    rows: Iterable[dict[str, Any]],
    query: str,
    limit: int = 10,
    bachelors_first: bool = False,
) -> list[dict[str, Any]]:
    """Rank rows the way search_institutions does.

    bachelors_first adds `predominant_degree = 3` between the CDS and the
    enrollment tie-breaks. The live RPC does not use it; the flag exists so
    the fixture can show whether it would help.
    """
    qstr = (query or "").strip().lower()
    qcompact = sql_compact(qstr)
    if not qstr or not qcompact:
        return []
    hits = []
    for row in rows:
        if row.get("coverage_status") == "out_of_scope":
            continue
        tier = _tier(row, qstr, qcompact)
        if tier is None:
            continue
        key = (
            tier,
            0 if row.get("has_cds") else 1,
            (0 if row.get("predominant_degree") == 3 else 1) if bachelors_first else 0,
            # desc nulls last: 0 still sorts ahead of a missing value.
            -(row["undergraduate_enrollment"] if row.get("undergraduate_enrollment") is not None else -1),
            row["school_name"],
        )
        hits.append((key, row))
    hits.sort(key=lambda kv: kv[0])
    return [row for _, row in hits[: max(limit, 1)]]


def check_fixture(rows: list[dict[str, Any]], cases: list[dict[str, Any]], **kwargs: Any) -> list[dict[str, Any]]:
    """One result per fixture case: {query, ok, got (top 3 school_ids), reason}."""
    out = []
    for case in cases:
        got = [r["school_id"] for r in search(rows, case["query"], **kwargs)]
        problems = []
        if not got or got[0] != case["expected_first"]:
            problems.append(f"first is {got[0] if got else None}, expected {case['expected_first']}")
        for sid in case.get("expected_in_top_3") or []:
            if sid not in got[:3]:
                problems.append(f"{sid} not in top 3")
        out.append({"query": case["query"], "ok": not problems, "got": got[:3], "reason": "; ".join(problems)})
    return out
