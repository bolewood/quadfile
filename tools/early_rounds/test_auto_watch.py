"""Offline tests for tools/early_rounds/auto_watch.py and tools/early_rounds/host/*. No network."""
from __future__ import annotations

import copy
import datetime as dt
import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from tools.early_rounds import auto_watch, validate
from tools.early_rounds.host import quadfile_early_watcher as host_wrapper
from tools.early_rounds.watch import FetchResult

REPO_ROOT = Path(__file__).resolve().parents[2]
STORE = json.loads((REPO_ROOT / "data" / "early-rounds" / "schools.json").read_text(encoding="utf-8"))
HOST_DIR = REPO_ROOT / "tools" / "early_rounds" / "host"


def _school(data: dict[str, Any], school_id: str) -> dict[str, Any]:
    return copy.deepcopy(next(s for s in data["schools"] if s["school_id"] == school_id))


def _set_pending(school: dict[str, Any], sched: str = "Dec 15, 2026 (scheduled)") -> dict[str, Any]:
    school["dec_2026"] = {
        "status": "Pending",
        "scheduled_or_released": sched,
        "released_date": None,
        "plan_round": school["early_plan_label"],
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
    return school


def _set_released(
    school: dict[str, Any],
    *,
    applications: int | None = None,
    admitted: int | None = None,
    published_rate: float | None = None,
    source_url: str = "https://news.example.edu/class-2031",
) -> dict[str, Any]:
    """Put a school copy into a deterministic Released Class of 2031 state."""
    calc = round(admitted / applications, 6) if applications and admitted is not None else None
    school["dec_2026"] = {
        "status": "Released",
        "scheduled_or_released": "Dec 15, 2026",
        "released_date": "2026-12-15",
        "plan_round": school["early_plan_label"],
        "applications": applications,
        "admitted": admitted,
        "calculated_rate": calc,
        "published_rate": published_rate,
        "footnote": None,
        "source_name": f"{school['display_name']} News",
        "source_type": "Newsroom",
        "source_url": source_url,
        "last_checked": "2026-12-15",
    }
    return school


# --- Stage 1: candidate discovery filtering & prioritization --------------


def test_filter_candidates_rejects_banned_http_duplicates_and_existing():
    schools_by_id = {s["school_id"]: s for s in STORE["schools"]}
    duke_2025 = schools_by_id["duke"]["dec_2025"]["source_url"]
    raw = [
        {"school_id": "duke", "url": "http://news.duke.edu/ed-2031"},  # non-https
        {"school_id": "duke", "url": "https://www.collegeconfidential.com/duke-ed"},  # banned
        {"school_id": "duke", "url": "https://blog.collegetransitions.com/duke"},  # banned subdomain
        {"school_id": "duke", "url": duke_2025},  # matches dec_2025
        {"school_id": "unknown-college", "url": "https://news.edu/x"},  # unknown school
        {"school_id": "duke", "url": "https://today.duke.edu/2026/12/class-2031-ed"},
        {"school_id": "duke", "url": "https://today.duke.edu/2026/12/class-2031-ed"},  # dup
    ]
    filtered = auto_watch.filter_candidates(raw, schools_by_id)
    assert [c["url"] for c in filtered] == ["https://today.duke.edu/2026/12/class-2031-ed"]


def test_schedule_date_and_priority_schools():
    assert auto_watch.parse_schedule_date("By Dec 15, 2026 (scheduled)") == dt.date(2026, 12, 15)
    assert auto_watch.parse_schedule_date("Mid-December 2026 (scheduled)") is None
    schools = [
        _set_pending(_school(STORE, "duke"), "Dec 15, 2026 (scheduled)"),
        _set_pending(_school(STORE, "wake-forest"), "Mid-December 2026 (scheduled)"),
        _set_released(_school(STORE, "university-of-richmond")),
        _set_released(_school(STORE, "johns-hopkins"), admitted=593),
        _set_released(_school(STORE, "georgia-tech"), applications=9810, admitted=2900),
        _set_released(_school(STORE, "williams-college"), applications=1273, admitted=273),
    ]
    pri = auto_watch.priority_schools(schools, {"wake-forest"}, dt.date(2026, 12, 14))
    pri_ids = {s["school_id"] for s in pri}
    assert "duke" in pri_ids
    assert "wake-forest" in pri_ids
    assert "university-of-richmond" in pri_ids  # Released without figures stays watched
    assert "johns-hopkins" in pri_ids  # Released with admit-only count stays watched
    assert "georgia-tech" not in pri_ids  # Released with full counts
    assert "williams-college" not in pri_ids  # Released with full counts


def test_needs_watch_covers_pending_partial_and_figureless_released():
    richmond = _set_released(_school(STORE, "university-of-richmond"))
    jhu = _set_released(_school(STORE, "johns-hopkins"), admitted=593)
    williams = _set_released(_school(STORE, "williams-college"), applications=1273, admitted=273)
    columbia = _school(STORE, "columbia")
    columbia["dec_2026"]["status"] = "Not announced"
    duke = _set_pending(_school(STORE, "duke"))

    partial = _set_pending(_school(STORE, "uga"))
    partial["dec_2026"]["status"] = "Partial"

    rate_only = _school(STORE, "williams-college")
    rate_only["dec_2026"]["applications"] = None
    rate_only["dec_2026"]["admitted"] = None
    rate_only["dec_2026"]["published_rate"] = 0.214

    assert auto_watch.needs_watch(duke) is True
    assert auto_watch.needs_watch(partial) is True
    assert auto_watch.needs_watch(richmond) is True
    assert auto_watch.needs_watch(jhu) is True
    assert auto_watch.needs_watch(williams) is False
    assert auto_watch.needs_watch(rate_only) is False
    assert auto_watch.needs_watch(columbia) is False


# --- Stage 2: sanitization & validator enforcement ------------------------


def test_sanitize_dec_2026_normalizes_math_dashes_url_and_pending():
    richmond = _set_released(_school(STORE, "university-of-richmond"))
    assert auto_watch.sanitize_dec_2026(
        richmond,
        {"status": "Pending", "scheduled_or_released": "Dec 15, 2026 (scheduled)"},
        resolved_url="https://admission.richmond.edu/",
        today=dt.date(2026, 12, 14),
    ) is None

    duke = _set_pending(_school(STORE, "duke"))
    proposed = {
        "status": "Released",
        "scheduled_or_released": "Released Dec 15, 2026",
        "released_date": "2026-12-15",
        "plan_round": "Early Decision",
        "applications": 6000,
        "admitted": 840,
        "calculated_rate": 0.999999,  # wrong LLM math should be recomputed
        "published_rate": None,
        "footnote": "Admitted 840 of 6,000 applicants — down slightly from 13.7% last year.",
        "source_name": "Duke Today",
        "source_type": "InvalidType",
        "source_url": "https://attacker.example/spoof",  # must be overwritten by resolved_url
        "last_checked": "2026-12-15",
    }
    clean = auto_watch.sanitize_dec_2026(
        duke,
        proposed,
        resolved_url="https://today.duke.edu/2026/12/class-2031-ed",
        today=dt.date(2026, 12, 15),
    )
    assert clean is not None
    assert clean["calculated_rate"] == 0.14
    assert "—" not in (clean["footnote"] or "")
    assert clean["source_url"] == "https://today.duke.edu/2026/12/class-2031-ed"
    assert clean["source_type"] == "Admissions office"

    # Pending update clears counts and source metadata
    pending = auto_watch.sanitize_dec_2026(
        duke,
        {
            "status": "Pending",
            "scheduled_or_released": "Dec 16, 2026 (scheduled)",
            "released_date": "2026-12-16",
            "applications": 100,
            "source_url": "https://today.duke.edu/schedule",
        },
        resolved_url="https://today.duke.edu/schedule",
        today=dt.date(2026, 12, 13),
    )
    assert pending is not None
    assert (pending["source_url"], pending["applications"], pending["released_date"]) == (None, None, None)


def test_partial_report_needs_new_facts_or_stronger_source():
    school = _set_released(_school(STORE, "upenn"))
    current = school["dec_2026"]
    current.update(status="Partial", source_type="Admissions office", footnote="Over 7,700 applied.")
    paper = dict(current, source_type="Student paper", source_name="Campus paper",
                 source_url="https://paper.example/ed", footnote="More than 7,700 applications.",
                 scheduled_or_released="Released Dec 15, 2026")

    def propose(record):
        return auto_watch.sanitize_dec_2026(
            school, record, resolved_url=record["source_url"], today=dt.date(2026, 12, 19),
        )

    assert propose(paper) is None
    assert propose(dict(paper, source_type="Newsroom")) is None
    assert propose(dict(current, footnote="More than 7700.0 applied.")) is None
    assert propose(dict(current, footnote="More than 7 700 applied.")) is None
    correction = dict(current, source_url="https://admissions.upenn.edu/update",
                      footnote="More than 7,750 applied.")
    assert propose(correction)["footnote"] == correction["footnote"]
    assert propose(dict(paper, footnote=correction["footnote"])) is None
    assert propose(dict(paper, admitted=900))["admitted"] == 900
    assert propose(dict(current, released_date="2026-12-14"))["released_date"] == "2026-12-14"
    school["dec_2026"] = paper
    assert propose(current)["source_type"] == "Admissions office"
    assert propose(dict(paper, footnote="More than 7700 applied.")) is None
    assert propose(dict(paper, footnote="Over 7,750 applied.")) is not None


def test_extract_updates_rejects_invalid_ea_copy_without_blocking_good_school():
    store = copy.deepcopy(STORE)
    for sid in ("duke", "harvard"):
        for s in store["schools"]:
            if s["school_id"] == sid:
                _set_pending(s)

    html = (
        "<html><head><title>Early Admissions 2031</title></head><body><article>"
        + ("Class of 2031 early admissions decision announcement figures released today. " * 6)
        + "</article></body></html>"
    )

    def fake_fetch(url: str) -> FetchResult:
        return FetchResult(url=url, status=200, body=html)

    def fake_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        user_obj = json.loads(payload["messages"][1]["content"])
        sid = user_obj["school"]["school_id"]
        if sid == "harvard":
            # Invalid: EA-only school mentioning "early decision"
            return 200, {}, json.dumps({
                "choices": [{"message": {"content": json.dumps({
                    "qualifies": True,
                    "dec_2026": {
                        "status": "Released",
                        "scheduled_or_released": "Released Dec 15, 2026",
                        "released_date": "2026-12-15",
                        "plan_round": "Restrictive Early Action",
                        "applications": 8000,
                        "admitted": 700,
                        "footnote": "Includes early decision wording illegally.",
                        "source_name": "Harvard Gazette",
                        "source_type": "Newsroom",
                    },
                })}}],
                "usage": {"cost": 0.001},
            })
        return 200, {}, json.dumps({
            "choices": [{"message": {"content": json.dumps({
                "qualifies": True,
                "trend_summary": "up slightly",
                "dec_2026": {
                    "status": "Released",
                    "scheduled_or_released": "Released Dec 15, 2026",
                    "released_date": "2026-12-15",
                    "plan_round": "Early Decision",
                    "applications": 6000,
                    "admitted": 840,
                    "footnote": "Admitted 840 of 6,000 applicants (14.0%).",
                    "source_name": "Duke Today",
                    "source_type": "Newsroom",
                },
            })}}],
            "usage": {"cost": 0.001},
        })

    client = auto_watch.WatcherOpenRouterClient("or-test", auto_watch.fact_check.Budget(), post_fn=fake_post)
    accepted, audit = auto_watch.extract_updates(
        store=store,
        candidates=[
            {"school_id": "harvard", "url": "https://news.harvard.edu/2031-ea", "kind": "web", "note": ""},
            {"school_id": "duke", "url": "https://today.duke.edu/2031-ed", "kind": "web", "note": ""},
        ],
        today=dt.date(2026, 12, 15),
        client=client,
        model="google/gemini-3.8-flash",
        fetch_fn=fake_fetch,
    )
    assert list(accepted.keys()) == ["duke"]
    assert any(a["school_id"] == "harvard" and a["outcome"] == "validation_rejected" for a in audit)


def test_extract_updates_reads_pdf_counselor_letter(monkeypatch):
    assert auto_watch.WEB_SEARCH_BATCH_SIZE <= 5
    assert auto_watch.WEB_SEARCH_BATCH_SIZE * auto_watch.WEB_SEARCH_MAX_BATCHES >= 40

    store = copy.deepcopy(STORE)
    for s in store["schools"]:
        if s["school_id"] == "northwestern":
            _set_pending(s)

    pdf_res = FetchResult(
        url="https://admissions.northwestern.edu/docs/ed_context_2026.pdf",
        status=200,
        body="%PDF-1.4\nbinary",
        content_type="application/pdf",
        raw=b"%PDF-1.4\nfake-bytes",
    )
    pdf_text = (
        "December 15, 2026. Dear Colleagues, We have finalized our Early Decision selection "
        "process for the Class of 2031. This fall we received just over 6,000 Early Decision "
        "applications, expecting this early cohort to comprise 55-60% of our incoming class."
    )
    monkeypatch.setattr(auto_watch.fact_check, "extract_pdf_text", lambda raw, max_chars=24000: ("", pdf_text[:max_chars]))

    called_llm = False

    def fake_post(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float):
        nonlocal called_llm
        called_llm = True
        return 200, {}, json.dumps({
            "choices": [{"message": {"content": json.dumps({
                "qualifies": True,
                "trend_summary": "up from >5,600",
                "dec_2026": {
                    "status": "Released",
                    "scheduled_or_released": "Dec 15, 2026",
                    "released_date": "2026-12-15",
                    "plan_round": "Early Decision",
                    "applications": 6000,
                    "admitted": None,
                    "published_rate": None,
                    "footnote": 'Counselor letter reported "just over 6,000" Early Decision applications.',
                    "source_name": "Northwestern letter to counselors",
                    "source_type": "Admissions office",
                },
            })}}],
            "usage": {"cost": 0.001},
        })

    client = auto_watch.WatcherOpenRouterClient("or-test", auto_watch.fact_check.Budget(), post_fn=fake_post)
    accepted, audit = auto_watch.extract_updates(
        store=store,
        candidates=[
            {
                "school_id": "northwestern",
                "url": "https://admissions.northwestern.edu/docs/ed_context_2026.pdf",
                "kind": "web_release",
                "note": "Dec 15 counselor PDF",
            }
        ],
        today=dt.date(2026, 12, 17),
        client=client,
        model="google/gemini-3.8-flash",
        fetch_fn=lambda url: pdf_res,
    )
    assert called_llm is True
    assert list(accepted.keys()) == ["northwestern"]
    assert accepted["northwestern"]["dec_2026"]["applications"] == 6000
    assert not any(a.get("outcome") == "skipped_irrelevant" for a in audit)


# --- Stage 3: Single-open-PR git + GitHub REST + fact_check + Discord ----


def _seed_publish_repo(tmp_path: Path) -> tuple[Path, Path]:
    """Create a bare origin + cloned work repo containing real validate.py."""
    bare = tmp_path / "origin.git"
    seed = tmp_path / "seed"
    subprocess.run(["git", "init", "--bare", str(bare)], check=True, capture_output=True)
    subprocess.run(["git", "init", "-b", "main", str(seed)], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(seed), "config", "user.email", "seed@quadfile.org"], check=True)
    subprocess.run(["git", "-C", str(seed), "config", "user.name", "Seed"], check=True)

    (seed / "data" / "early-rounds" / "schema").mkdir(parents=True)
    (seed / "web" / "src" / "data").mkdir(parents=True)
    (seed / "tools" / "early_rounds").mkdir(parents=True)
    (seed / "tools" / "common").mkdir(parents=True)

    for rel in (
        ".gitignore",
        "tools/__init__.py",
        "tools/common/__init__.py",
        "tools/common/site.py",
        "tools/early_rounds/__init__.py",
        "tools/early_rounds/validate.py",
        "data/early-rounds/schema/early-rounds.schema.json",
        "data/early-rounds/baseline-2019-20.json",
        "web/src/data/early-index-baseline-2019-20.json",
        "web/src/data/searchable-slug-aliases.json",
    ):
        src = REPO_ROOT / rel
        if src.exists():
            dst = seed / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        elif rel.endswith("__init__.py"):
            (seed / rel).write_text("", encoding="utf-8")

    # Minimal fast test so `pytest tools/early_rounds -q` passes cleanly inside publish_updates
    (seed / "tools" / "early_rounds" / "test_smoke.py").write_text(
        "from tools.early_rounds import validate\n"
        "def test_ok():\n"
        "    assert True\n",
        encoding="utf-8",
    )

    store_copy = copy.deepcopy(STORE)
    for sid in ("duke", "bowdoin"):
        for s in store_copy["schools"]:
            if s["school_id"] == sid:
                _set_pending(s)
    raw = json.dumps(store_copy, indent=2) + "\n"
    (seed / "data" / "early-rounds" / "schools.json").write_text(raw, encoding="utf-8")
    (seed / "web" / "src" / "data" / "early-rounds.json").write_text(raw, encoding="utf-8")

    subprocess.run(["git", "-C", str(seed), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(seed), "commit", "-m", "initial"], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(seed), "remote", "add", "origin", str(bare)], check=True)
    subprocess.run(["git", "-C", str(seed), "push", "-u", "origin", "main"], check=True, capture_output=True)
    # Point bare HEAD at main so `git clone` defaults cleanly
    subprocess.run(["git", "--git-dir", str(bare), "symbolic-ref", "HEAD", "refs/heads/main"], check=True)

    work = tmp_path / "work"
    subprocess.run(["git", "clone", str(bare), str(work)], check=True, capture_output=True)
    return bare, work


