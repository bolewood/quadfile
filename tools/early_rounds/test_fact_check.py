"""Offline tests for tools/early_rounds/fact_check.py. No network."""
from __future__ import annotations

import copy
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from tools.early_rounds import fact_check
from tools.early_rounds.watch import FetchResult

REPO = Path(__file__).resolve().parents[2]
STORE = json.loads((REPO / "data" / "early-rounds" / "schools.json").read_text(encoding="utf-8"))

LONG_WILLIAMS_HTML = """<!doctype html>
<html>
<head><title>College admits 21.4 percent of Early Decision applicants - Williams Record</title></head>
<body>
  <nav><a href="/">Home</a></nav>
  <article>
    <h1>College admits 21.4 percent of early decision applicants to Class of 2031</h1>
    <p>Williams College admitted 273 students from 1,273 Early Decision applicants to the Class of 2031
    on December 12, 2026, a 21.4 percent admission rate, according to Dean of Admission Liz Creighton.</p>
    <p>In addition, 17 students were matched on Dec. 1 through QuestBridge National College Match and are
    excluded from the 273 ED figure. Another 902 applicants were denied, 87 were deferred, and 11 withdrew.</p>
  </article>
  <footer>Copyright Williams Record</footer>
</body>
</html>
"""


def _school(data: dict[str, Any], school_id: str) -> dict[str, Any]:
    return copy.deepcopy(next(s for s in data["schools"] if s["school_id"] == school_id))


def _make_git_repo(
    tmp_path: Path,
    base_data: dict[str, Any],
    head_data: dict[str, Any],
    *,
    sync_web: bool = True,
    extra_file: str | None = None,
) -> Path:
    """Create a minimal two-commit repo (`base` -> `head`) without network."""
    repo = tmp_path / "repo"
    (repo / "data" / "early-rounds").mkdir(parents=True)
    (repo / "web" / "src" / "data").mkdir(parents=True)
    subprocess.run(["git", "init", "-b", "main", str(repo)], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@quadfile.org"], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.name", "Test"], check=True)

    base_raw = json.dumps(base_data, indent=2) + "\n"
    (repo / "data" / "early-rounds" / "schools.json").write_text(base_raw, encoding="utf-8")
    (repo / "web" / "src" / "data" / "early-rounds.json").write_text(base_raw, encoding="utf-8")
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-m", "base"], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(repo), "tag", "base"], check=True)

    head_raw = json.dumps(head_data, indent=2) + "\n"
    (repo / "data" / "early-rounds" / "schools.json").write_text(head_raw, encoding="utf-8")
    (repo / "web" / "src" / "data" / "early-rounds.json").write_text(
        head_raw if sync_web else base_raw, encoding="utf-8"
    )
    if extra_file:
        p = repo / extra_file
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("stray edit\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-m", "head"], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(repo), "tag", "head"], check=True)
    return repo


def _pending_williams_pair() -> tuple[dict[str, Any], dict[str, Any]]:
    base = {
        "last_verified": "2026-12-11",
        "cycle": "2026-27",
        "schools": [_school(STORE, "williams-college"), _school(STORE, "johns-hopkins")],
    }
    base["schools"][0]["dec_2026"] = {
        "status": "Pending",
        "scheduled_or_released": "By Dec 14, 2026 (scheduled)",
        "released_date": None,
        "plan_round": "Early Decision",
        "applications": None,
        "admitted": None,
        "calculated_rate": None,
        "published_rate": None,
        "footnote": None,
        "source_name": None,
        "source_type": None,
        "source_url": None,
        "last_checked": "2026-12-09",
    }
    head = copy.deepcopy(base)
    head["last_verified"] = "2026-12-12"
    head["schools"][0]["dec_2026"] = {
        "status": "Released",
        "scheduled_or_released": "Released Dec 12, 2026",
        "released_date": "2026-12-12",
        "plan_round": "Early Decision",
        "applications": 1273,
        "admitted": 273,
        "calculated_rate": 0.214454,
        "published_rate": None,
        "footnote": "Excludes 17 QuestBridge National College Match admits on Dec 1; 902 denied, 87 deferred, and 11 withdrew.",
        "source_name": "Williams Record",
        "source_type": "Student paper",
        "source_url": "https://williamsrecord.com/474502/news/college-admits-21-4-percent/",
        "last_checked": "2026-12-12",
    }
    return base, head


