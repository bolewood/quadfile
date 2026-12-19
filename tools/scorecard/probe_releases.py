#!/usr/bin/env python3
"""Monitor official College Scorecard institution-level upstream releases.

Read-only check against the Department of Education's College Scorecard data
page compared against Quadfile's authoritative ``public.scorecard_releases``
table (PRD 050). Never downloads full datasets and never infers the loaded
release from git history.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import textwrap
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.ops import notify_discord  # noqa: E402

SCORECARD_DATA_PAGE = "https://collegescorecard.ed.gov/data/"
SCORECARD_DOCS_PAGE = "https://collegescorecard.ed.gov/data/data-documentation/"
PRD_050_URL = "https://github.com/bolewood/quadfile/blob/main/docs/prd/050-scorecard-field-provenance.md"
INGESTION_GUIDE_URL = "https://github.com/bolewood/quadfile/blob/main/tools/scorecard/README.md#release-validation"

OVERDUE_AFTER_DAYS = 30
STALE_AFTER_DAYS = 10

ISSUE_TITLE = "College Scorecard update available"
ISSUE_LABELS = ("pipeline-alert", "component:scorecard")
ISSUE_MARKER = "<!-- scorecard-release-monitor -->"
NOTIFIED_RELEASE_RE = re.compile(r"<!-- scorecard-notified-release: ([0-9]{4}-[0-9]{2}-[0-9]{2}) -->")
DISCORD_POSTED_RE = re.compile(r"<!-- scorecard-discord-posted: (true|false) -->")

INSTITUTION_ZIP_RE = re.compile(
    r"^Most-Recent-Cohorts-Institution_(\d{2})(\d{2})(\d{4})\.zip$",
    re.IGNORECASE,
)
RAW_DATA_ZIP_RE = re.compile(
    r"^College_Scorecard_Raw_Data_(\d{2})(\d{2})(\d{4})\.zip$",
    re.IGNORECASE,
)
FIELD_OF_STUDY_ZIP_RE = re.compile(
    r"^Most-Recent-Cohorts-Field-of-Study_(\d{2})(\d{2})(\d{4})\.zip$",
    re.IGNORECASE,
)
DATA_DICTIONARY_XLSX_RE = re.compile(
    r"^CollegeScorecardDataDictionary.*\.xlsx$",
    re.IGNORECASE,
)

USER_AGENT = "quadfile-pipeline/scorecard-release-probe"


class ProbeError(RuntimeError):
    """Base error for upstream release probe failures."""


class ProbeFetchError(ProbeError):
    """Upstream page or database could not be fetched."""


class ProbeParseError(ProbeError):
    """Official download page was missing, malformed, or ambiguous."""


@dataclass(frozen=True)
class DatedArchiveLink:
    release_date: str  # YYYY-MM-DD
    filename: str
    url: str


@dataclass(frozen=True)
class RemoteRelease:
    release_date: str  # YYYY-MM-DD
    institution_zip_file: str
    institution_zip_url: str
    raw_data_zip_file: str | None
    raw_data_zip_url: str | None
    data_dictionary_url: str | None
    source_page_url: str
    documentation_page_url: str | None
    other_releases: dict[str, list[dict[str, str]]]


class _AnchorCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.links: list[tuple[str, str]] = []
        self._href: str | None = None
        self._chunks: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "a":
            return
        for key, value in attrs:
            if key.lower() == "href" and value:
                self._href = value.strip()
                self._chunks = []
                break

    def handle_data(self, data: str) -> None:
        if self._href is not None:
            self._chunks.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "a" and self._href is not None:
            text = re.sub(r"\s+", " ", "".join(self._chunks)).strip()
            self.links.append((self._href, text))
            self._href = None
            self._chunks = []


def _parse_mmddyyyy(month: str, day: str, year: str, filename: str) -> str:
    try:
        parsed = date(int(year), int(month), int(day))
    except ValueError as exc:
        raise ProbeParseError(f"invalid calendar date in Scorecard filename: {filename}") from exc
    if parsed.year < 2015 or parsed.year > 2100:
        raise ProbeParseError(f"out-of-range release year in Scorecard filename: {filename}")
    return parsed.isoformat()


def _extract_links(html: str, page_url: str) -> list[tuple[str, str, str]]:
    parser = _AnchorCollector()
    parser.feed(html)
    parser.close()
    out: list[tuple[str, str, str]] = []
    for raw_href, text in parser.links:
        if raw_href.startswith(("#", "mailto:", "javascript:")):
            continue
        resolved = urllib.parse.urljoin(page_url, raw_href)
        parsed = urllib.parse.urlparse(resolved)
        if parsed.scheme not in {"http", "https"}:
            continue
        basename = Path(urllib.parse.unquote(parsed.path)).name
        out.append((resolved, basename, text))
    return out


def parse_documentation_page(html: str, page_url: str = SCORECARD_DOCS_PAGE) -> str | None:
    """Return the official CollegeScorecardDataDictionary .xlsx URL when present."""
    candidates: list[str] = []
    for url, basename, _text in _extract_links(html, page_url):
        if DATA_DICTIONARY_XLSX_RE.match(basename):
            if url not in candidates:
                candidates.append(url)
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        # Prefer the canonical un-suffixed filename if multiple appear.
        exact = [u for u in candidates if Path(urllib.parse.urlparse(u).path).name.lower() == "collegescorecarddatadictionary.xlsx"]
        if len(exact) == 1:
            return exact[0]
        return candidates[0]
    return None


def parse_data_page(
    html: str,
    *,
    page_url: str = SCORECARD_DATA_PAGE,
    docs_html: str | None = None,
    docs_page_url: str = SCORECARD_DOCS_PAGE,
) -> RemoteRelease:
    """Parse the official College Scorecard /data/ HTML.

    Raises ProbeParseError if the institution release link is absent, malformed,
    unrecognized, or ambiguous across multiple dates/URLs.
    """
    if not html or not html.strip():
        raise ProbeParseError("empty HTML returned from College Scorecard data page")

    links = _extract_links(html, page_url)
    institution_links: dict[tuple[str, str], DatedArchiveLink] = {}
    raw_links: dict[tuple[str, str], DatedArchiveLink] = {}
    fos_links: dict[tuple[str, str], DatedArchiveLink] = {}
    dictionary_urls: list[str] = []
    documentation_page_url: str | None = None

    for url, basename, text in links:
        lower_base = basename.lower()
        lower_url = url.lower()

        if "most-recent-cohorts-institution" in lower_base or "most-recent-cohorts-institution" in lower_url:
            match = INSTITUTION_ZIP_RE.match(basename)
            if not match:
                raise ProbeParseError(
                    f"unrecognized institution release download link: {url}"
                )
            rel_date = _parse_mmddyyyy(match.group(1), match.group(2), match.group(3), basename)
            institution_links[(rel_date, url)] = DatedArchiveLink(rel_date, basename, url)
            continue

        fos_match = FIELD_OF_STUDY_ZIP_RE.match(basename)
        if fos_match:
            rel_date = _parse_mmddyyyy(fos_match.group(1), fos_match.group(2), fos_match.group(3), basename)
            fos_links[(rel_date, url)] = DatedArchiveLink(rel_date, basename, url)
            continue

        raw_match = RAW_DATA_ZIP_RE.match(basename)
        if raw_match:
            rel_date = _parse_mmddyyyy(raw_match.group(1), raw_match.group(2), raw_match.group(3), basename)
            raw_links[(rel_date, url)] = DatedArchiveLink(rel_date, basename, url)
            continue

        if DATA_DICTIONARY_XLSX_RE.match(basename):
            if url not in dictionary_urls:
                dictionary_urls.append(url)
            continue

        parsed = urllib.parse.urlparse(url)
        if (
            parsed.netloc.lower() == "collegescorecard.ed.gov"
            and parsed.path.rstrip("/") == "/data/data-documentation"
            and documentation_page_url is None
        ) or ("data documentation" in text.lower() and documentation_page_url is None):
            documentation_page_url = url

    if not institution_links:
        raise ProbeParseError(
            "no Most-Recent-Cohorts-Institution_MMDDYYYY.zip link found on College Scorecard data page"
        )

    distinct_dates = sorted({item.release_date for item in institution_links.values()})
    if len(distinct_dates) > 1:
        raise ProbeParseError(
            f"ambiguous institution releases on College Scorecard data page: {', '.join(distinct_dates)}"
        )

    if len(institution_links) > 1:
        urls = sorted(item.url for item in institution_links.values())
        raise ProbeParseError(
            f"ambiguous institution release URLs for {distinct_dates[0]}: {', '.join(urls)}"
        )

    institution = next(iter(institution_links.values()))

    matching_raw = [item for item in raw_links.values() if item.release_date == institution.release_date]
    if len(matching_raw) > 1:
        urls = sorted(item.url for item in matching_raw)
        raise ProbeParseError(
            f"ambiguous raw data archive URLs for {institution.release_date}: {', '.join(urls)}"
        )
    raw_match_item = matching_raw[0] if matching_raw else None

    data_dictionary_url: str | None = dictionary_urls[0] if dictionary_urls else None
    if data_dictionary_url is None and docs_html:
        data_dictionary_url = parse_documentation_page(
            docs_html,
            page_url=documentation_page_url or docs_page_url,
        )

    other_releases: dict[str, list[dict[str, str]]] = {
        "field_of_study": [
            {"release_date": item.release_date, "filename": item.filename, "url": item.url}
            for item in sorted(fos_links.values(), key=lambda x: (x.release_date, x.url))
        ],
        "raw_data_other_dates": [
            {"release_date": item.release_date, "filename": item.filename, "url": item.url}
            for item in sorted(raw_links.values(), key=lambda x: (x.release_date, x.url))
            if item.release_date != institution.release_date
        ],
    }

    return RemoteRelease(
        release_date=institution.release_date,
        institution_zip_file=institution.filename,
        institution_zip_url=institution.url,
        raw_data_zip_file=raw_match_item.filename if raw_match_item else None,
        raw_data_zip_url=raw_match_item.url if raw_match_item else None,
        data_dictionary_url=data_dictionary_url,
        source_page_url=page_url,
        documentation_page_url=documentation_page_url,
        other_releases=other_releases,
    )


def build_html_fetcher(
    *,
    browser_fallback: bool = False,
    timeout: int = 30,
) -> tuple[Callable[[str], str], Callable[[], None]]:
    """Build a polite HTML fetcher reusing tools.common.polite_fetch.

    When ``browser_fallback`` is true, plain-client 403/404/406 responses that
    are not a login or CAPTCHA challenge are retried once through headless
    Chromium (``BrowserTransport``), matching ``scholarships-monitor.yml``.
    """
    from tools.common.polite_fetch import OK, PoliteFetcher

    browser = None
    if browser_fallback:
        from tools.common.browser_transport import BrowserTransport

        browser = BrowserTransport(navigation_timeout=float(timeout))

    polite = PoliteFetcher(
        "pipeline",
        timeout=float(timeout),
        browser_fallback=browser,
    )

    def _fetch(url: str) -> str:
        result = polite.fetch(url)
        if result.status == OK and result.body is not None:
            return result.body.decode("utf-8", errors="replace")
        detail = result.reason or result.status
        if result.http_status:
            detail = (
                f"HTTP {result.http_status} via {result.transport} ({result.status}: {result.reason})"
                if result.reason
                else f"HTTP {result.http_status} via {result.transport} ({result.status})"
            )
        raise ProbeFetchError(f"failed fetching {url}: {detail}")

    def _close() -> None:
        if browser is not None:
            browser.close()

    return _fetch, _close


def fetch_html(url: str, *, timeout: int = 30) -> str:
    fetcher, close = build_html_fetcher(browser_fallback=False, timeout=timeout)
    try:
        return fetcher(url)
    finally:
        close()


def fetch_remote_release(
    *,
    data_page_url: str = SCORECARD_DATA_PAGE,
    docs_page_url: str = SCORECARD_DOCS_PAGE,
    fetcher: Callable[[str], str] = fetch_html,
) -> RemoteRelease:
    data_html = fetcher(data_page_url)
    # Parse once to check if the data dictionary link is already on /data/ and
    # discover the official documentation page URL before doing a second fetch.
    preliminary = parse_data_page(data_html, page_url=data_page_url)
    if preliminary.data_dictionary_url is not None:
        return preliminary

    target_docs_url = preliminary.documentation_page_url or docs_page_url
    try:
        docs_html = fetcher(target_docs_url)
    except ProbeFetchError:
        return preliminary
    return parse_data_page(
        data_html,
        page_url=data_page_url,
        docs_html=docs_html,
        docs_page_url=target_docs_url,
    )


def fetch_loaded_release() -> dict[str, Any] | None:
    """Read the authoritative current release from public.scorecard_releases."""
    supabase_url = (
        os.environ.get("SUPABASE_URL")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
        or ""
    ).strip()
    api_key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or os.environ.get("SUPABASE_ANON_KEY")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_ANON_KEY")
        or ""
    ).strip()
    if not supabase_url or not api_key:
        raise ProbeFetchError("SUPABASE_URL and a Supabase API key are required to read scorecard_releases")

    endpoint = (
        supabase_url.rstrip("/")
        + "/rest/v1/scorecard_releases"
        + "?select=release_id,csv_zip_file,dictionary_released,loaded_at,is_current,historical_registration"
        + "&is_current=eq.true"
    )
    request = urllib.request.Request(
        endpoint,
        headers={
            "apikey": api_key,
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            rows = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise ProbeFetchError(f"HTTP {exc.code} reading scorecard_releases") from exc
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        raise ProbeFetchError(f"failed reading scorecard_releases: {exc}") from exc

    if not isinstance(rows, list):
        raise ProbeFetchError("unexpected non-list response from scorecard_releases")
    if len(rows) > 1:
        raise ProbeFetchError(f"expected at most 1 current scorecard_releases row, got {len(rows)}")
    if not rows:
        return None
    row = rows[0]
    release_id = str(row.get("release_id") or "").strip()
    try:
        date.fromisoformat(release_id)
    except ValueError as exc:
        raise ProbeFetchError(f"invalid release_id in scorecard_releases: {release_id!r}") from exc
    return {
        "release_id": release_id,
        "csv_zip_file": row.get("csv_zip_file"),
        "dictionary_released": row.get("dictionary_released"),
        "loaded_at": row.get("loaded_at"),
    }


def summarize_probe(
    loaded_release: dict[str, Any] | None,
    remote_release: RemoteRelease,
    *,
    as_of: date,
) -> dict[str, Any]:
    """Compare detected upstream institution release against loaded baseline."""
    upstream_date = date.fromisoformat(remote_release.release_date)
    days_since_release = (as_of - upstream_date).days

    loaded_release_date: str | None = None
    loaded_release_file: str | None = None
    loaded_at: str | None = None
    if loaded_release is not None:
        loaded_release_date = str(loaded_release["release_id"]).strip()
        loaded_date = date.fromisoformat(loaded_release_date)
        loaded_release_file = loaded_release.get("csv_zip_file")
        loaded_at = loaded_release.get("loaded_at")
        if upstream_date < loaded_date:
            raise ProbeParseError(
                f"upstream institution release ({remote_release.release_date}) is older than "
                f"loaded release ({loaded_release_date})"
            )
        if upstream_date == loaded_date:
            update_status = "up_to_date"
            new_release = False
        elif days_since_release > OVERDUE_AFTER_DAYS:
            update_status = "update_overdue"
            new_release = True
        else:
            update_status = "update_available"
            new_release = True
    else:
        update_status = "baseline_unknown"
        new_release = False

    return {
        "as_of": as_of.isoformat(),
        "update_status": update_status,
        "new_release": new_release,
        "days_since_release": days_since_release,
        "overdue_after_days": OVERDUE_AFTER_DAYS,
        "stale_after_days": STALE_AFTER_DAYS,
        "latest_release_date": remote_release.release_date,
        "latest_release_file": remote_release.institution_zip_file,
        "loaded_release_date": loaded_release_date,
        "loaded_release_file": loaded_release_file,
        "loaded_at": loaded_at,
        "source_page_url": remote_release.source_page_url,
        "institution_zip_url": remote_release.institution_zip_url,
        "raw_data_zip_file": remote_release.raw_data_zip_file,
        "raw_data_zip_url": remote_release.raw_data_zip_url,
        "data_dictionary_url": remote_release.data_dictionary_url,
        "other_releases": remote_release.other_releases,
    }


def heartbeat_summary(
    summary: dict[str, Any] | None,
    *,
    issue_opened: bool = False,
    issue_number: int | None = None,
    run_url: str | None = None,
) -> dict[str, Any]:
    """Build the allowlisted summary JSON for ``scorecard_release_probe``."""
    if not summary:
        payload: dict[str, Any] = {
            "new_release": False,
            "update_status": "check_failed",
            "issue_opened": False,
        }
    else:
        payload = {
            "new_release": bool(summary.get("new_release", False)),
            "update_status": str(summary.get("update_status") or "check_failed"),
            "issue_opened": bool(issue_opened),
            "latest_release_date": summary.get("latest_release_date"),
            "latest_release_file": summary.get("latest_release_file"),
            "loaded_release_date": summary.get("loaded_release_date"),
            "days_since_release": summary.get("days_since_release"),
        }
        if issue_number is not None:
            payload["issue_number"] = int(issue_number)
    if run_url:
        payload["run_url"] = run_url
    return payload


def _notified_release_from_body(body: str | None) -> str | None:
    match = NOTIFIED_RELEASE_RE.search(body or "")
    return match.group(1) if match else None


def _discord_posted_from_body(body: str | None) -> bool:
    match = DISCORD_POSTED_RE.search(body or "")
    return bool(match and match.group(1) == "true")


def render_issue_body(
    summary: dict[str, Any],
    *,
    discord_posted: bool,
    run_url: str | None = None,
) -> str:
    latest_date = summary["latest_release_date"]
    latest_file = summary["latest_release_file"]
    loaded_date = summary.get("loaded_release_date") or "Not yet established"
    loaded_file = summary.get("loaded_release_file")
    loaded_line = f"`{loaded_date}` (`{loaded_file}`)" if loaded_file else f"`{loaded_date}`"
    days = summary.get("days_since_release")
    age_note = f" ({days} days since upstream release)" if isinstance(days, int) else ""

    raw_line = (
        f"- Raw data archive: {summary['raw_data_zip_url']}"
        if summary.get("raw_data_zip_url")
        else "- Raw data archive: not found on the download page (check the page directly)"
    )
    dict_line = (
        f"- Data dictionary: {summary['data_dictionary_url']}"
        if summary.get("data_dictionary_url")
        else "- Data dictionary: check https://collegescorecard.ed.gov/data/data-documentation/"
    )
    run_line = f"\nProbe run: {run_url}\n" if run_url else ""

    body = textwrap.dedent(
        f"""\
        A newer U.S. Department of Education College Scorecard institution-level release is available.

        - **Currently loaded release:** {loaded_line}
        - **Newly available release:** `{latest_date}` (`{latest_file}`){age_note}
        - **Status:** `{summary.get("update_status")}`

        ### Official download links
        - Data page: {summary.get("source_page_url") or SCORECARD_DATA_PAGE}
        - Institution-level ZIP: {summary.get("institution_zip_url")}
        {raw_line}
        {dict_line}

        ### Validated ingestion procedure
        Follow [PRD 050 (Scorecard field provenance and release validation)]({PRD_050_URL}) and the [validated ingestion procedure]({INGESTION_GUIDE_URL}):

        1. Download the dated institution ZIP, matching raw data archive ZIP, and data dictionary XLSX.
        2. Run `python tools/scorecard/refresh_summary.py --dry-run` against the downloaded files and `--previous-release`.
        3. Review checks 1–5, then apply from a fresh `main` checkout with `--apply`.
        4. Confirm `public.scorecard_releases` records `release_id = '{latest_date}'` with `is_current = true` and that the `scorecard_load` heartbeat was recorded. This issue will close automatically on the next probe once the new release is verified live.
        {run_line}
        {ISSUE_MARKER}
        <!-- scorecard-notified-release: {latest_date} -->
        <!-- scorecard-discord-posted: {'true' if discord_posted else 'false'} -->
        """
    )
    return body.strip() + "\n"


def _default_gh_runner(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["gh", *args],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def _find_open_release_issue(
    repo: str,
    gh_runner: Callable[[list[str]], subprocess.CompletedProcess[str]],
) -> dict[str, Any] | None:
    listed = gh_runner(
        [
            "issue",
            "list",
            "--repo",
            repo,
            "--state",
            "open",
            "--search",
            f'in:title "{ISSUE_TITLE}"',
            "--json",
            "number,title,url,body",
        ]
    )
    if listed.returncode != 0:
        raise ProbeError(f"gh issue list failed: {listed.stderr.strip()}")
    rows = json.loads(listed.stdout or "[]")
    for row in rows:
        if row.get("title") == ISSUE_TITLE or ISSUE_MARKER in (row.get("body") or ""):
            return row
    return None


def _create_issue(
    repo: str,
    title: str,
    body: str,
    gh_runner: Callable[[list[str]], subprocess.CompletedProcess[str]],
) -> tuple[int | None, str]:
    create_args = ["issue", "create", "--repo", repo, "--title", title, "--body", body]
    for label in ISSUE_LABELS:
        create_args.extend(["--label", label])
    created = gh_runner(create_args)
    if created.returncode != 0:
        # Match upsert_pipeline_alert_issue.py: retry bare when labels do not exist yet.
        created = gh_runner(["issue", "create", "--repo", repo, "--title", title, "--body", body])
        if created.returncode != 0:
            raise ProbeError(f"gh issue create failed: {created.stderr.strip()}")
    url = created.stdout.strip().splitlines()[-1].strip() if created.stdout.strip() else ""
    number_match = re.search(r"/issues/(\d+)$", url)
    return (int(number_match.group(1)) if number_match else None), url


def _discord_fields_for_release(summary: dict[str, Any]) -> list[tuple[str, str]]:
    latest_date = str(summary.get("latest_release_date") or "unknown")
    loaded_date = str(summary.get("loaded_release_date") or "unknown")
    days = summary.get("days_since_release")
    age_text = f"{days}d since release" if isinstance(days, int) else "new"
    fields = [
        ("Loaded release", f"`{loaded_date}`"),
        ("Available release", f"`{latest_date}` ({age_text})"),
        ("Institution ZIP", str(summary.get("institution_zip_url") or SCORECARD_DATA_PAGE)),
        ("Procedure", f"[PRD 050]({PRD_050_URL}) · [Runbook]({INGESTION_GUIDE_URL})"),
    ]
    return fields


def sync_release_notification(
    summary: dict[str, Any],
    *,
    repo: str,
    run_url: str | None = None,
    dry_run: bool = False,
    gh_runner: Callable[[list[str]], subprocess.CompletedProcess[str]] = _default_gh_runner,
    discord_poster: Callable[..., bool] = notify_discord.post_custom_embed,
) -> dict[str, Any]:
    """Sync the release issue and Discord; Discord must not depend on GitHub working.

    When a GitHub step fails (for example expired or missing credentials) and a new upstream release
    is available, post the Discord alert anyway (without the issue link or deduplication marker),
    then re-raise so the run and its heartbeat still report the failure.
    """
    posted_any = False

    def tracking_poster(**kwargs: Any) -> bool:
        nonlocal posted_any
        ok = bool(discord_poster(**kwargs))
        posted_any = posted_any or ok
        return ok

    try:
        return _sync_release_notification_via_github(
            summary,
            repo=repo,
            run_url=run_url,
            dry_run=dry_run,
            gh_runner=gh_runner,
            discord_poster=tracking_poster,
        )
    except ProbeError as exc:
        if dry_run or posted_any or not summary.get("new_release"):
            raise
        latest_date = str(summary.get("latest_release_date") or "unknown")
        fields = _discord_fields_for_release(summary)
        fields.append(("GitHub issue", f"Not synced: {str(exc)[:200]}"))
        posted = discord_poster(
            title=f"College Scorecard update available ({latest_date})",
            fields=fields,
            url=run_url or summary.get("source_page_url") or SCORECARD_DATA_PAGE,
            recovered=False,
        )
        raise ProbeError(f"{exc} (Discord fallback {'posted' if posted else 'also failed'})") from exc


def _sync_release_notification_via_github(
    summary: dict[str, Any],
    *,
    repo: str,
    run_url: str | None,
    dry_run: bool,
    gh_runner: Callable[[list[str]], subprocess.CompletedProcess[str]],
    discord_poster: Callable[..., bool],
) -> dict[str, Any]:
    """Open/update/resolve the single Scorecard release issue and deduplicate Discord alerts."""
    status = summary.get("update_status")
    if status == "baseline_unknown":
        return {
            "action": "noop_baseline_unknown",
            "issue_opened": False,
            "issue_number": None,
            "issue_url": None,
            "discord_posted": False,
        }

    existing = _find_open_release_issue(repo, gh_runner)

    if status == "up_to_date":
        if not existing:
            return {
                "action": "noop_up_to_date",
                "issue_opened": False,
                "issue_number": None,
                "issue_url": None,
                "discord_posted": False,
            }
        number = int(existing["number"])
        issue_url = str(existing.get("url") or f"https://github.com/{repo}/issues/{number}")
        loaded_date = summary.get("loaded_release_date")
        close_note = (
            f"Resolved: College Scorecard release `{loaded_date}` is now loaded and verified "
            f"in `public.scorecard_releases` (matches latest upstream release `{summary.get('latest_release_date')}`)."
        )
        if run_url:
            close_note += f"\n\nProbe run: {run_url}"
        if dry_run:
            return {
                "action": "dry_run_resolve",
                "issue_opened": False,
                "issue_number": number,
                "issue_url": issue_url,
                "discord_posted": False,
            }
        closed = gh_runner(
            ["issue", "close", str(number), "--repo", repo, "--comment", close_note]
        )
        if closed.returncode != 0:
            raise ProbeError(f"gh issue close failed: {closed.stderr.strip()}")
        posted = discord_poster(
            title=f"College Scorecard updated to {loaded_date}",
            fields=[
                ("Loaded release", f"`{loaded_date}`"),
                ("Upstream release", f"`{summary.get('latest_release_date')}`"),
                ("Status", "Up to date; tracking issue closed"),
            ],
            url=issue_url,
            recovered=True,
        )
        return {
            "action": "resolved_issue",
            "issue_opened": False,
            "issue_number": number,
            "issue_url": issue_url,
            "discord_posted": bool(posted),
        }

    if not summary.get("new_release"):
        return {
            "action": "noop",
            "issue_opened": False,
            "issue_number": int(existing["number"]) if existing else None,
            "issue_url": existing.get("url") if existing else None,
            "discord_posted": False,
        }

    latest_date = str(summary["latest_release_date"])
    embed_title = f"College Scorecard update available ({latest_date})"
    embed_fields = _discord_fields_for_release(summary)

    if existing is None:
        if dry_run:
            return {
                "action": "dry_run_open",
                "issue_opened": False,
                "issue_number": None,
                "issue_url": None,
                "discord_posted": False,
            }
        initial_body = render_issue_body(summary, discord_posted=False, run_url=run_url)
        number, issue_url = _create_issue(repo, ISSUE_TITLE, initial_body, gh_runner)
        posted = discord_poster(
            title=embed_title,
            fields=embed_fields,
            url=issue_url or run_url or summary.get("source_page_url"),
            recovered=False,
        )
        if posted and number is not None:
            updated_body = render_issue_body(summary, discord_posted=True, run_url=run_url)
            edited = gh_runner(
                ["issue", "edit", str(number), "--repo", repo, "--body", updated_body]
            )
            if edited.returncode != 0:
                print(
                    f"::warning::failed to update discord-posted marker on issue #{number}: {edited.stderr.strip()}",
                    file=sys.stderr,
                )
        return {
            "action": "opened_issue",
            "issue_opened": True,
            "issue_number": number,
            "issue_url": issue_url,
            "discord_posted": bool(posted),
        }

    number = int(existing["number"])
    issue_url = str(existing.get("url") or f"https://github.com/{repo}/issues/{number}")
    prev_release = _notified_release_from_body(existing.get("body"))
    already_posted = _discord_posted_from_body(existing.get("body"))

    if prev_release == latest_date:
        if already_posted:
            return {
                "action": "noop_already_notified",
                "issue_opened": False,
                "issue_number": number,
                "issue_url": issue_url,
                "discord_posted": False,
            }
        if dry_run:
            return {
                "action": "dry_run_discord_retry",
                "issue_opened": False,
                "issue_number": number,
                "issue_url": issue_url,
                "discord_posted": False,
            }
        posted = discord_poster(
            title=embed_title,
            fields=embed_fields,
            url=issue_url,
            recovered=False,
        )
        if posted:
            updated_body = render_issue_body(summary, discord_posted=True, run_url=run_url)
            edited = gh_runner(
                ["issue", "edit", str(number), "--repo", repo, "--body", updated_body]
            )
            if edited.returncode != 0:
                print(
                    f"::warning::failed to update discord-posted marker on issue #{number}: {edited.stderr.strip()}",
                    file=sys.stderr,
                )
        return {
            "action": "discord_retry_posted" if posted else "discord_retry_failed",
            "issue_opened": False,
            "issue_number": number,
            "issue_url": issue_url,
            "discord_posted": bool(posted),
        }

    # A newer upstream release superseded the one previously recorded in the open issue.
    if dry_run:
        return {
            "action": "dry_run_update",
            "issue_opened": False,
            "issue_number": number,
            "issue_url": issue_url,
            "discord_posted": False,
        }
    posted = discord_poster(
        title=embed_title,
        fields=embed_fields,
        url=issue_url,
        recovered=False,
    )
    updated_body = render_issue_body(summary, discord_posted=bool(posted), run_url=run_url)
    edited = gh_runner(["issue", "edit", str(number), "--repo", repo, "--body", updated_body])
    if edited.returncode != 0:
        raise ProbeError(f"gh issue edit failed: {edited.stderr.strip()}")
    note = (
        f"Newer College Scorecard release detected: `{latest_date}` (`{summary['latest_release_file']}`), "
        f"superseding `{prev_release or 'previous'}`."
    )
    if run_url:
        note += f"\n\nProbe run: {run_url}"
    commented = gh_runner(["issue", "comment", str(number), "--repo", repo, "--body", note])
    if commented.returncode != 0:
        raise ProbeError(f"gh issue comment failed: {commented.stderr.strip()}")
    return {
        "action": "updated_for_newer_release",
        "issue_opened": False,
        "issue_number": number,
        "issue_url": issue_url,
        "discord_posted": bool(posted),
    }


def load_env(path: Path) -> None:
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", help="Override today's date (YYYY-MM-DD) for dry runs.")
    parser.add_argument(
        "--loaded-release",
        help="Read-only override for loaded release date (YYYY-MM-DD or 'none') instead of querying Supabase.",
    )
    parser.add_argument("--out-json", type=Path, help="Write full probe summary JSON to this path.")
    parser.add_argument("--out-heartbeat", type=Path, help="Write allowlisted heartbeat JSON to this path.")
    parser.add_argument("--notify", action="store_true", help="Sync GitHub issue and Discord notification.")
    parser.add_argument(
        "--notify-from-summary",
        type=Path,
        help="Read an existing summary JSON and run GitHub/Discord notification sync only.",
    )
    parser.add_argument("--repo", default=os.environ.get("REPO") or os.environ.get("GITHUB_REPOSITORY") or "")
    parser.add_argument("--run-url", default=os.environ.get("PIPELINE_RUN_URL") or "")
    parser.add_argument("--dry-run", action="store_true", help="Do not mutate GitHub issues or post to Discord.")
    parser.add_argument(
        "--browser-fallback",
        action="store_true",
        help="Retry plain-client 403/404/406 responses once through headless Chromium (never bypasses CAPTCHA/login).",
    )
    parser.add_argument("--env", type=Path, default=REPO_ROOT / ".env", help="Optional .env file for local runs.")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    load_env(args.env)

    if args.notify_from_summary:
        if not args.repo:
            print("ERROR: --repo (or REPO/GITHUB_REPOSITORY) is required for notification sync", file=sys.stderr)
            return 2
        try:
            summary = json.loads(args.notify_from_summary.read_text(encoding="utf-8"))
            outcome = sync_release_notification(
                summary,
                repo=args.repo,
                run_url=args.run_url or None,
                dry_run=args.dry_run,
            )
        except (OSError, json.JSONDecodeError, ProbeError) as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1
        summary["notification"] = outcome
        summary["issue_opened"] = bool(outcome.get("issue_opened", False))
        summary["issue_number"] = outcome.get("issue_number")
        args.notify_from_summary.write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        if args.out_heartbeat:
            hb = heartbeat_summary(
                summary,
                issue_opened=bool(outcome.get("issue_opened", False)),
                issue_number=outcome.get("issue_number"),
                run_url=args.run_url or None,
            )
            args.out_heartbeat.parent.mkdir(parents=True, exist_ok=True)
            args.out_heartbeat.write_text(json.dumps(hb, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(json.dumps(outcome, indent=2, sort_keys=True))
        return 0

    as_of = date.fromisoformat(args.as_of) if args.as_of else datetime.now(timezone.utc).date()

    try:
        if args.loaded_release is not None:
            raw_override = args.loaded_release.strip().lower()
            if raw_override in {"", "none", "null"}:
                loaded_release = None
            else:
                date.fromisoformat(args.loaded_release.strip())
                loaded_release = {"release_id": args.loaded_release.strip(), "csv_zip_file": None, "loaded_at": None}
        else:
            loaded_release = fetch_loaded_release()

        html_fetcher, close_fetcher = build_html_fetcher(browser_fallback=args.browser_fallback)
        try:
            remote_release = fetch_remote_release(fetcher=html_fetcher)
        finally:
            close_fetcher()
        summary = summarize_probe(loaded_release, remote_release, as_of=as_of)
    except (ProbeError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        if args.out_heartbeat:
            hb = heartbeat_summary(None, run_url=args.run_url or None)
            args.out_heartbeat.parent.mkdir(parents=True, exist_ok=True)
            args.out_heartbeat.write_text(json.dumps(hb, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        return 1

    summary["generated_at"] = datetime.now(timezone.utc).isoformat()
    issue_opened = False
    issue_number: int | None = None

    if args.notify:
        if not args.repo:
            print("ERROR: --repo (or REPO/GITHUB_REPOSITORY) is required with --notify", file=sys.stderr)
            return 2
        try:
            outcome = sync_release_notification(
                summary,
                repo=args.repo,
                run_url=args.run_url or None,
                dry_run=args.dry_run,
            )
        except ProbeError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1
        summary["notification"] = outcome
        issue_opened = bool(outcome.get("issue_opened", False))
        issue_number = outcome.get("issue_number")
        summary["issue_opened"] = issue_opened
        summary["issue_number"] = issue_number

    body = json.dumps(summary, indent=2, sort_keys=True)
    print(body)
    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(body + "\n", encoding="utf-8")
    if args.out_heartbeat:
        hb = heartbeat_summary(
            summary,
            issue_opened=issue_opened,
            issue_number=issue_number,
            run_url=args.run_url or None,
        )
        args.out_heartbeat.parent.mkdir(parents=True, exist_ok=True)
        args.out_heartbeat.write_text(json.dumps(hb, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