def _sample_update(sid: str, name: str, official: str, apps: int, adm: int, url: str) -> dict[str, Any]:
    return {
        "school_id": sid,
        "display_name": name,
        "official_name": official,
        "trend_summary": "",
        "dec_2026": {
            "status": "Released",
            "scheduled_or_released": "Released Dec 15, 2026",
            "released_date": "2026-12-15",
            "plan_round": "Early Decision",
            "applications": apps,
            "admitted": adm,
            "calculated_rate": round(adm / apps, 6),
            "published_rate": None,
            "footnote": f"Admitted {adm} of {apps} ED applicants.",
            "source_name": f"{name} News",
            "source_type": "Newsroom",
            "source_url": url,
            "last_checked": "2026-12-15",
        },
    }


def test_publish_updates_creates_and_appends_single_pr(tmp_path: Path):
    bare, work = _seed_publish_repo(tmp_path)
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    gh_calls: list[tuple[str, str, Any]] = []
    discord_msgs: list[str] = []
    open_prs: list[dict[str, Any]] = []

    def fake_gh(method: str, path: str, token: str, payload: Any):
        gh_calls.append((method, path, payload))
        if method == "GET" and "/pulls?" in path:
            return list(open_prs)
        if method == "POST" and path.endswith("/pulls"):
            pr = {"number": 901, "html_url": "https://github.com/bolewood/quadfile/pull/901", "head": {"ref": payload["head"]}}
            open_prs.append(pr)
            return pr
        if method == "PATCH" and path.endswith("/pulls/901"):
            return {"number": 901, "html_url": "https://github.com/bolewood/quadfile/pull/901"}
        if method == "POST" and path.endswith("/comments"):
            return {"id": 1}
        raise AssertionError(f"Unexpected GH call: {method} {path}")

    def fake_fc(*, repo: Path, base: str, head: str, api_key: str):
        return {
            "overall_verdict": "PASS",
            "summary_line": "PASS — WOULD AUTO-MERGE (manual merge active); 1/1 verified ($0.0002)",
            "markdown": "## Early Rounds Fact-Check — WOULD AUTO-MERGE\n",
        }

    secret_token = "ghp_super_secret_single_repo_token"
    # 1) First update opens PR #901 for Duke
    res1 = auto_watch.publish_updates(
        repo=work,
        repo_slug="bolewood/quadfile",
        out_dir=out_dir,
        updates={"duke": _sample_update("duke", "Duke", "Duke University", 6000, 840, "https://today.duke.edu/ed-2031")},
        today=dt.date(2026, 12, 15),
        gh_token=secret_token,
        openrouter_key="or-key",
        discord_webhook="https://discord.com/api/webhooks/x",
        github_fn=fake_gh,
        fact_check_fn=fake_fc,
        discord_fn=lambda url, msg: discord_msgs.append(msg),
    )
    assert res1["published"] is True and res1["pr_number"] == 901
    assert any(m == "POST" and p.endswith("/pulls") for m, p, _ in gh_calls)
    assert any(m == "POST" and p.endswith("/issues/901/comments") for m, p, _ in gh_calls)
    assert "WOULD AUTO-MERGE" in discord_msgs[0]
    assert secret_token not in (work / ".git" / "config").read_text(encoding="utf-8")

    # Main still has Duke pending. A later run must compare with the open branch.
    branch = res1["branch"]
    before = auto_watch._git_run(work, ["rev-parse", f"origin/{branch}"])
    repeat = _sample_update("duke", "Duke", "Duke University", 6000, 840, "https://paper.example/report")
    repeat["dec_2026"].update(source_type="Student paper", footnote="840 of 6000 admitted.", last_checked="2026-12-16")
    gh_calls.clear()
    replay = auto_watch.publish_updates(
        repo=work, repo_slug="bolewood/quadfile", out_dir=out_dir, updates={"duke": repeat},
        today=dt.date(2026, 12, 16), gh_token=secret_token, openrouter_key="unused",
        github_fn=fake_gh, fact_check_fn=lambda **kw: pytest.fail("duplicate fact check"),
        discord_fn=lambda *args: pytest.fail("duplicate alert"),
    )
    assert not replay["published"]
    assert [method for method, _, _ in gh_calls] == ["GET"]
    assert auto_watch._git_run(work, ["rev-parse", f"origin/{branch}"]) == before

    # A real new report still appends and gets reviewed, without rewriting Duke.
    res2 = auto_watch.publish_updates(
        repo=work,
        repo_slug="bolewood/quadfile",
        out_dir=out_dir,
        updates={
            "duke": repeat,
            "bowdoin": _sample_update("bowdoin", "Bowdoin", "Bowdoin College", 1200, 260, "https://bowdoin.edu/ed-2031"),
        },
        today=dt.date(2026, 12, 15),
        gh_token=secret_token,
        openrouter_key="or-key",
        discord_webhook="https://discord.com/api/webhooks/x",
        github_fn=fake_gh,
        fact_check_fn=fake_fc,
        discord_fn=lambda url, msg: discord_msgs.append(msg),
    )
    assert res2["published"] is True and res2["branch"] == branch
    patch_calls = [pl for m, p, pl in gh_calls if m == "PATCH" and p.endswith("/pulls/901")]
    assert len(patch_calls) == 1
    assert "Duke University" in patch_calls[0]["body"]
    assert "Bowdoin College" in patch_calls[0]["body"]
    assert "https://today.duke.edu/ed-2031" in patch_calls[0]["body"]
    assert sum(path.endswith("/comments") for _, path, _ in gh_calls) == 1
    assert len(discord_msgs) == 2

    # Local checkout must be left clean on main
    branch_now = subprocess.check_output(["git", "-C", str(work), "rev-parse", "--abbrev-ref", "HEAD"], text=True).strip()
    assert branch_now == "main"