def _decisions_payload(use_value_key: bool, choice_val: str = "pass", conf: float = 0.98) -> dict[str, Any]:
    key = "value" if use_value_key else "choice"
    opp = "fail" if choice_val == "pass" else "pass"
    return {
        "model": "google/gemini-decision-1" if use_value_key else "typesafe/jev-latest",
        "answers": {
            q: {key: choice_val, "probabilities": {choice_val: conf, opp: round(1.0 - conf, 4)}, "confidence": conf}
            for q in fact_check.DECISION_QUESTIONS
        },
        "usage": {"cost": 0.0004},
    }


def _ok_fetch(url: str) -> FetchResult:
    return FetchResult(url=url, status=200, body=LONG_WILLIAMS_HTML, content_type="text/html")


# --- model routing & parsers ----------------------------------------------


def test_resolve_judge_mode():
    assert fact_check.resolve_judge_mode("google/gemini-decision-1") == "decisions"
    assert fact_check.resolve_judge_mode("gemini-decision-1") == "decisions"
    assert fact_check.resolve_judge_mode("~typesafe/jev-latest") == "decisions"
    assert fact_check.resolve_judge_mode("typesafe/jev-latest") == "decisions"
    assert fact_check.resolve_judge_mode("google/gemini-3.8-flash") == "chat"


def test_parse_chat_judge_handles_fenced_and_invalid_json():
    fenced = '```json\n{"pass": true, "confidence": 0.91, "issues": [], "summary": "Matches primary source."}\n```'
    ok = fact_check.parse_chat_judge(fenced)
    assert ok == {
        "pass": True,
        "confidence": 0.91,
        "issues": [],
        "summary": "Matches primary source.",
        "error": None,
    }
    bad = fact_check.parse_chat_judge("not json at all")
    assert bad["pass"] is None and bad["error"]


# --- Decisions primary passes (Gemini Decision 1 & Jev) -------------------


@pytest.mark.parametrize(
    ("model", "use_value_key"),
    [
        ("google/gemini-decision-1", True),
        ("~typesafe/jev-latest", False),
    ],
)
def test_clean_decisions_pass_and_markdown(tmp_path: Path, model: str, use_value_key: bool):
    base, head = _pending_williams_pair()
    repo = _make_git_repo(tmp_path, base, head)
    calls: list[tuple[str, dict[str, Any]]] = []

    def fake_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        calls.append((url, payload))
        assert url == fact_check.DECISIONS_URL
        assert payload["model"] == model
        assert set(payload["questions"]) == set(fact_check.DECISION_QUESTIONS)
        return 200, {}, json.dumps(_decisions_payload(use_value_key=use_value_key))

    report = fact_check.run_fact_check(
        repo=repo,
        base="base",
        head="head",
        api_key="or-test",
        model=model,
        fetch_fn=_ok_fetch,
        post_fn=fake_post,
    )
    assert len(calls) == 1
    assert report["overall_verdict"] == "PASS"
    assert report["auto_merge_eligible"] is True
    assert "WOULD AUTO-MERGE (manual merge active)" in report["markdown"]
    assert report["budget"]["calls"] == 1
    assert report["schools"][0]["primary_judge"]["kind"] == "openrouter_decisions"


# --- Escalation behavior --------------------------------------------------


