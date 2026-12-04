"""Offline tests for tools/insights/review.py. No network, no node: HTTP goes to
a fake opener and the checks subprocess to a fake runner.

  python -m pytest tools/insights/test_review.py -q
"""

from __future__ import annotations

import io
import json
import subprocess
import sys
import urllib.error
import urllib.parse
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import review  # noqa: E402

ENV = {
    "SUPABASE_URL": "https://example.supabase.co",
    "SUPABASE_SERVICE_ROLE_KEY": "service-key",
    "QUADFILE_REVALIDATE_URL": "https://www.quadfile.org/api/revalidate",
    "REVALIDATE_SECRET": "secret",
}
HASH = "a" * 64

ROW = {
    "school_id": "example-college",
    "input_hash": HASH,
    "paragraph_text": "Example College admitted 24% of applicants for fall 2025.",
    "tagged_text": "Example College admitted 24%{admit_rate} of applicants for fall 2025.",
    "writer_kind": "llm",
    "writer_model": "anthropic/claude-sonnet-4.5",
    "judge_kind": "jev_decisions",
    "judge_model": "typesafe/jev-latest",
    "judge_verdict": "flagged",
    "judge_confidence": 0.7,
    "judge_details": {"notes": ["product_voice: confidence 0.70 below 0.75"]},
    "code_check_violations": [],
    "flag_reasons": ["first_paragraph", "judge_low_confidence"],
    "review_status": "pending",
    "public_visible": False,
    "source_summary": "Based on CDS 2022–23 to 2025–26",
    "updated_with_cds_year": "2025–26",
    "generated_at": "2026-12-04T00:00:00Z",
    "published_at": None,
}
SHEET = {
    "school_id": "example-college",
    "input_hash": HASH,
    "fact_sheet_json": {
        "facts": [
            {
                "id": "admit_rate",
                "source_name": "Common Data Set",
                "series": [{"label": "fall 2022", "display": "31%"}, {"label": "fall 2025", "display": "24%"}],
                "change": {"direction": "down", "display": "7", "unit": "points"},
                "suppression_flags": ["peer_n_below_20"],
            }
        ]
    },
    "ranked_signals_json": [{"fact_id": "admit_rate", "kind": "change", "score": 1.2, "why": "peer z -1.2"}],
}