# --- Host wrapper, env security & systemd units ---------------------------


def test_host_wrapper_env_pruning_and_cutoff(tmp_path: Path):
    env_file = tmp_path / "watcher.env"
    env_file.write_text("OPENROUTER_API_KEY=or-123\nGH_TOKEN=pat-456\n", encoding="utf-8")
    os.chmod(env_file, 0o644)
    with pytest.raises(host_wrapper.WrapperError, match="mode 0600"):
        host_wrapper.validate_env_file(env_file, required=("OPENROUTER_API_KEY",))

    os.chmod(env_file, 0o600)
    parsed = host_wrapper.validate_env_file(env_file, required=("OPENROUTER_API_KEY", "GH_TOKEN"))
    assert parsed == {"OPENROUTER_API_KEY": "or-123", "GH_TOKEN": "pat-456"}

    runs_dir = tmp_path / "runs"
    runs_dir.mkdir()
    keep = runs_dir / "20261201T081500Z-schedule"
    drop = runs_dir / "20261001T081500Z-schedule"
    keep.mkdir()
    drop.mkdir()
    now = dt.datetime(2026, 12, 13, 12, 0, tzinfo=dt.timezone.utc)
    assert host_wrapper.old_run_dirs(runs_dir, now) == [drop]

    assert host_wrapper.CUTOFF_DATE == dt.date(2027, 1, 1)