def test_low_confidence_decisions_escalates_to_gemini_and_stays_flagged(tmp_path: Path):
    base, head = _pending_williams_pair()
    repo = _make_git_repo(tmp_path, base, head)
    urls_called: list[str] = []

    def fake_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        urls_called.append(url)
        if url == fact_check.DECISIONS_URL:
            return 200, {}, json.dumps(_decisions_payload(use_value_key=True, choice_val="pass", conf=0.60))
        return 200, {}, json.dumps({
            "model": "google/gemini-3.8-flash",
            "choices": [{"message": {"content": json.dumps({
                "pass": True,
                "confidence": 0.94,
                "issues": [],
                "summary": "Counts look right, though wording on deferred pool is brief.",
            })}}],
            "usage": {"cost": 0.0012},
        })

    report = fact_check.run_fact_check(
        repo=repo,
        base="base",
        head="head",
        api_key="or-test",
        fetch_fn=_ok_fetch,
        post_fn=fake_post,
    )
    assert urls_called == [fact_check.DECISIONS_URL, fact_check.CHAT_COMPLETIONS_URL]
    assert report["overall_verdict"] == "FLAGGED"
    assert report["auto_merge_eligible"] is False
    assert report["schools"][0]["escalation_judge"]["model"] == "google/gemini-3.8-flash"
    assert any("Gemini" in n for n in report["schools"][0]["notes"])
    assert "WOULD HOLD FOR REVIEW (FLAGGED)" in report["markdown"]


def test_decisions_fail_stays_fail_even_if_gemini_escalation_passes(tmp_path: Path):
    base, head = _pending_williams_pair()
    repo = _make_git_repo(tmp_path, base, head)

    def fake_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        if url == fact_check.DECISIONS_URL:
            dec = _decisions_payload(use_value_key=True, choice_val="pass", conf=0.96)
            dec["answers"]["counts_and_rate"] = {"value": "fail", "probabilities": {"fail": 0.92}, "confidence": 0.92}
            return 200, {}, json.dumps(dec)
        return 200, {}, json.dumps({
            "model": "google/gemini-3.8-flash",
            "choices": [{"message": {"content": json.dumps({
                "pass": True,
                "confidence": 0.90,
                "issues": [],
                "summary": "Numbers appear consistent.",
            })}}],
            "usage": {"cost": 0.001},
        })

    report = fact_check.run_fact_check(
        repo=repo,
        base="base",
        head="head",
        api_key="or-test",
        fetch_fn=_ok_fetch,
        post_fn=fake_post,
    )
    assert report["overall_verdict"] == "FAIL"
    assert report["auto_merge_eligible"] is False
    assert "WOULD HOLD FOR REVIEW (FAIL)" in report["markdown"]


# --- Direct chat judge mode -----------------------------------------------


def test_direct_gemini_chat_judge_pass_and_fail(tmp_path: Path):
    base, head = _pending_williams_pair()
    repo = _make_git_repo(tmp_path, base, head)

    def pass_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        assert url == fact_check.CHAT_COMPLETIONS_URL
        return 200, {}, json.dumps({
            "model": "google/gemini-3.8-flash",
            "choices": [{"message": {"content": json.dumps({
                "pass": True, "confidence": 0.97, "issues": [], "summary": "All Williams ED figures match."
            })}}],
            "usage": {"cost": 0.0008},
        })

    ok_report = fact_check.run_fact_check(
        repo=repo, base="base", head="head", api_key="or-test",
        model="google/gemini-3.8-flash", escalate_model=None,
        fetch_fn=_ok_fetch, post_fn=pass_post,
    )
    assert ok_report["overall_verdict"] == "PASS"
    assert ok_report["auto_merge_eligible"] is True

    def fail_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        return 200, {}, json.dumps({
            "model": "google/gemini-3.8-flash",
            "choices": [{"message": {"content": json.dumps({
                "pass": False,
                "confidence": 0.95,
                "issues": [{"check": "counts_and_rate", "detail": "Wrong count", "quote": "273 admitted"}],
                "summary": "Applicant count mismatch.",
            })}}],
            "usage": {"cost": 0.0008},
        })

    fail_report = fact_check.run_fact_check(
        repo=repo, base="base", head="head", api_key="or-test",
        model="google/gemini-3.8-flash", escalate_model=None,
        fetch_fn=_ok_fetch, post_fn=fail_post,
    )
    assert fail_report["overall_verdict"] == "FAIL"
    assert fail_report["auto_merge_eligible"] is False


# --- Deterministic scope, host, completeness & drift guards ---------------


