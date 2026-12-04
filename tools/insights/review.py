#!/usr/bin/env python3
"""Operator review CLI for PRD 041 school summary paragraphs.

Lists, shows, approves, edits and suppresses rows of public.school_insights.
Nothing is written without --apply; without it each command prints the change
it would make. Only an approval or an edit makes a paragraph public.

  python tools/insights/review.py list --status pending --limit 20
  python tools/insights/review.py show harvard
  python tools/insights/review.py approve harvard --apply --revalidate
  python tools/insights/review.py edit harvard --text-file /tmp/harvard.txt --apply --revalidate
  python tools/insights/review.py suppress harvard --reason "IPEDS price looks wrong" --apply --revalidate

`edit` takes the paragraph with its fact tags ("24%{admit_rate}") and runs the
worker's own checks.ts on it (tools/insights/check_text.ts, through node), so
an edit is held to the same rules as a generated draft. --skip-checks stores a
plain-text edit unchecked and records that in flag_reasons.

Environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (drafts are service-role
only); for --revalidate, QUADFILE_REVALIDATE_URL (or COLLEGEDATA_REVALIDATE_URL)
and REVALIDATE_SECRET, as tools/ops/revalidate_pages.py uses them.
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "extraction_worker"))

from revalidate_notify import notify_school_revalidation  # noqa: E402

STATUSES = ("pending", "failed", "flagged", "approved", "edited", "suppressed")
LIST_COLUMNS = "school_id,review_status,public_visible,writer_kind,judge_kind,judge_verdict,judge_confidence,flag_reasons,generated_at"
TAG = re.compile(r"\{[a-z0-9_]+\}")

Opener = Callable[..., Any]
Runner = Callable[..., subprocess.CompletedProcess]


class ReviewError(RuntimeError):
    """A read or write failed, or the command cannot be carried out."""


def strip_tags(text: str) -> str:
    return re.sub(r"\s+", " ", TAG.sub("", text)).strip()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Api:
    """Minimal PostgREST client with the service-role key."""

    def __init__(self, env: Mapping[str, str], opener: Opener = urllib.request.urlopen):
        base = (env.get("SUPABASE_URL") or "").rstrip("/")
        key = env.get("SUPABASE_SERVICE_ROLE_KEY") or ""
        if not base or not key:
            raise ReviewError("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (drafts are visible to the service role only).")
        self.base = f"{base}/rest/v1"
        self.key = key
        self.opener = opener

    def _request(self, method: str, path: str, body: Optional[dict] = None) -> Any:
        headers = {
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Accept": "application/json",
        }
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            headers["Prefer"] = "return=representation"
            data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(f"{self.base}/{path}", data=data, method=method, headers=headers)
        try:
            with self.opener(req, timeout=20) as res:
                raw = res.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            raise ReviewError(f"{method} {path.split('?')[0]} failed: HTTP {exc.code} {detail}") from exc
        except urllib.error.URLError as exc:
            raise ReviewError(f"{method} {path.split('?')[0]} failed: {exc.reason}") from exc
        return json.loads(raw.decode("utf-8")) if raw else None

    def get(self, path: str) -> Any:
        return self._request("GET", path)

    def patch(self, path: str, body: dict) -> Any:
        return self._request("PATCH", path, body)


def q(value: str) -> str:
    return urllib.parse.quote(value, safe="")


def fetch_insight(api: Api, school_id: str) -> dict:
    rows = api.get(f"school_insights?school_id=eq.{q(school_id)}&select=*")
    if not rows:
        raise ReviewError(f"no school_insights row for {school_id}")
    return rows[0]


def fetch_fact_sheet(api: Api, school_id: str) -> Optional[dict]:
    rows = api.get(f"school_fact_sheets?school_id=eq.{q(school_id)}&select=*")
    return rows[0] if rows else None


# ------------------------------------------------------------------ commands


def list_path(status: Optional[str], limit: int) -> str:
    filters = []
    if status == "flagged":
        # Pending drafts that carry at least one flag (first paragraph, fallback, low confidence, ...).
        filters += ["review_status=eq.pending", f"flag_reasons=neq.{q('{}')}"]
    elif status:
        filters.append(f"review_status=eq.{status}")
    filters += [f"select={LIST_COLUMNS}", "order=generated_at.desc", f"limit={limit}"]
    return "school_insights?" + "&".join(filters)


def cmd_list(api: Api, args: argparse.Namespace, out=sys.stdout) -> int:
    rows = api.get(list_path(args.status, args.limit))
    if not rows:
        print("no rows", file=out)
        return 0
    for r in rows:
        conf = r.get("judge_confidence")
        conf_s = f"{float(conf):.2f}" if conf is not None else "  - "
        flags = ",".join(r.get("flag_reasons") or []) or "-"
        visible = "PUBLIC" if r.get("public_visible") else "hidden"
        print(
            f"{r['school_id']:<44} {r['review_status']:<10} {visible:<6} {r['writer_kind']:<15} "
            f"{r['judge_verdict']:<8} {conf_s}  {flags}",
            file=out,
        )
    print(f"{len(rows)} row(s)", file=out)
    return 0


def fact_lines(sheet: Optional[dict]) -> list:
    if not sheet:
        return ["  (no fact sheet stored)"]
    lines = []
    for f in sheet.get("fact_sheet_json", {}).get("facts", []):
        values = ", ".join(f"{p['label']} {p['display']}" for p in f.get("series", []))
        change = f.get("change")
        change_s = f"; {change['direction']} {change['display']}{' points' if change['unit'] == 'points' else ''}" if change else ""
        flags = [x for x in f.get("suppression_flags", []) if x != "peer_n_below_20"]
        flag_s = f"  [{'; '.join(flags)}]" if flags else ""
        lines.append(f"  {f['id']:<28} {f['source_name']}: {values}{change_s}{flag_s}")
    return lines


def cmd_show(api: Api, args: argparse.Namespace, out=sys.stdout) -> int:
    row = fetch_insight(api, args.school_id)
    sheet = fetch_fact_sheet(api, args.school_id)
    details = row.get("judge_details") or {}
    print(f"{row['school_id']}  status={row['review_status']}  public_visible={row['public_visible']}  published_at={row.get('published_at')}", file=out)
    print(f"writer: {row['writer_kind']} ({row['writer_model']})", file=out)
    conf = row.get("judge_confidence")
    print(f"judge:  {row['judge_kind']} ({row.get('judge_model') or '-'}) verdict={row['judge_verdict']} confidence={conf if conf is not None else '-'}", file=out)
    for note in details.get("notes", []):
        print(f"  judge note: {note}", file=out)
    print(f"flags:  {', '.join(row.get('flag_reasons') or []) or '-'}", file=out)
    for v in row.get("code_check_violations") or []:
        print(f"  check: {v.get('rule')}: {v.get('detail')}", file=out)
    print(f"\n{row['paragraph_text']}\n", file=out)
    print(f"tagged: {row['tagged_text']}", file=out)
    print(f"{row['source_summary']} (updated with the {row.get('updated_with_cds_year') or '-'} CDS)\n", file=out)
    print("facts:", file=out)
    for line in fact_lines(sheet):
        print(line, file=out)
    if sheet:
        print("ranked signals:", file=out)
        for i, s in enumerate(sheet.get("ranked_signals_json", [])[:8], 1):
            print(f"  {i}. {s['fact_id']} ({s['kind']}, {s['score']}): {s['why']}", file=out)
    return 0


def run_checks(tagged: str, fact_sheet: dict, runner: Runner = subprocess.run) -> dict:
    """checks.ts through tools/insights/check_text.ts: the worker's own rules."""
    proc = runner(
        ["node", "--import", str(ROOT / "tools/trends/register-ts.mjs"), str(ROOT / "tools/insights/check_text.ts")],
        input=json.dumps({"tagged_text": tagged, "fact_sheet": fact_sheet}),
        capture_output=True,
        text=True,
        cwd=str(ROOT),
        timeout=60,
    )
    if proc.returncode not in (0, 1):
        raise ReviewError(f"check_text.ts failed (exit {proc.returncode}): {proc.stderr.strip()[:300]}")
    return json.loads(proc.stdout)


