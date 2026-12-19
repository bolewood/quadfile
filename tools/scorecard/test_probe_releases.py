"""Fixture-based tests for College Scorecard upstream release monitoring."""

from __future__ import annotations

import json
import subprocess
import unittest
from datetime import date
from typing import Any

from tools.scorecard import probe_releases as probe

DATA_PAGE_MULTI_RELEASE_HTML = """<!doctype html>
<html>
<body>
  <main>
    <h2>All Data Files</h2>
    <a href="https://ed-public-download.scorecard.network/downloads/College_Scorecard_Raw_Data_11022026.zip">Download (.zip, 536 MB)</a>
    <h2>Most Recent Institution-Level Data</h2>
    <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Institution_11022026.zip">Download (.zip, 24 MB)</a>
    <h2>Most Recent Data by Field of Study</h2>
    <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Field-of-Study_10152026.zip">Download (.zip, 34 MB)</a>
    <nav>
      <a href="/data/data-documentation/">Data Documentation</a>
    </nav>
  </main>
</body>
</html>
"""

DATA_DOCS_HTML = """<!doctype html>
<html>
<body>
  <a href="/files/CollegeScorecardDataDictionary.xlsx">Data Dictionary (.xlsx, 771 KB)</a>
  <a href="/files/InstitutionDataDocumentation.pdf">Institution-Level Data (.pdf, 573 KB)</a>
</body>
</html>
"""

FIELD_OF_STUDY_ONLY_HTML = """<!doctype html>
<html>
<body>
  <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Field-of-Study_12012026.zip">Download (.zip, 34 MB)</a>
</body>
</html>
"""

MALFORMED_INSTITUTION_LINK_HTML = """<!doctype html>
<html>
<body>
  <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Institution_13992026.zip">Download</a>
</body>
</html>
"""

UNRECOGNIZED_INSTITUTION_LINK_HTML = """<!doctype html>
<html>
<body>
  <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Institution_latest.zip">Download</a>
</body>
</html>
"""

AMBIGUOUS_INSTITUTION_LINKS_HTML = """<!doctype html>
<html>
<body>
  <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Institution_06102026.zip">Old</a>
  <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Institution_11022026.zip">New</a>
</body>
</html>
"""

RAW_DATA_DIFFERENT_DATE_HTML = """<!doctype html>
<html>
<body>
  <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Institution_11022026.zip">Institution</a>
  <a href="https://ed-public-download.scorecard.network/downloads/College_Scorecard_Raw_Data_06102026.zip">Old Raw</a>
  <a href="https://ed-public-download.scorecard.network/downloads/Most-Recent-Cohorts-Field-of-Study_12012026.zip">FoS newer than institution</a>
</body>
</html>
"""


class _FakeGh:
    """In-memory GitHub CLI simulator for issue lifecycle & deduplication tests."""

    def __init__(self, issues: list[dict[str, Any]] | None = None) -> None:
        self.issues: list[dict[str, Any]] = list(issues or [])
        self.calls: list[list[str]] = []
        self.comments: list[tuple[int, str]] = []
        self._next_number = 900

    def __call__(self, args: list[str]) -> subprocess.CompletedProcess[str]:
        self.calls.append(args)
        cmd = args[:2]
        if cmd == ["issue", "list"]:
            open_rows = [row for row in self.issues if row.get("state", "open") == "open"]
            return subprocess.CompletedProcess(
                args=["gh", *args],
                returncode=0,
                stdout=json.dumps(open_rows),
                stderr="",
            )
        if cmd == ["issue", "create"]:
            title = args[args.index("--title") + 1]
            body = args[args.index("--body") + 1]
            number = self._next_number
            self._next_number += 1
            url = f"https://github.com/bolewood/quadfile/issues/{number}"
            self.issues.append({"number": number, "title": title, "body": body, "url": url, "state": "open"})
            return subprocess.CompletedProcess(args=["gh", *args], returncode=0, stdout=url + "\n", stderr="")
        if cmd == ["issue", "edit"]:
            number = int(args[2])
            body = args[args.index("--body") + 1]
            for row in self.issues:
                if row["number"] == number:
                    row["body"] = body
            return subprocess.CompletedProcess(args=["gh", *args], returncode=0, stdout="", stderr="")
        if cmd == ["issue", "comment"]:
            number = int(args[2])
            body = args[args.index("--body") + 1]
            self.comments.append((number, body))
            return subprocess.CompletedProcess(args=["gh", *args], returncode=0, stdout="", stderr="")
        if cmd == ["issue", "close"]:
            number = int(args[2])
            body = args[args.index("--comment") + 1]
            self.comments.append((number, body))
            for row in self.issues:
                if row["number"] == number:
                    row["state"] = "closed"
            return subprocess.CompletedProcess(args=["gh", *args], returncode=0, stdout="", stderr="")
        raise AssertionError(f"Unexpected gh command: {args}")


