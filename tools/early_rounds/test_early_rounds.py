"""Tests for the PRD 042 early-round store: validator and watcher. No network."""
from __future__ import annotations

import copy
import datetime as dt
import json
from pathlib import Path

import pytest

from tools.early_rounds import validate, watch

REPO = Path(__file__).resolve().parents[2]
STORE = json.loads((REPO / "data" / "early-rounds" / "schools.json").read_text(encoding="utf-8"))
EA_ONLY = {
    "harvard", "yale", "princeton", "stanford", "mit", "georgetown", "university-of-notre-dame",
    "caltech", "unc", "georgia-tech", "uga",
}


def school(data: dict, school_id: str) -> dict:
    return next(s for s in data["schools"] if s["school_id"] == school_id)


# --- the checked-in store -------------------------------------------------

def test_store_is_valid():
    assert validate.validate(STORE) == []


def test_store_covers_the_tracker_and_index_schools():
    ids = [s["school_id"] for s in STORE["schools"]]
    assert len(ids) == 66 == len(set(ids))
    assert sum(s["in_december_tracker"] for s in STORE["schools"]) == 63
    ea = {s["school_id"] for s in STORE["schools"] if s["route_kind"] == "early-action"}
    assert ea == EA_ONLY


def test_web_copy_matches_store():
    assert validate.WEB_COPY.read_text(encoding="utf-8") == validate.DATA.read_text(encoding="utf-8")


def test_known_december_2026_facts():
    gt = school(STORE, "georgia-tech")["dec_2026"]
    assert (gt["status"], gt["applications"], gt["admitted"], gt["released_date"]) == (
        "Released", 9810, 2900, "2026-12-04"
    )
    assert abs(gt["calculated_rate"] - 2900 / 9810) < 1e-6
    assert school(STORE, "uga")["dec_2026"]["status"] in ("Partial", "Released")
    for sid in ("johns-hopkins", "uchicago", "washington-university-in-st-louis", "uf",
                "florida-state-university"):
        assert school(STORE, sid)["dec_2026"]["scheduled_or_released"], sid
    for sid in ("uf", "florida-state-university", "usc", "washington-university-in-st-louis"):
        assert school(STORE, sid)["plan_change_2026_27"], sid


def test_every_tracker_school_has_a_watcher_url():
    for s in STORE["schools"]:
        if s["in_december_tracker"]:
            assert s["watcher"]["newsroom_url"] or s["watcher"]["student_paper_url"], s["school_id"]


def test_public_footnotes_have_no_internal_asides():
    for path, value in validate.walk_strings(STORE):
        lowered = value.lower()
        assert "college transitions" not in lowered, path
        assert "quadfile:" not in lowered, path


# --- validator failure modes ---------------------------------------------

@pytest.fixture
def data():
    return copy.deepcopy(STORE)


def errors_for(data):
    return validate.validate(data, aliases={"amherst-college", "tulane"})


def test_rejects_alias_slug(data):
    school(data, "amherst")["school_id"] = "amherst-college"
    assert any("alias slug" in e for e in errors_for(data))


def test_rejects_duplicate_ids(data):
    school(data, "bates")["school_id"] = "bowdoin"
    assert any("duplicate" in e for e in errors_for(data))


def test_rejects_ea_only_school_on_early_decision_route(data):
    school(data, "harvard")["route_kind"] = "early-decision"
    assert any("early-action" in e for e in errors_for(data))


def test_rejects_consultant_source(data):
    school(data, "duke")["dec_2025"]["source_url"] = "https://www.collegetransitions.com/blog/x/"
    assert any("collegetransitions.com" in e for e in errors_for(data))


def test_rejects_subdomain_of_aggregator(data):
    school(data, "duke")["watcher"]["newsroom_url"] = "https://blog.collegevine.com/x"
    assert any("collegevine.com" in e for e in errors_for(data))


def test_rejects_admitted_over_applications(data):
    block = school(data, "duke")["dec_2025"]
    block["admitted"], block["applications"] = 7000, 6159
    block["calculated_rate"] = None
    assert any("exceeds applications" in e for e in errors_for(data))