def write(api: Api, school_id: str, input_hash: str, patch: dict, apply: bool, out) -> None:
    print(json.dumps({"school_id": school_id, "patch": patch}, ensure_ascii=False, indent=1), file=out)
    if not apply:
        print("dry run: nothing written (pass --apply)", file=out)
        return
    # Only the draft that was read: a newer worker run (new hash) is never approved blind.
    rows = api.patch(f"school_insights?school_id=eq.{q(school_id)}&input_hash=eq.{q(input_hash)}", patch)
    if not rows:
        raise ReviewError(f"{school_id}: the draft changed since it was read (new input hash); run show again")
    print(f"written: {school_id} -> {rows[0]['review_status']}, public_visible={rows[0]['public_visible']}", file=out)


def revalidate(args: argparse.Namespace, env: Mapping[str, str], out, opener: Opener) -> None:
    if not getattr(args, "revalidate", False):
        return
    if not args.apply:
        print("dry run: would revalidate the school page", file=out)
        return
    result = notify_school_revalidation([args.school_id], env, opener=opener)
    if not result["enabled"]:
        print("revalidate skipped: set QUADFILE_REVALIDATE_URL and REVALIDATE_SECRET", file=out)
    else:
        print(f"revalidated: sent={result['sent']} errors={result['errors']}", file=out)


def cmd_approve(api: Api, args: argparse.Namespace, out=sys.stdout) -> int:
    row = fetch_insight(api, args.school_id)
    if row["review_status"] == "failed" and not args.force:
        raise ReviewError(f"{args.school_id} failed its checks or the judge; fix it with `edit`, or pass --force")
    if row["review_status"] == "suppressed" and "takedown" in (row.get("flag_reasons") or []) and not args.force:
        raise ReviewError(f"{args.school_id} was hidden by an ADR 0008 takedown; wait for the next worker run")
    stamp = now_iso()
    patch = {"review_status": "approved", "public_visible": True, "published_at": stamp, "updated_at": stamp}
    write(api, args.school_id, row["input_hash"], patch, args.apply, out)
    return 0