class ScorecardReleaseProbeTests(unittest.TestCase):
    def test_no_new_release(self) -> None:
        remote = probe.parse_data_page(DATA_PAGE_MULTI_RELEASE_HTML, docs_html=DATA_DOCS_HTML)
        loaded = {
            "release_id": "2026-11-02",
            "csv_zip_file": "Most-Recent-Cohorts-Institution_11022026.zip",
            "loaded_at": "2026-11-10T12:00:00+00:00",
        }
        summary = probe.summarize_probe(loaded, remote, as_of=date(2026, 12, 12))
        self.assertEqual(summary["update_status"], "up_to_date")
        self.assertFalse(summary["new_release"])
        self.assertEqual(summary["latest_release_date"], "2026-11-02")
        self.assertEqual(summary["loaded_release_date"], "2026-11-02")
        self.assertEqual(
            summary["data_dictionary_url"],
            "https://collegescorecard.ed.gov/files/CollegeScorecardDataDictionary.xlsx",
        )

    def test_new_release_available_and_overdue_thresholds(self) -> None:
        remote = probe.parse_data_page(DATA_PAGE_MULTI_RELEASE_HTML, docs_html=DATA_DOCS_HTML)
        loaded = {
            "release_id": "2026-06-10",
            "csv_zip_file": "Most-Recent-Cohorts-Institution_06102026.zip",
            "loaded_at": "2026-06-15T12:00:00+00:00",
        }

        within_30d = probe.summarize_probe(loaded, remote, as_of=date(2026, 11, 20))
        self.assertEqual(within_30d["update_status"], "update_available")
        self.assertTrue(within_30d["new_release"])
        self.assertEqual(within_30d["days_since_release"], 18)

        overdue = probe.summarize_probe(loaded, remote, as_of=date(2026, 12, 12))
        self.assertEqual(overdue["update_status"], "update_overdue")
        self.assertTrue(overdue["new_release"])
        self.assertEqual(overdue["days_since_release"], 40)

    def test_multiple_release_types_with_different_dates(self) -> None:
        # Field-of-study is newer (2026-12-01) and raw data is older (2026-06-10);
        # only the institution release (2026-11-02) drives release detection.
        remote = probe.parse_data_page(RAW_DATA_DIFFERENT_DATE_HTML)
        self.assertEqual(remote.release_date, "2026-11-02")
        self.assertEqual(remote.institution_zip_file, "Most-Recent-Cohorts-Institution_11022026.zip")
        self.assertIsNone(remote.raw_data_zip_url)
        self.assertEqual(remote.other_releases["field_of_study"][0]["release_date"], "2026-12-01")
        self.assertEqual(remote.other_releases["raw_data_other_dates"][0]["release_date"], "2026-06-10")

        loaded = {"release_id": "2026-11-02", "csv_zip_file": "Most-Recent-Cohorts-Institution_11022026.zip", "loaded_at": None}
        summary = probe.summarize_probe(loaded, remote, as_of=date(2026, 12, 12))
        self.assertEqual(summary["update_status"], "up_to_date")
        self.assertFalse(summary["new_release"])

    def test_missing_or_malformed_download_links_fail_closed(self) -> None:
        with self.assertRaises(probe.ProbeParseError):
            probe.parse_data_page("")
        with self.assertRaises(probe.ProbeParseError):
            probe.parse_data_page(FIELD_OF_STUDY_ONLY_HTML)
        with self.assertRaises(probe.ProbeParseError):
            probe.parse_data_page(MALFORMED_INSTITUTION_LINK_HTML)
        with self.assertRaises(probe.ProbeParseError):
            probe.parse_data_page(UNRECOGNIZED_INSTITUTION_LINK_HTML)
        with self.assertRaises(probe.ProbeParseError):
            probe.parse_data_page(AMBIGUOUS_INSTITUTION_LINKS_HTML)

    def test_upstream_older_than_loaded_fails_closed(self) -> None:
        remote = probe.parse_data_page(DATA_PAGE_MULTI_RELEASE_HTML)
        loaded = {"release_id": "2026-12-01", "csv_zip_file": "Most-Recent-Cohorts-Institution_12012026.zip", "loaded_at": None}
        with self.assertRaises(probe.ProbeParseError):
            probe.summarize_probe(loaded, remote, as_of=date(2026, 12, 12))

    def test_upstream_request_failure_never_reports_up_to_date(self) -> None:
        def failing_fetcher(_url: str) -> str:
            raise probe.ProbeFetchError("HTTP 503 fetching data page")

        with self.assertRaises(probe.ProbeFetchError):
            probe.fetch_remote_release(fetcher=failing_fetcher)

        failed_hb = probe.heartbeat_summary(None, run_url="https://github.com/bolewood/quadfile/actions/runs/1")
        self.assertEqual(failed_hb["update_status"], "check_failed")
        self.assertFalse(failed_hb["new_release"])

    def test_docs_page_failure_does_not_break_primary_release_detection(self) -> None:
        def partial_fetcher(url: str) -> str:
            if url == probe.SCORECARD_DATA_PAGE:
                return DATA_PAGE_MULTI_RELEASE_HTML
            raise probe.ProbeFetchError("docs page 502")

        remote = probe.fetch_remote_release(fetcher=partial_fetcher)
        self.assertEqual(remote.release_date, "2026-11-02")
        self.assertIsNone(remote.data_dictionary_url)

    def test_missing_production_release_baseline(self) -> None:
        remote = probe.parse_data_page(DATA_PAGE_MULTI_RELEASE_HTML, docs_html=DATA_DOCS_HTML)
        summary = probe.summarize_probe(None, remote, as_of=date(2026, 12, 12))
        self.assertEqual(summary["update_status"], "baseline_unknown")
        self.assertFalse(summary["new_release"])
        self.assertIsNone(summary["loaded_release_date"])
        self.assertEqual(summary["latest_release_date"], "2026-11-02")

        gh = _FakeGh()
        discord_calls: list[dict[str, Any]] = []
        outcome = probe.sync_release_notification(
            summary,
            repo="bolewood/quadfile",
            gh_runner=gh,
            discord_poster=lambda **kw: (discord_calls.append(kw) or True),
        )
        self.assertEqual(outcome["action"], "noop_baseline_unknown")
        self.assertEqual(gh.calls, [])
        self.assertEqual(discord_calls, [])

    def test_duplicate_notification_prevention_and_auto_resolution(self) -> None:
        remote = probe.parse_data_page(DATA_PAGE_MULTI_RELEASE_HTML, docs_html=DATA_DOCS_HTML)
        loaded_june = {
            "release_id": "2026-06-10",
            "csv_zip_file": "Most-Recent-Cohorts-Institution_06102026.zip",
            "loaded_at": "2026-06-15T00:00:00+00:00",
        }
        summary_nov = probe.summarize_probe(loaded_june, remote, as_of=date(2026, 12, 12))

        gh = _FakeGh()
        discord_calls: list[dict[str, Any]] = []

        def fake_discord(**kwargs: Any) -> bool:
            discord_calls.append(kwargs)
            return True

        # 1. First detection opens one issue and sends one Discord notification.
        first = probe.sync_release_notification(
            summary_nov,
            repo="bolewood/quadfile",
            run_url="https://github.com/bolewood/quadfile/actions/runs/101",
            gh_runner=gh,
            discord_poster=fake_discord,
        )
        self.assertEqual(first["action"], "opened_issue")
        self.assertTrue(first["issue_opened"])
        self.assertTrue(first["discord_posted"])
        self.assertEqual(len(gh.issues), 1)
        self.assertEqual(len(discord_calls), 1)
        self.assertIn("2026-06-10", gh.issues[0]["body"])
        self.assertIn("2026-11-02", gh.issues[0]["body"])
        self.assertIn(probe.PRD_050_URL, gh.issues[0]["body"])
        self.assertIn(probe.INGESTION_GUIDE_URL, gh.issues[0]["body"])
        self.assertIn("Most-Recent-Cohorts-Institution_11022026.zip", gh.issues[0]["body"])
        self.assertIn("College_Scorecard_Raw_Data_11022026.zip", gh.issues[0]["body"])
        self.assertIn("CollegeScorecardDataDictionary.xlsx", gh.issues[0]["body"])

        # 2. Second run for the same unchanged release is a complete no-op.
        second = probe.sync_release_notification(
            summary_nov,
            repo="bolewood/quadfile",
            run_url="https://github.com/bolewood/quadfile/actions/runs/102",
            gh_runner=gh,
            discord_poster=fake_discord,
        )
        self.assertEqual(second["action"], "noop_already_notified")
        self.assertFalse(second["issue_opened"])
        self.assertFalse(second["discord_posted"])
        self.assertEqual(len(gh.issues), 1)
        self.assertEqual(len(gh.comments), 0)
        self.assertEqual(len(discord_calls), 1)

        # 3. A newer upstream release updates the single open issue and posts once more.
        newer_html = DATA_PAGE_MULTI_RELEASE_HTML.replace("11022026", "02152027")
        remote_feb = probe.parse_data_page(newer_html, docs_html=DATA_DOCS_HTML)
        summary_feb = probe.summarize_probe(loaded_june, remote_feb, as_of=date(2027, 2, 20))
        third = probe.sync_release_notification(
            summary_feb,
            repo="bolewood/quadfile",
            run_url="https://github.com/bolewood/quadfile/actions/runs/103",
            gh_runner=gh,
            discord_poster=fake_discord,
        )
        self.assertEqual(third["action"], "updated_for_newer_release")
        self.assertEqual(len(gh.issues), 1)
        self.assertEqual(len(gh.comments), 1)
        self.assertEqual(len(discord_calls), 2)
        self.assertIn("2027-02-15", gh.issues[0]["body"])

        # 4. Once loaded and verified, the open issue is closed and a recovery Discord embed posts.
        loaded_feb = {
            "release_id": "2027-02-15",
            "csv_zip_file": "Most-Recent-Cohorts-Institution_02152027.zip",
            "loaded_at": "2027-02-22T00:00:00+00:00",
        }
        summary_resolved = probe.summarize_probe(loaded_feb, remote_feb, as_of=date(2027, 2, 25))
        fourth = probe.sync_release_notification(
            summary_resolved,
            repo="bolewood/quadfile",
            run_url="https://github.com/bolewood/quadfile/actions/runs/104",
            gh_runner=gh,
            discord_poster=fake_discord,
        )
        self.assertEqual(fourth["action"], "resolved_issue")
        self.assertEqual(gh.issues[0]["state"], "closed")
        self.assertEqual(len(discord_calls), 3)
        self.assertTrue(discord_calls[-1]["recovered"])

        # 5. Subsequent up-to-date runs do nothing.
        fifth = probe.sync_release_notification(
            summary_resolved,
            repo="bolewood/quadfile",
            gh_runner=gh,
            discord_poster=fake_discord,
        )
        self.assertEqual(fifth["action"], "noop_up_to_date")
        self.assertEqual(len(discord_calls), 3)

    def test_failed_discord_post_is_retried_once_then_deduped(self) -> None:
        remote = probe.parse_data_page(DATA_PAGE_MULTI_RELEASE_HTML, docs_html=DATA_DOCS_HTML)
        loaded_june = {"release_id": "2026-06-10", "csv_zip_file": "Most-Recent-Cohorts-Institution_06102026.zip", "loaded_at": None}
        summary = probe.summarize_probe(loaded_june, remote, as_of=date(2026, 12, 12))
        gh = _FakeGh()

        first = probe.sync_release_notification(
            summary,
            repo="bolewood/quadfile",
            gh_runner=gh,
            discord_poster=lambda **_kw: False,
        )
        self.assertEqual(first["action"], "opened_issue")
        self.assertFalse(first["discord_posted"])
        self.assertIn("<!-- scorecard-discord-posted: false -->", gh.issues[0]["body"])

        second = probe.sync_release_notification(
            summary,
            repo="bolewood/quadfile",
            gh_runner=gh,
            discord_poster=lambda **_kw: True,
        )
        self.assertEqual(second["action"], "discord_retry_posted")
        self.assertTrue(second["discord_posted"])
        self.assertIn("<!-- scorecard-discord-posted: true -->", gh.issues[0]["body"])

        third = probe.sync_release_notification(
            summary,
            repo="bolewood/quadfile",
            gh_runner=gh,
            discord_poster=lambda **_kw: (_ for _ in ()).throw(AssertionError("should not post again")),
        )
        self.assertEqual(third["action"], "noop_already_notified")

    def test_github_failure_still_posts_discord_then_fails(self) -> None:
        remote = probe.parse_data_page(DATA_PAGE_MULTI_RELEASE_HTML, docs_html=DATA_DOCS_HTML)
        loaded_june = {"release_id": "2026-06-10", "csv_zip_file": "Most-Recent-Cohorts-Institution_06102026.zip", "loaded_at": None}
        summary = probe.summarize_probe(loaded_june, remote, as_of=date(2026, 12, 12))
        self.assertTrue(summary["new_release"])

        def broken_gh(args: list[str]) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(args=["gh", *args], returncode=1, stdout="", stderr="HTTP 401: Bad credentials")

        posts: list[dict[str, Any]] = []
        with self.assertRaises(probe.ProbeError) as ctx:
            probe.sync_release_notification(
                summary,
                repo="bolewood/quadfile",
                gh_runner=broken_gh,
                discord_poster=lambda **kw: posts.append(kw) or True,
            )
        self.assertEqual(len(posts), 1)
        self.assertIn("update available", posts[0]["title"])
        self.assertIn("GitHub issue", dict(posts[0]["fields"]))
        self.assertIn("Discord fallback posted", str(ctx.exception))

        # Up to date: GitHub failure still fails the run, but there is nothing to announce.
        up_to_date = dict(summary, new_release=False, update_status="up_to_date")
        posts.clear()
        with self.assertRaises(probe.ProbeError):
            probe.sync_release_notification(
                up_to_date,
                repo="bolewood/quadfile",
                gh_runner=broken_gh,
                discord_poster=lambda **kw: posts.append(kw) or True,
            )
        self.assertEqual(posts, [])

        # Dry runs never post.
        with self.assertRaises(probe.ProbeError):
            probe.sync_release_notification(
                summary,
                repo="bolewood/quadfile",
                dry_run=True,
                gh_runner=broken_gh,
                discord_poster=lambda **kw: posts.append(kw) or True,
            )
        self.assertEqual(posts, [])

    def test_scorecard_load_heartbeat_helper(self) -> None:
        from pathlib import Path
        from unittest.mock import patch
        from tools.scorecard import refresh_summary

        calls: list[dict[str, Any]] = []
        with patch.dict(
            "os.environ",
            {"SUPABASE_URL": "https://example.supabase.co", "SUPABASE_SERVICE_ROLE_KEY": "svc-key"},
            clear=False,
        ), patch("tools.ops.record_heartbeat.post_heartbeat", side_effect=lambda **kw: calls.append(kw)):
            refresh_summary._record_load_heartbeat("2026-11-02", "2024-25", 6273, Path("/nonexistent/.env"))

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["station_id"], "scorecard_load")
        self.assertEqual(calls[0]["status"], "ok")
        self.assertEqual(calls[0]["trigger"], "operator")
        self.assertEqual(
            calls[0]["summary"],
            {"vintage": "2024-25", "release_id": "2026-11-02", "rows": 6273},
        )

    def test_build_html_fetcher_uses_polite_fetcher(self) -> None:
        from unittest.mock import patch
        from tools.common.polite_fetch import OK, FetchResult

        with patch(
            "tools.common.polite_fetch.PoliteFetcher.fetch",
            return_value=FetchResult(status=OK, url=probe.SCORECARD_DATA_PAGE, http_status=200, body=b"<html>ok</html>"),
        ):
            fetcher, close = probe.build_html_fetcher(browser_fallback=False, timeout=5)
            try:
                self.assertEqual(fetcher(probe.SCORECARD_DATA_PAGE), "<html>ok</html>")
            finally:
                close()

        with patch(
            "tools.common.polite_fetch.PoliteFetcher.fetch",
            return_value=FetchResult(
                status="http_error",
                url=probe.SCORECARD_DATA_PAGE,
                http_status=403,
                reason="Forbidden",
                transport="browser",
            ),
        ):
            fetcher, close = probe.build_html_fetcher(browser_fallback=False, timeout=5)
            try:
                with self.assertRaisesRegex(probe.ProbeFetchError, "HTTP 403 via browser"):
                    fetcher(probe.SCORECARD_DATA_PAGE)
            finally:
                close()


if __name__ == "__main__":
    unittest.main()