def test_rejects_wrong_calculated_rate(data):
    school(data, "duke")["dec_2025"]["calculated_rate"] = 0.138  # 847/6159 with QuestBridge
    assert any("calculated_rate" in e for e in errors_for(data))


def test_rejects_released_without_source(data):
    school(data, "georgia-tech")["dec_2026"]["source_url"] = None
    assert any("georgia-tech.dec_2026" in e and "primary https source" in e for e in errors_for(data))


def test_rejects_partial_without_source(data):
    block = school(data, "uga")["dec_2026"]
    block["status"] = "Partial"
    block["source_url"] = None
    assert any("uga.dec_2026" in e and "primary https source" in e for e in errors_for(data))


@pytest.mark.parametrize("status", ["Full figures", "Partial figures", "Rate only"])
def test_rejects_published_dec_2025_without_source(data, status):
    block = school(data, "duke")["dec_2025"]
    block["status"] = status
    block["source_url"] = None
    block["source_type"] = None
    assert any("duke.dec_2025" in e and "primary https source" in e for e in errors_for(data))


@pytest.mark.parametrize("path", [
    ("dec_2026", "last_checked"), ("dec_2026", "released_date"), ("index_audit", "verified_date"),
])
def test_rejects_impossible_dates(data, path):
    block, key = path
    school(data, "dartmouth")[block][key] = "2026-02-30"
    assert any(f"dartmouth.{block}.{key}" in e and "not a real date" in e for e in errors_for(data))


def test_rejects_impossible_last_verified(data):
    data["last_verified"] = "2026-02-30"
    assert any(e.startswith("last_verified") for e in errors_for(data))


@pytest.mark.parametrize("field", ["verified_date", "verified_cds_year"])
def test_audit_date_and_year_go_together(data, field):
    school(data, "dartmouth")["index_audit"][field] = None
    assert any("dartmouth.index_audit" in e and "both" in e for e in errors_for(data))


def test_uga_in_state_figures_cite_the_admissions_blog():
    uga = school(STORE, "uga")["dec_2026"]
    assert uga["source_url"].startswith("https://admissions.uga.edu/")
    assert uga["applications"] >= 14600 and uga["admitted"] >= 6600
    if uga["status"] == "Partial":
        assert "in-state" in uga["plan_round"]


def test_rejects_schema_violation(data):
    school(data, "duke")["dec_2025"]["status"] = "Rumored"
    assert any(e.startswith("schema:") for e in errors_for(data))


def test_main_exits_nonzero_on_error(tmp_path, monkeypatch):
    broken = copy.deepcopy(STORE)
    school(broken, "harvard")["route_kind"] = "early-decision"
    path = tmp_path / "schools.json"
    path.write_text(json.dumps(broken), encoding="utf-8")
    monkeypatch.setattr(validate, "DATA", path)
    monkeypatch.setattr(validate, "WEB_COPY", path)
    assert validate.main([]) == 1


