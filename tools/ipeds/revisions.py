"""Append-only source evidence and diff detection for IPEDS table loads.

`ipeds_releases` is keyed by (collection_year, release_type, metadata_sha256),
so NCES can republish table CSVs under an unchanged Tablesdoc and a load would
replace data in the same release. Before any write the loader plans each table:

- ``initial``: nothing loaded yet (no committed sha, no raw rows).
- ``unchanged``: committed ``ipeds_tables.source_sha256`` equals the new file.
- ``revised``: the file changed; needs ``--allow-source-revision``.
- ``legacy_verified``: raw rows exist but no sha was ever committed; allowed
  only when the live raw rows match the file exactly. There is no bypass.

Evidence rows (``ipeds_source_revisions``) are inserted before data writes;
the committed sha is set only after raw rows, facts and pruning finish. An
observation newer than the committed sha therefore marks an interrupted load,
which may be retried with the same file only. Everything ambiguous is blocked,
and blocked tables still carry their deltas in the changes report.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any

ROW_DIGEST_ALGO = "raw-row-last/sha256-16/v1"
EVIDENCE_TABLE = "ipeds_source_revisions"
EVIDENCE_CONFLICT = "release_id,table_name,source_sha256,baseline_key"
SAMPLE_LIMIT = 25
PAGE_SIZE = 1000


class RevisionSafetyError(ValueError):
    """Raised before writes when a source replacement is unsafe or ambiguous."""


def digest_row(row: dict[str, Any]) -> str:
    canonical = json.dumps(
        {str(k).upper(): ("" if v is None else str(v)) for k, v in row.items()},
        sort_keys=True, separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


@dataclass
class FileDigests:
    digests: dict[str, str]
    rows_without_unitid: int
    multi_row_unitids: int


def file_row_digests(rows: list[dict[str, Any]]) -> FileDigests:
    """UNITID -> digest of the row ipeds_raw_rows would keep (last one wins,
    matching dedupe_rows), so file and live digests are comparable."""
    last: dict[str, dict[str, Any]] = {}
    seen: dict[str, int] = {}
    missing = 0
    for row in rows:
        unitid = row.get("UNITID")
        if unitid in (None, ""):
            missing += 1
            continue
        key = str(int(float(unitid)))
        last[key] = row
        seen[key] = seen.get(key, 0) + 1
    return FileDigests(
        {k: digest_row(v) for k, v in last.items()},
        missing,
        sum(1 for n in seen.values() if n > 1),
    )


def diff_digests(previous: dict[str, str] | None, current: dict[str, str]) -> dict[str, Any]:
    if previous is None:
        return {"comparable": False, "current_unitids": len(current)}
    added = sorted((u for u in current if u not in previous), key=int)
    removed = sorted((u for u in previous if u not in current), key=int)
    changed = sorted((u for u in current if u in previous and previous[u] != current[u]), key=int)
    return {
        "comparable": True,
        "added": len(added),
        "removed": len(removed),
        "changed": len(changed),
        "unchanged": len(current) - len(added) - len(changed),
        "sample_added": added[:SAMPLE_LIMIT],
        "sample_removed": removed[:SAMPLE_LIMIT],
        "sample_changed": changed[:SAMPLE_LIMIT],
    }


def is_identical(diff: dict[str, Any]) -> bool:
    return bool(diff.get("comparable")) and not (diff["added"] or diff["removed"] or diff["changed"])


@dataclass
class TableState:
    table_name: str
    committed_sha: str | None = None
    raw_row_count: int = 0
    observations: list[dict[str, Any]] = field(default_factory=list)  # ordered by seq
    baseline_digests: dict[str, str] | None = None  # usable digests for committed sha
    live_digests: dict[str, str] | None = None
    ambiguous: str | None = None


@dataclass
class TablePlan:
    table_name: str
    status: str  # "ok" | "blocked"
    kind: str | None
    reason: str | None
    source_sha256: str
    baseline_source_sha256: str | None
    change_summary: dict[str, Any]
    live_comparison: dict[str, Any] | None
    retry: bool = False
    evidence: dict[str, Any] | None = None  # row to insert (minus release_id)


def needs_live_digests(state: TableState, source_sha256: str) -> bool:
    if state.committed_sha is None:
        return state.raw_row_count > 0
    return source_sha256 != state.committed_sha and state.baseline_digests is None


def plan_table(
    state: TableState,
    *,
    source_sha256: str,
    file: FileDigests,
    allow_source_revision: bool,
    common: dict[str, Any],
) -> TablePlan:
    name = state.table_name.upper()
    committed = state.committed_sha
    obs = state.observations
    latest = obs[-1] if obs else None
    live = diff_digests(state.live_digests, file.digests) if state.live_digests is not None else None
    prior = state.baseline_digests if state.baseline_digests is not None else state.live_digests
    summary = diff_digests(prior, file.digests)
    summary["multi_row_unitids"] = file.multi_row_unitids

    def result(status, kind, reason, baseline, *, retry=False):
        evidence = None
        if status == "ok":
            evidence = {
                **common, "table_name": name, "source_sha256": source_sha256,
                "baseline_source_sha256": baseline, "observation_kind": kind,
                "row_digest_algo": ROW_DIGEST_ALGO, "row_digests": file.digests,
                "change_summary": summary,
            }
        return TablePlan(name, status, kind, reason, source_sha256, baseline, summary, live,
                         retry=retry, evidence=evidence)

    def blocked(reason):
        return result("blocked", None, f"{name}: {reason}", committed)

    if not re.fullmatch("[0-9a-f]{64}", source_sha256):
        return blocked("invalid file SHA-256")
    if state.ambiguous:
        return blocked(state.ambiguous)
    if not file.digests and not file.rows_without_unitid:
        return blocked("empty source cannot replace a table")
    if file.multi_row_unitids:
        return blocked("multiple records per UNITID cannot be verified with this single-row schema")
    if file.rows_without_unitid:
        return blocked(f"{file.rows_without_unitid} source rows have no UNITID and would be dropped")

    if committed is None:
        if latest is not None and latest.get("baseline_source_sha256") is None:
            if latest["source_sha256"] == source_sha256:
                return result("ok", latest["observation_kind"], None, None, retry=True)
            if state.raw_row_count:
                return blocked(
                    f"interrupted load of {latest['source_sha256'][:12]} left uncommitted raw rows; "
                    "retry with that file first")
        elif latest is not None:
            return blocked("evidence log has a committed baseline but ipeds_tables has no sha")
        if state.raw_row_count == 0:
            return result("ok", "initial", None, None)
        if state.live_digests is None:
            return blocked("populated legacy table with blank source_sha256; live raw-row comparison required")
        if is_identical(live):
            return result("ok", "legacy_verified", None, None)
        return blocked("populated legacy table with blank source_sha256 differs from this file; "
                       "load the original file first, then revise")

    if latest is not None and latest["source_sha256"] != committed:
        if latest.get("baseline_source_sha256") != committed:
            return blocked("evidence log disagrees with committed source_sha256")
        if latest["source_sha256"] != source_sha256:
            return blocked(f"interrupted revision to {latest['source_sha256'][:12]} pending; "
                           "retry with that file first")
        if not allow_source_revision:
            return blocked("interrupted revision; re-run with --allow-source-revision to finish it")
        return result("ok", "revised", None, committed, retry=True)

    if source_sha256 == committed:
        return result("ok", "unchanged", None, committed)
    if any(o["source_sha256"] == source_sha256 for o in obs):
        return blocked(f"source {source_sha256[:12]} is an older recorded revision; refusing rollback")
    if prior is None:
        return blocked("no baseline digests for committed source; live comparison required")
    if not allow_source_revision:
        return blocked(f"source changed {committed[:12]} -> {source_sha256[:12]} under the same release; "
                       "review the changes report and re-run with --allow-source-revision")
    return result("ok", "revised", None, committed)


def build_changes_report(plans: list[TablePlan], *, release_id: str | None) -> dict[str, Any]:
    return {
        "release_id": release_id,
        "blocked": any(p.status == "blocked" for p in plans),
        "tables": {
            p.table_name: {
                "status": p.status, "kind": p.kind, "reason": p.reason, "retry": p.retry,
                "source_sha256": p.source_sha256,
                "baseline_source_sha256": p.baseline_source_sha256,
                "change_summary": p.change_summary,
                "live_comparison": p.live_comparison,
            }
            for p in plans
        },
    }


def blocked_error(plans: list[TablePlan]) -> RevisionSafetyError | None:
    reasons = [p.reason for p in plans if p.status == "blocked"]
    return RevisionSafetyError("; ".join(r for r in reasons if r)) if reasons else None


# --- read-only database access (PostgREST client) ---------------------------

def select_all(client: Any, table: str, columns: str, *, eq: dict[str, Any],
               in_: dict[str, list[str]], order: list[str]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    start = 0
    while True:
        query = client.table(table).select(columns)
        for col, val in eq.items():
            query = query.eq(col, val)
        for col, vals in in_.items():
            query = query.in_(col, vals)
        for col in order:
            query = query.order(col, desc=False)
        page = query.range(start, start + PAGE_SIZE - 1).execute().data or []
        rows.extend(page)
        if len(page) < PAGE_SIZE:
            return rows
        start += PAGE_SIZE


def name_variants(name: str) -> list[str]:
    return sorted({name.upper(), name.lower(), name})


def fetch_table_state(client: Any, release_id: str, table_name: str) -> TableState:
    name = table_name.upper()
    variants = name_variants(name)
    state = TableState(name)
    # The raw table references this exact composite key. Check every spelling
    # in the release before any uppercase upsert can create a second identity.
    tables = [row for row in select_all(
        client, "ipeds_tables", "table_name,source_sha256",
        eq={"release_id": release_id}, in_={}, order=["table_name"])
        if row["table_name"].upper() == name]
    if len(tables) > 1:
        state.ambiguous = f"{len(tables)} ipeds_tables rows differ only by case"
    elif tables:
        state.committed_sha = (tables[0].get("source_sha256") or "").strip().lower() or None
        if tables[0]["table_name"] != name:
            state.ambiguous = "noncanonical table name requires reconciliation"
        elif state.committed_sha and not re.fullmatch("[0-9a-f]{64}", state.committed_sha):
            state.ambiguous = "invalid committed SHA-256"
    count = (client.table("ipeds_raw_rows").select("unitid", count="exact")
             .eq("release_id", release_id).in_("table_name", variants).limit(1).execute())
    if getattr(count, "count", None) is None:
        raise RevisionSafetyError(f"{name}: missing exact raw count")
    state.raw_row_count = int(count.count)
    state.observations = select_all(
        client, EVIDENCE_TABLE,
        "seq,id,table_name,source_sha256,baseline_source_sha256,observation_kind,row_digest_algo",
        eq={"release_id": release_id, "table_name": name}, in_={}, order=["seq"])
    state.observations.sort(key=lambda o: int(o["seq"]))
    if state.committed_sha:
        matches = [o for o in state.observations
                   if o["source_sha256"] == state.committed_sha and o.get("row_digest_algo") == ROW_DIGEST_ALGO]
        if matches:
            row = (client.table(EVIDENCE_TABLE).select("row_digests")
                   .eq("id", matches[-1]["id"]).limit(1).execute()).data or []
            if row and isinstance(row[0].get("row_digests"), dict):
                state.baseline_digests = row[0]["row_digests"]
    return state


def fetch_live_digests(client: Any, release_id: str, table_name: str) -> dict[str, str]:
    rows = select_all(client, "ipeds_raw_rows", "unitid,row_data",
                      eq={"release_id": release_id}, in_={"table_name": name_variants(table_name)},
                      order=["unitid"])
    return {str(int(r["unitid"])): digest_row(r.get("row_data") or {}) for r in rows}


def plan_release(
    client: Any | None,
    *,
    release_id: str | None,
    table_sources: dict[str, dict[str, Any]],
    rows_by_table: dict[str, list[dict[str, Any]]],
    common: dict[str, Any],
    allow_source_revision: bool,
    compare_live: bool,
) -> list[TablePlan]:
    """Read-only planning for every table loaded in this run."""
    plans: list[TablePlan] = []
    rows_upper = {k.upper(): v for k, v in rows_by_table.items()}
    for raw_name, source in sorted(table_sources.items()):
        name = raw_name.upper()
        sha = str(source["sha256"])
        state = fetch_table_state(client, release_id, name) if release_id else TableState(name)
        if release_id and (compare_live or needs_live_digests(state, sha)):
            state.live_digests = fetch_live_digests(client, release_id, name)
            if len(state.live_digests) != state.raw_row_count:
                state.ambiguous = "live count changed or raw comparison incomplete"
        plans.append(plan_table(
            state, source_sha256=sha, file=file_row_digests(rows_upper.get(name, [])),
            allow_source_revision=allow_source_revision,
            common={**common, "data_url": source.get("data_url"), "row_count": source.get("row_count")},
        ))
    return plans


def record_evidence(client: Any, plans: list[TablePlan], *, release_id: str) -> None:
    """Idempotent append: ON CONFLICT DO NOTHING never fires the immutability trigger."""
    for plan in plans:
        if plan.status != "ok" or plan.evidence is None:
            raise RevisionSafetyError(f"{plan.table_name}: refusing to record evidence for a blocked plan")
        client.table(EVIDENCE_TABLE).upsert(
            {**plan.evidence, "release_id": release_id},
            on_conflict=EVIDENCE_CONFLICT, ignore_duplicates=True,
        ).execute()