def test_scope_violation_extra_file_and_unexpected_field_change(tmp_path: Path):
    base, head = _pending_williams_pair()
    repo_extra = _make_git_repo(tmp_path / "extra", base, head, extra_file="web/README.md")
    r1 = fact_check.run_fact_check(repo=repo_extra, base="base", head="head", api_key="or-test", no_llm=True, fetch_fn=_ok_fetch)
    assert r1["overall_verdict"] == "FAIL"
    assert any("scope_violation" in e for e in r1["scope_errors"])

    head_bad = copy.deepcopy(head)
    head_bad["schools"][0]["dec_2025"]["admitted"] = 999
    repo_field = _make_git_repo(tmp_path / "field", base, head_bad)
    r2 = fact_check.run_fact_check(repo=repo_field, base="base", head="head", api_key="or-test", no_llm=True, fetch_fn=_ok_fetch)
    assert r2["overall_verdict"] == "FAIL"
    assert any("unexpected_field_change" in e for e in r2["scope_errors"])


def test_deterministic_school_flags_cover_all_guards():
    s_sched = _school(STORE, "duke")
    s_sched["dec_2026"] = {
        "status": "Pending",
        "scheduled_or_released": "Dec 15, 2026 (scheduled)",
        "released_date": None,
        "plan_round": "Early Decision",
        "applications": None,
        "admitted": None,
        "calculated_rate": None,
        "published_rate": None,
        "footnote": None,
        "source_name": None,
        "source_type": None,
        "source_url": None,
        "last_checked": "2026-12-12",
    }
    assert "schedule_only_no_source_url" in fact_check.deterministic_school_flags(s_sched)

    # Multi-tenant shared host protection: uvaapplication.blogspot.com must NOT authorize evil.blogspot.com
    s_host = _school(STORE, "williams-college")
    s_host["watcher"]["newsroom_url"] = "https://uvaapplication.blogspot.com/"
    s_host["dec_2026"]["source_url"] = "https://other.blogspot.com/2026/ed.html"
    assert any(f.startswith("unrecognized_source_host:") for f in fact_check.deterministic_school_flags(s_host))

    s_host_ok = copy.deepcopy(s_host)
    s_host_ok["dec_2026"]["source_url"] = "https://uvaapplication.blogspot.com/2026/ed.html"
    assert not any(f.startswith("unrecognized_source_host:") for f in fact_check.deterministic_school_flags(s_host_ok))

    # Missing applicant count when Released
    s_jhu = _school(STORE, "johns-hopkins")
    s_jhu["dec_2026"].update({
        "status": "Released",
        "applications": None,
        "admitted": 593,
        "calculated_rate": None,
        "published_rate": None,
        "source_url": "https://hub.jhu.edu/2026/12/11/johns-hopkins-class-of-2031-early-decision/",
    })
    assert "missing_applicant_count" in fact_check.deterministic_school_flags(s_jhu)

    # Released without any figures
    s_empty = copy.deepcopy(s_jhu)
    s_empty["dec_2026"]["admitted"] = None
    assert "released_without_figures" in fact_check.deterministic_school_flags(s_empty)

    # YoY rate drift (>10pp) and volume drift (>40%)
    s_drift = _school(STORE, "williams-college")
    s_drift["dec_2026"]["status"] = "Released"
    s_drift["dec_2026"]["source_url"] = "https://williamsrecord.com/ed-2031/"
    s_drift["dec_2026"]["applications"] = 1000
    s_drift["dec_2026"]["admitted"] = 500  # 50% vs dec_2025 25.2%
    s_drift["dec_2026"]["calculated_rate"] = 0.50
    assert any(f.startswith("yoy_drift_outlier:rate_") for f in fact_check.deterministic_school_flags(s_drift))

    s_vol = copy.deepcopy(s_drift)
    s_vol["dec_2026"]["applications"] = 2000  # +95% vs 1023, rate stays ~25%
    s_vol["dec_2026"]["admitted"] = 500
    s_vol["dec_2026"]["calculated_rate"] = 0.25
    assert any(f.startswith("yoy_drift_outlier:apps_") for f in fact_check.deterministic_school_flags(s_vol))