def cmd_edit(api: Api, args: argparse.Namespace, out=sys.stdout, runner: Runner = subprocess.run) -> int:
    row = fetch_insight(api, args.school_id)
    # Same ADR 0008 guard as approve: an edit publishes, so it must not bring back a takedown.
    if row["review_status"] == "suppressed" and "takedown" in (row.get("flag_reasons") or []) and not args.force:
        raise ReviewError(f"{args.school_id} was hidden by an ADR 0008 takedown; wait for the next worker run")
    tagged = re.sub(r"\s+", " ", Path(args.text_file).read_text(encoding="utf-8")).strip()
    if not tagged:
        raise ReviewError("the text file is empty")
    flags = list(row.get("flag_reasons") or [])
    violations: list = []
    if args.skip_checks:
        flags.append("operator_edit_unchecked")
    else:
        if not TAG.search(tagged):
            raise ReviewError("the edit has no fact tags; write numbers as 24%{admit_rate} (see `show`), or pass --skip-checks")
        sheet = fetch_fact_sheet(api, args.school_id)
        if not sheet:
            raise ReviewError(f"no fact sheet for {args.school_id}; cannot check the edit")
        result = run_checks(tagged, sheet["fact_sheet_json"], runner)
        violations = result.get("violations", [])
        for v in violations:
            print(f"  check: {v.get('rule')}: {v.get('detail')}", file=out)
        if not result.get("pass") and not args.force:
            raise ReviewError(f"the edit fails {len(violations)} check(s); fix it, or pass --force")
        flags.append("operator_edit")
    stamp = now_iso()
    patch = {
        "paragraph_text": strip_tags(tagged),
        "tagged_text": tagged,
        "review_status": "edited",
        "public_visible": True,
        "published_at": stamp,
        "updated_at": stamp,
        "code_check_violations": violations,
        "flag_reasons": sorted(set(flags)),
    }
    write(api, args.school_id, row["input_hash"], patch, args.apply, out)
    return 0


def cmd_suppress(api: Api, args: argparse.Namespace, out=sys.stdout) -> int:
    row = fetch_insight(api, args.school_id)
    reason = args.reason.strip()
    if not reason:
        raise ReviewError("--reason is required")
    flags = sorted(set(list(row.get("flag_reasons") or []) + [f"operator_suppressed: {reason}"]))
    patch = {"review_status": "suppressed", "public_visible": False, "updated_at": now_iso(), "flag_reasons": flags}
    write(api, args.school_id, row["input_hash"], patch, args.apply, out)
    return 0


# ------------------------------------------------------------------ main


def parse_args(argv: Optional[list] = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Review PRD 041 school summary paragraphs (dry run unless --apply).")
    sub = p.add_subparsers(dest="command", required=True)
    ls = sub.add_parser("list", help="list drafts")
    ls.add_argument("--status", choices=STATUSES)
    ls.add_argument("--limit", type=int, default=50)
    sh = sub.add_parser("show", help="show one draft with its fact sheet")
    sh.add_argument("school_id")
    for name, help_ in (("approve", "publish a draft"), ("edit", "replace the text and publish"), ("suppress", "hide a paragraph")):
        c = sub.add_parser(name, help=help_)
        c.add_argument("school_id")
        c.add_argument("--apply", action="store_true", help="write the change (default: dry run)")
        c.add_argument("--revalidate", action="store_true", help="expire the school page after writing")
        if name in ("approve", "edit"):
            c.add_argument("--force", action="store_true", help="approve a failed draft / keep an edit that fails checks / override the takedown guard (ADR 0008: only after the source is back)")
        if name == "edit":
            c.add_argument("--text-file", required=True, help="the new paragraph, with fact tags")
            c.add_argument("--skip-checks", action="store_true", help="store untagged text without running the checks")
        if name == "suppress":
            c.add_argument("--reason", required=True)
    args = p.parse_args(argv)
    if getattr(args, "limit", 1) < 1:
        p.error("--limit must be positive")
    return args


def main(
    argv: Optional[list] = None,
    env: Optional[Mapping[str, str]] = None,
    opener: Opener = urllib.request.urlopen,
    runner: Runner = subprocess.run,
    out=sys.stdout,
) -> int:
    args = parse_args(argv)
    env = os.environ if env is None else env
    try:
        api = Api(env, opener)
        if args.command == "list":
            return cmd_list(api, args, out)
        if args.command == "show":
            return cmd_show(api, args, out)
        if args.command == "approve":
            cmd_approve(api, args, out)
        elif args.command == "edit":
            cmd_edit(api, args, out, runner)
        else:
            cmd_suppress(api, args, out)
        revalidate(args, env, out, opener)
        return 0
    except ReviewError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