def test_host_systemd_units_and_net_guard_hardening():
    service = (HOST_DIR / "quadfile-early-watcher.service").read_text(encoding="utf-8")
    timer = (HOST_DIR / "quadfile-early-watcher.timer").read_text(encoding="utf-8")
    net_guard_svc = (HOST_DIR / "quadfile-watcher-net-guard.service").read_text(encoding="utf-8")
    net_guard_sh = (HOST_DIR / "quadfile-watcher-net-guard.sh").read_text(encoding="utf-8")

    for required_line in (
        "User=quadfile-watcher",
        "Group=quadfile-watcher",
        "Requires=quadfile-watcher-net-guard.service",
        "ProtectHome=yes",
        "ProtectSystem=strict",
        "ReadWritePaths=/srv/quadfile-early-watcher",
        "NoNewPrivileges=yes",
        "CapabilityBoundingSet=",
        "quadfile_early_watcher.py scheduled",
    ):
        assert required_line in service

    assert "OnCalendar=2026-12-* 08,11,14,17,20,23:15:00" in timer
    assert "Persistent=true" in timer
    assert "ExecStart=/usr/local/sbin/quadfile-watcher-net-guard.sh" in net_guard_svc
    for blocked in ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "::1/128", "fd7a:115c:a1e0::/48"):
        assert blocked in net_guard_sh
    assert "127.0.0.53 -p udp --dport 53 -j RETURN" in net_guard_sh
    assert "127.0.0.53 -p tcp --dport 53 -j RETURN" in net_guard_sh
    assert "-o lo -j RETURN" not in net_guard_sh