def test_fetch_failures_flag_school_without_calling_llm(tmp_path: Path):
    base, head = _pending_williams_pair()
    repo = _make_git_repo(tmp_path, base, head)
    post_called = False

    def should_not_post(*args, **kwargs):
        nonlocal post_called
        post_called = True
        raise AssertionError("OpenRouter must not be called when primary fetch fails")

    def err_fetch(url: str) -> FetchResult:
        return FetchResult(url=url, status=403, body="", error="HTTP 403")

    r_err = fact_check.run_fact_check(
        repo=repo, base="base", head="head", api_key="or-test",
        fetch_fn=err_fetch, post_fn=should_not_post,
    )
    assert not post_called
    assert r_err["overall_verdict"] == "FLAGGED"
    assert any("source_fetch_failed" in n for n in r_err["schools"][0]["notes"])

    def short_fetch(url: str) -> FetchResult:
        return FetchResult(url=url, status=200, body="<html><body><p>Blocked</p></body></html>")

    r_short = fact_check.run_fact_check(
        repo=repo, base="base", head="head", api_key="or-test",
        fetch_fn=short_fetch, post_fn=should_not_post,
    )
    assert not post_called
    assert r_short["overall_verdict"] == "FLAGGED"
    assert any("source_fetch_failed" in n for n in r_short["schools"][0]["notes"])


# --- Retry & Budget cap ---------------------------------------------------


def test_http_429_retries_honoring_retry_after_and_budget_cap():
    sleeps: list[float] = []
    attempts = 0

    def fake_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return 429, {"Retry-After": "2"}, "rate limited"
        return 200, {}, json.dumps(_decisions_payload(use_value_key=True))

    budget = fact_check.Budget(max_calls=2, max_usd=0.03, fallback_usd_per_call=0.02)
    client = fact_check.OpenRouterClient("or-test", budget, post_fn=fake_post, sleep_fn=sleeps.append)
    res = client.decide("google/gemini-decision-1", "{}", fact_check.DECISION_QUESTIONS, "test-1")
    assert attempts == 2
    assert sleeps == [2.0]
    assert res["usd"] == 0.0004
    assert budget.calls == 1

    # Exceed call/USD budget on second or third call:
    client.decide("google/gemini-decision-1", "{}", fact_check.DECISION_QUESTIONS, "test-2")
    with pytest.raises(fact_check.BudgetExceededError):
        client.decide("google/gemini-decision-1", "{}", fact_check.DECISION_QUESTIONS, "test-3")


def _minimal_pdf_bytes(text: str) -> bytes:
    """Build a tiny valid single-page PDF 1.4 containing `text`."""
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 72 720 Td ({escaped}) Tj ET\n".encode("latin-1")
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        f"5 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"endstream\nendobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
    return bytes(out)


def test_extract_document_text_reads_pdf_and_falls_back_to_pdftotext(monkeypatch):
    long_line = (
        "December 15, 2026 Northwestern Class of 2031 Early Decision context letter "
        "over 6,000 Early Decision applications received for the fall cohort."
    )
    pdf = _minimal_pdf_bytes(long_line)
    res = FetchResult(
        url="https://admissions.northwestern.edu/docs/ed_context_2026.pdf",
        status=200,
        body="%PDF-1.4 binary",
        content_type="application/pdf",
        raw=pdf,
    )
    assert fact_check.is_pdf_response(res) is True
    _, text = fact_check.extract_document_text(res)
    assert "Northwestern Class of 2031 Early Decision" in text
    assert "6,000" in text

    # Simulate an environment without pypdf and verify pdftotext fallback.
    monkeypatch.setitem(sys.modules, "pypdf", None)
    calls: list[list[str]] = []

    def fake_run(cmd, *, input=None, capture_output=False, timeout=None, check=False):
        calls.append(list(cmd))
        return subprocess.CompletedProcess(
            cmd,
            0,
            stdout=b"Northwestern Class of 2031 Early Decision\nOver 6,000 applications.\n",
            stderr=b"",
        )

    monkeypatch.setattr(fact_check.subprocess, "run", fake_run)
    _, fb_text = fact_check.extract_document_text(res)
    assert calls == [["pdftotext", "-", "-"]]
    assert "Over 6,000 applications." in fb_text