def test_main_fails_when_web_copy_drifts(tmp_path, monkeypatch, capsys):
    store = tmp_path / "schools.json"
    store.write_text(validate.DATA.read_text(encoding="utf-8"), encoding="utf-8")
    drifted = copy.deepcopy(STORE)
    school(drifted, "dartmouth")["index_audit"]["verified_date"] = None
    web_copy = tmp_path / "early-rounds.json"
    web_copy.write_text(json.dumps(drifted, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    monkeypatch.setattr(validate, "DATA", store)
    monkeypatch.setattr(validate, "WEB_COPY", web_copy)
    assert validate.main([]) == 1
    assert "differs from" in capsys.readouterr().err
    assert validate.main(["--sync"]) == 0
    assert web_copy.read_text(encoding="utf-8") == store.read_text(encoding="utf-8")


def test_main_fails_when_web_copy_is_missing(tmp_path, monkeypatch):
    store = tmp_path / "schools.json"
    store.write_text(validate.DATA.read_text(encoding="utf-8"), encoding="utf-8")
    monkeypatch.setattr(validate, "DATA", store)
    monkeypatch.setattr(validate, "WEB_COPY", tmp_path / "missing.json")
    assert validate.main([]) == 1


def test_pdf_audit_verdicts_2026_12_08():
    audited_dec8 = {
        "northeastern", "dartmouth", "barnard", "tulane-university", "tufts", "davidson-college",
        "carnegie-mellon", "lafayette-college", "harvey-mudd", "middlebury-college",
        "upenn", "smith-college", "cornell", "uva",
        "pomona-college", "university-of-richmond", "wesleyan-university",
    }
    audited_dec9 = {"amherst": "2025-26"}
    for sid in audited_dec8:
        assert school(STORE, sid)["index_audit"]["verified_date"] == "2026-12-08", sid
    for sid, year in audited_dec9.items():
        assert school(STORE, sid)["index_audit"]["verified_date"] == "2026-12-09", sid
        assert school(STORE, sid)["index_audit"]["verified_cds_year"] == year, sid
    years = {sid: school(STORE, sid)["index_audit"]["verified_cds_year"] for sid in audited_dec8}
    assert years == {
        "northeastern": "2025-26", "uva": "2024-25",
        "smith-college": "2025-26", "pomona-college": "2025-26",
        "university-of-richmond": "2025-26", "wesleyan-university": "2025-26",
        "upenn": "2025-26", "cornell": "2025-26",
        "dartmouth": "2025-26", "barnard": "2025-26", "tulane-university": "2025-26", "tufts": "2025-26",
        "davidson-college": "2025-26", "middlebury-college": "2025-26",
        "carnegie-mellon": "2026-27", "lafayette-college": "2026-27", "harvey-mudd": "2026-27",
    }
    all_audited = audited_dec8 | set(audited_dec9)
    for s in STORE["schools"]:
        if s["school_id"] not in all_audited:
            assert s["index_audit"]["verified_cds_year"] is None, s["school_id"]
    for sid in all_audited:
        assert school(STORE, sid)["index_audit"]["holdout_reason"] is None, sid
    # Middlebury ranks: C1 and C21 admits are both September-only, so the ratio is like-for-like.
    assert school(STORE, "middlebury-college")["index_audit"]["audit_note"].startswith("September admits only:")
    for sid in ("northeastern", "tulane-university"):
        assert school(STORE, sid)["index_audit"]["ea_in_non_ed_pool"] is True, sid


# --- watcher ---------------------------------------------------------------

RSS = """<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>
<item><title>Georgia Tech Releases Early Action 1 Decisions for Record 9,810 Applicants</title>
<link>https://news.example.edu/2026/12/04/early/</link><pubDate>Fri, 04 Dec 2026 15:00:00 -0500</pubDate>
<description>&lt;p&gt;2,900 admitted on Dec. 4, 2026, about 29.6%.&lt;/p&gt;</description></item>
<item><title>Football wins again</title><link>https://news.example.edu/football/</link>
<pubDate>Fri, 04 Dec 2026 15:00:00 -0500</pubDate></item>
<item><title>Early decision results for the Class of 2027</title><link>https://news.example.edu/old/</link>
<pubDate>Fri, 16 Dec 2022 15:00:00 -0500</pubDate></item>
</channel></rss>"""

ATOM = """<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom">
<title>Paper</title><entry><title>College admits 25.2 percent of early decision applicants to Class of 2031</title>
<link href="https://paper.example.com/ed-2031/"/><published>2026-12-15T10:00:00Z</published>
<summary>258 admitted of 1,023 applicants.</summary></entry></feed>"""

HTML_WITH_FEED = """<html><head><link rel="alternate" type="application/rss+xml" href="/feed/"></head>
<body><a href="/2026/12/restrictive-early-action-class-of-2031">Restrictive early action results</a>
<a href="/about">About us</a></body></html>"""

HTML_NO_FEED = """<html><body><a href="https://news.example.edu/ed">Single-choice early action decisions released</a>
<a href="/sports">Sports</a></body></html>"""


class FakeWeb:
    def __init__(self, pages: dict):
        self.pages = pages
        self.calls: list[str] = []

    def __call__(self, url: str) -> watch.FetchResult:
        self.calls.append(url)
        if url not in self.pages:
            return watch.FetchResult(url=url, status=404, body="", error="HTTP 404")
        status, body = self.pages[url]
        return watch.FetchResult(url=url, status=status, body=body)


RUN_DATE = dt.date(2026, 12, 16)


def test_parse_rss_and_atom():
    rss = watch.parse_feed(RSS, "https://news.example.edu/feed/")
    assert [i.title for i in rss][:2] == [
        "Georgia Tech Releases Early Action 1 Decisions for Record 9,810 Applicants",
        "Football wins again",
    ]
    assert "2,900 admitted" in rss[0].summary
    atom = watch.parse_feed(ATOM, "https://paper.example.com/feed")
    assert atom[0].link == "https://paper.example.com/ed-2031/"
    assert watch.parse_feed(HTML_NO_FEED, "https://x") is None


def test_keyword_filter_drops_unrelated_and_stale_items():
    items = watch.parse_feed(RSS, "https://news.example.edu/feed/")
    kept = watch.matching_items(items, RUN_DATE, max_age_days=45)
    assert [i.link for i in kept] == ["https://news.example.edu/2026/12/04/early/"]


def test_extract_figures_skips_years():
    figures = watch.extract_figures("Class of 2031: 2,900 admitted of 9,810 (29.6%) on Dec. 4, 2026.")
    assert figures["counts"] == [2900, 9810]
    assert figures["percents"] == [29.6]
    assert "Dec. 4, 2026" in figures["dates"]


def test_check_source_reads_feed_and_article():
    web = FakeWeb({
        "https://news.example.edu/feed/": (200, RSS),
        "https://news.example.edu/2026/12/04/early/": (200, "<p>The 2,900 admitted students</p>"),
    })
    report = watch.check_source("newsroom", "https://news.example.edu/feed/", web, RUN_DATE)
    assert report.error is None and report.feed_url == "https://news.example.edu/feed/"
    assert len(report.candidates) == 1
    candidate = report.candidates[0]
    assert candidate["article_checked"] is True
    assert {9810, 2900} <= set(candidate["figures"]["counts"])
    assert "early action" in candidate["matched_terms"]


def test_check_source_discovers_feed_from_html():
    web = FakeWeb({
        "https://paper.example.com/": (200, HTML_WITH_FEED),
        "https://paper.example.com/feed/": (200, ATOM),
    })
    report = watch.check_source("student_paper", "https://paper.example.com/", web, RUN_DATE, fetch_articles=0)
    assert report.feed_url == "https://paper.example.com/feed/"
    titles = [c["title"] for c in report.candidates]
    assert "College admits 25.2 percent of early decision applicants to Class of 2031" in titles
    assert "Restrictive early action results" in titles


def test_parse_html_ignores_non_web_feed_links():
    page = """<html><head>
    <link rel="alternate" type="application/rss+xml" href="file:///etc/passwd">
    <link rel="alternate" type="application/rss+xml" href="javascript:alert(1)">
    <link rel="alternate" type="application/rss+xml" href="data:text/xml,<rss/>">
    </head><body></body></html>"""
    feeds, _ = watch.parse_html(page, "https://paper.example.com/")
    assert feeds == []


def test_check_source_never_fetches_a_file_feed():
    page = """<html><head><link rel="alternate" type="application/rss+xml" href="file:///etc/passwd"></head>
    <body><a href="https://paper.example.com/ed">Early decision results</a></body></html>"""
    web = FakeWeb({"https://paper.example.com/": (200, page)})
    report = watch.check_source("student_paper", "https://paper.example.com/", web, RUN_DATE, fetch_articles=0)
    assert web.calls == ["https://paper.example.com/"]
    assert report.feed_url is None


def test_http_fetch_refuses_non_web_schemes():
    for url in ("file:///etc/passwd", "data:text/plain,hi", "ftp://example.com/x"):
        result = watch.http_fetch(url)
        assert result.error and "refused" in result.error, url


def test_check_source_falls_back_to_html_links():
    web = FakeWeb({"https://news.example.edu/": (200, HTML_NO_FEED)})
    report = watch.check_source("newsroom", "https://news.example.edu/", web, RUN_DATE, fetch_articles=0)
    assert [c["url"] for c in report.candidates] == ["https://news.example.edu/ed"]


def test_check_source_records_fetch_errors():
    web = FakeWeb({"https://blocked.example.edu/": (403, "")})
    report = watch.check_source("newsroom", "https://blocked.example.edu/", web, RUN_DATE)
    assert report.status == 403 and report.error and report.candidates == []


def _tiny_store(tmp_path: Path) -> Path:
    data = copy.deepcopy(STORE)
    gt = school(data, "georgia-tech")
    gt["watcher"] = {"newsroom_url": "https://news.example.edu/feed/", "student_paper_url": "https://blocked.example.edu/"}
    data["schools"] = [gt, school(data, "villanova-university")]
    path = tmp_path / "schools.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def test_main_writes_candidates_and_never_touches_the_store(tmp_path):
    store = _tiny_store(tmp_path)
    before = store.read_text(encoding="utf-8")
    web = FakeWeb({
        "https://news.example.edu/feed/": (200, RSS),
        "https://news.example.edu/2026/12/04/early/": (200, "<p>2,900</p>"),
    })
    out_dir = tmp_path / "out"
    code = watch.main(
        ["--date", "2026-12-16", "--output-dir", str(out_dir), "--delay", "0", "--data", str(store)],
        fetch=web,
    )
    assert code == 0
    report = json.loads((out_dir / "candidates-2026-12-16.json").read_text(encoding="utf-8"))
    # Villanova is not in the December tracker, so only Georgia Tech is checked.
    assert [r["school_id"] for r in report["results"]] == ["georgia-tech"]
    assert report["schools_with_candidates"] == 1
    assert report["fetch_errors"][0]["url"] == "https://blocked.example.edu/"
    assert store.read_text(encoding="utf-8") == before


def test_dry_run_fetches_and_writes_nothing(tmp_path, capsys):
    store = _tiny_store(tmp_path)
    web = FakeWeb({})
    out_dir = tmp_path / "out"
    code = watch.main(["--dry-run", "--output-dir", str(out_dir), "--data", str(store)], fetch=web)
    assert code == 0 and web.calls == [] and not out_dir.exists()
    assert "https://news.example.edu/feed/" in capsys.readouterr().out


def test_school_filter_and_unknown_school():
    picked = watch.select_schools(STORE, ["duke", "harvard"])
    assert [s["school_id"] for s in picked] == ["duke", "harvard"]
    with pytest.raises(SystemExit):
        watch.select_schools(STORE, ["duke-university"])


def test_refuses_to_write_into_the_store():
    with pytest.raises(SystemExit):
        watch.safe_output_dir(REPO / "data" / "early-rounds")
    with pytest.raises(SystemExit):
        watch.safe_output_dir(REPO / "data" / "early-rounds" / "tmp")


def test_c21_cohort_signal_extraction_and_classification():
    from tools.early_rounds.check_c21_cohort import classify_c21_cohort, extract_c21_signals

    # Rice 2025-26: reports C21 ED enrolled count (629).
    rice_text = (
        "C21   Early Decision\n"
        "For the Fall 2025 entering class:\n"
        "Number of early decision applications received by your institution   5,748\n"
        "Number of applicants admitted under early decision plan   647\n"
        "Number of early decision applicants enrolled   629\n"
        "C22   Early action\n"
    )
    assert extract_c21_signals(rice_text) == (2025, 629, None)
    assert classify_c21_cohort("2025-26", 2025, (5748, 647), (3087, 519)) == ("confirmed", False)

    # Barnard / Richmond 2025-26: template typo prints Fall 2024, counts differ from 2024-25.
    assert classify_c21_cohort("2025-26", 2024, (1437, 476), (1694, 434)) == ("label_typo_verified", False)

    # Tufts 2025-26: truncated "For the Fall 202 entering class:" and blank 2024-25 C21 -> unverified.
    tufts_text = (
        "C21. Early decision:\n"
        "For   the   Fall   202   entering   class:\n"
        "Number of early decision applications received by your institution: 3344\n"
        "Number of applicants admitted under early decision plan: 1071\n"
        "C22. Early action\n"
    )
    printed_yr, ed_enr, _ = extract_c21_signals(tufts_text)
    assert (printed_yr, ed_enr) == (-1, None)
    assert classify_c21_cohort("2025-26", printed_yr, (3344, 1071), (None, None)) == ("unverified", False)
    assert classify_c21_cohort("2025-26", 2024, (1000, 300), (1000, 300)) == ("unverified", True)


def test_combined_rounds_only_requires_primary_source(data):
    school(data, "bowdoin")["dec_2025"]["source_url"] = None
    assert any("Combined rounds only" in e for e in errors_for(data))
    school(data, "harvard")["plan_type"] = "ED I only"
    assert any("plan_type null" in e for e in errors_for(data))


def test_baseline_2019_20_rejects_counts_that_do_not_fit() -> None:
    from tools.early_rounds import validate as v

    schools = json.loads(v.DATA.read_text(encoding="utf-8"))
    good = {
        "school_id": "rice", "status": "reported", "status_note": None, "document_id": "d",
        "source_url": "https://example.edu/cds.pdf",
        "archive_url": v.ARCHIVE_PREFIX + "s/2019-20/x.pdf",
        "plan_type": "ED I only", "plan_evidence": "x",
        "c1": {"applied": 27087, "admitted": 2361, "enrolled": 964, "page": 6},
        "c21": {"ed_applicants": 2628, "ed_admitted": 408, "page": 12},
    }
    assert v.validate_baseline({"schools": [good]}, schools) == []
    bad_c21 = {**good, "c21": {"ed_applicants": 300, "ed_admitted": 2500, "page": 12}}
    assert v.validate_baseline({"schools": [bad_c21]}, schools)
    bad_plan = {**good, "plan_type": "EA only"}
    assert v.validate_baseline({"schools": [bad_plan]}, schools)
    not_ed = {**good, "school_id": "harvard"}
    assert v.validate_baseline({"schools": [not_ed]}, schools)
    # A download link can expire; the archived copy is what a reader can open.
    no_archive = {**good, "archive_url": "https://drive.usercontent.google.com/download?id=x"}
    assert v.validate_baseline({"schools": [no_archive]}, schools)
    # The committed file itself validates.
    assert v.validate_baseline(json.loads(v.BASELINE.read_text(encoding="utf-8")), schools) == []


def test_rejects_em_dash_in_dec_2026(data):
    school(data, "duke")["dec_2026"]["footnote"] = "Expected soon — date not set."
    assert any("duke.dec_2026.footnote" in e and "em dash" in e for e in errors_for(data))


def test_rejects_early_decision_mention_in_ea_only_dec_2026(data):
    school(data, "harvard")["dec_2026"]["footnote"] = "Unlike early decision peers, results are nonbinding."
    assert any("harvard.dec_2026.footnote" in e and "early-action-only" in e for e in errors_for(data))


def test_rejects_unsupported_dec_2026_schedule_format(data):
    school(data, "duke")["dec_2026"].update({
        "status": "Pending",
        "scheduled_or_released": "Next Friday evening (scheduled)",
        "released_date": None,
        "applications": None,
        "admitted": None,
        "calculated_rate": None,
        "published_rate": None,
        "source_name": None,
        "source_type": None,
        "source_url": None,
    })
    assert any("duke.dec_2026.scheduled_or_released" in e and "supported schedule format" in e for e in errors_for(data))