class FakeResponse(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeOpener:
    """Records every request; answers PostgREST reads from fixed rows."""

    def __init__(self, row=None, sheet=SHEET, patch_rows=None, listing=None):
        self.row = dict(ROW if row is None else row)
        self.sheet = sheet
        self.patch_rows = patch_rows
        self.listing = listing
        self.requests = []

    def __call__(self, req, timeout=None):
        body = json.loads(req.data.decode("utf-8")) if req.data else None
        self.requests.append({"method": req.get_method(), "url": req.full_url, "body": body, "headers": dict(req.header_items())})
        url = req.full_url
        if url.startswith(ENV["QUADFILE_REVALIDATE_URL"]):
            return FakeResponse(b"{}")
        path = urllib.parse.unquote(url.split("/rest/v1/", 1)[1])
        if req.get_method() == "PATCH":
            rows = self.patch_rows if self.patch_rows is not None else [{**self.row, **body}]
            return FakeResponse(json.dumps(rows).encode())
        if path.startswith("school_insights?school_id=eq."):
            return FakeResponse(json.dumps([self.row] if self.row else []).encode())
        if path.startswith("school_fact_sheets?"):
            return FakeResponse(json.dumps([self.sheet] if self.sheet else []).encode())
        if path.startswith("school_insights?"):
            return FakeResponse(json.dumps(self.listing if self.listing is not None else [self.row]).encode())
        raise AssertionError(f"unexpected request {url}")

    def patches(self):
        return [r for r in self.requests if r["method"] == "PATCH"]


def run(argv, opener, runner=None):
    out = io.StringIO()
    code = review.main(argv, env=ENV, opener=opener, runner=runner or fail_runner, out=out)
    return code, out.getvalue()


def fail_runner(*_a, **_k):
    raise AssertionError("the checks subprocess should not run here")


def checks_runner(result: dict, calls: list):
    def runner(cmd, input, **kwargs):
        calls.append({"cmd": cmd, "input": json.loads(input)})
        return subprocess.CompletedProcess(cmd, 0 if result["pass"] else 1, stdout=json.dumps(result), stderr="")

    return runner


# ------------------------------------------------------------------ list / show


def test_list_flagged_filters_pending_rows_with_flags():
    opener = FakeOpener()
    code, out = run(["list", "--status", "flagged", "--limit", "5"], opener)
    assert code == 0
    url = urllib.parse.unquote(opener.requests[0]["url"])
    assert "review_status=eq.pending" in url and "flag_reasons=neq.{}" in url and "limit=5" in url
    assert "example-college" in out and "first_paragraph,judge_low_confidence" in out and "hidden" in out


def test_list_by_status_uses_service_role_key():
    opener = FakeOpener(listing=[])
    code, out = run(["list", "--status", "failed"], opener)
    assert code == 0 and "no rows" in out
    req = opener.requests[0]
    assert "review_status=eq.failed" in req["url"]
    assert req["headers"]["Authorization"] == "Bearer service-key"


def test_show_prints_paragraph_judge_checks_flags_facts_and_signals():
    code, out = run(["show", "example-college"], FakeOpener())
    assert code == 0
    for text in (
        ROW["paragraph_text"],
        "verdict=flagged confidence=0.7",
        "judge note: product_voice: confidence 0.70 below 0.75",
        "flags:  first_paragraph, judge_low_confidence",
        "admit_rate",
        "fall 2022 31%, fall 2025 24%; down 7 points",
        "1. admit_rate (change, 1.2): peer z -1.2",
    ):
        assert text in out
    assert "peer_n_below_20" not in out


def test_missing_credentials_fail_cleanly(capsys):
    code = review.main(["list"], env={}, opener=FakeOpener(), out=io.StringIO())
    assert code == 1
    assert "SUPABASE_SERVICE_ROLE_KEY" in capsys.readouterr().err


# ------------------------------------------------------------------ approve


def test_approve_is_a_dry_run_by_default():
    opener = FakeOpener()
    code, out = run(["approve", "example-college"], opener)
    assert code == 0
    assert opener.patches() == []
    assert '"review_status": "approved"' in out and "dry run: nothing written" in out


def test_approve_apply_publishes_only_the_draft_that_was_read_and_revalidates():
    opener = FakeOpener()
    code, out = run(["approve", "example-college", "--apply", "--revalidate"], opener)
    assert code == 0
    (patch,) = opener.patches()
    assert f"input_hash=eq.{HASH}" in patch["url"] and "school_id=eq.example-college" in patch["url"]
    assert patch["body"]["review_status"] == "approved"
    assert patch["body"]["public_visible"] is True
    assert patch["body"]["published_at"]
    reval = [r for r in opener.requests if r["url"] == ENV["QUADFILE_REVALIDATE_URL"]]
    assert len(reval) == 1 and reval[0]["body"] == {"school_ids": ["example-college"]}
    assert reval[0]["headers"]["Authorization"] == "Bearer secret"
    assert "revalidated: sent=1" in out


def test_approve_refuses_a_failed_draft_without_force():
    opener = FakeOpener(row={**ROW, "review_status": "failed"})
    code, _ = run(["approve", "example-college", "--apply"], opener)
    assert code == 1 and opener.patches() == []
    code, _ = run(["approve", "example-college", "--apply", "--force"], opener)
    assert code == 0 and len(opener.patches()) == 1


def test_approve_refuses_a_takedown():
    opener = FakeOpener(row={**ROW, "review_status": "suppressed", "flag_reasons": ["takedown"]})
    code, _ = run(["approve", "example-college", "--apply"], opener)
    assert code == 1 and opener.patches() == []


def test_approve_detects_a_newer_draft():
    opener = FakeOpener(patch_rows=[])
    code, _ = run(["approve", "example-college", "--apply"], opener)
    assert code == 1


def test_revalidate_is_not_sent_on_a_dry_run():
    opener = FakeOpener()
    code, out = run(["approve", "example-college", "--revalidate"], opener)
    assert code == 0 and "would revalidate" in out
    assert not any(r["url"] == ENV["QUADFILE_REVALIDATE_URL"] for r in opener.requests)


# ------------------------------------------------------------------ edit


def test_edit_runs_the_worker_checks_and_publishes_as_edited(tmp_path):
    text = tmp_path / "p.txt"
    text.write_text("Example College admitted 24%{admit_rate} of applicants\nfor fall 2025.\n", encoding="utf-8")
    calls = []
    opener = FakeOpener()
    code, _ = run(["edit", "example-college", "--text-file", str(text), "--apply"], opener, checks_runner({"pass": True, "violations": []}, calls))
    assert code == 0
    assert calls[0]["cmd"][-1].endswith("tools/insights/check_text.ts")
    assert calls[0]["input"]["fact_sheet"] == SHEET["fact_sheet_json"]
    (patch,) = opener.patches()
    body = patch["body"]
    assert body["tagged_text"] == "Example College admitted 24%{admit_rate} of applicants for fall 2025."
    assert body["paragraph_text"] == "Example College admitted 24% of applicants for fall 2025."
    assert body["review_status"] == "edited" and body["public_visible"] is True
    assert "operator_edit" in body["flag_reasons"]


def test_edit_that_fails_checks_is_refused_unless_forced(tmp_path):
    text = tmp_path / "p.txt"
    text.write_text("Example College admitted 25%{admit_rate} of applicants for fall 2025.", encoding="utf-8")
    failing = {"pass": False, "violations": [{"rule": "number_matches_fact", "detail": "25% is not a value of admit_rate"}]}
    opener = FakeOpener()
    code, out = run(["edit", "example-college", "--text-file", str(text), "--apply"], opener, checks_runner(failing, []))
    assert code == 1 and opener.patches() == []
    assert "number_matches_fact" in out
    code, _ = run(["edit", "example-college", "--text-file", str(text), "--apply", "--force"], opener, checks_runner(failing, []))
    assert code == 0
    assert opener.patches()[0]["body"]["code_check_violations"] == failing["violations"]


def test_edit_without_tags_needs_skip_checks(tmp_path):
    text = tmp_path / "p.txt"
    text.write_text("Example College admitted 24% of applicants for fall 2025.", encoding="utf-8")
    opener = FakeOpener()
    code, _ = run(["edit", "example-college", "--text-file", str(text), "--apply"], opener)
    assert code == 1 and opener.patches() == []
    code, _ = run(["edit", "example-college", "--text-file", str(text), "--apply", "--skip-checks"], opener)
    assert code == 0
    assert "operator_edit_unchecked" in opener.patches()[0]["body"]["flag_reasons"]


def test_edit_refuses_a_takedown_even_with_skip_checks(tmp_path):
    text = tmp_path / "p.txt"
    text.write_text("Example College admitted 24% of applicants for fall 2025.", encoding="utf-8")
    opener = FakeOpener(row={**ROW, "review_status": "suppressed", "flag_reasons": ["takedown"]})
    code, _ = run(["edit", "example-college", "--text-file", str(text), "--apply", "--skip-checks"], opener)
    assert code == 1 and opener.patches() == []
    code, _ = run(["edit", "example-college", "--text-file", str(text), "--apply", "--skip-checks", "--force"], opener)
    assert code == 0 and len(opener.patches()) == 1


# ------------------------------------------------------------------ suppress


def test_suppress_hides_and_records_the_reason():
    opener = FakeOpener(row={**ROW, "review_status": "approved", "public_visible": True})
    code, _ = run(["suppress", "example-college", "--reason", "price looks wrong", "--apply"], opener)
    assert code == 0
    body = opener.patches()[0]["body"]
    assert body["review_status"] == "suppressed" and body["public_visible"] is False
    assert "operator_suppressed: price looks wrong" in body["flag_reasons"]


def test_http_errors_are_reported_not_raised(capsys):
    def opener(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 404, "Not Found", {}, io.BytesIO(b'{"code":"PGRST205"}'))

    code = review.main(["list"], env=ENV, opener=opener, out=io.StringIO())
    assert code == 1
    assert "HTTP 404" in capsys.readouterr().err


def test_check_runner_errors_surface(tmp_path):
    def broken(cmd, input, **kwargs):
        return subprocess.CompletedProcess(cmd, 2, stdout="", stderr="bad input")

    with pytest.raises(review.ReviewError, match="exit 2"):
        review.run_checks("x{admit_rate}", {}, broken)
