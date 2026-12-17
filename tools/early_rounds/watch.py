"""Daily early-round watcher (PRD 042, Layer 3).

Checks each tracked school's newsroom and student paper for new posts about
early decision / early action results, and writes candidates for a person to
verify. It never edits data/early-rounds/: a human confirms the primary post,
writes the footnote, updates schools.json, and deploys.

    python3 tools/early_rounds/watch.py                 # all December-tracker schools
    python3 tools/early_rounds/watch.py --school duke --school rice
    python3 tools/early_rounds/watch.py --dry-run       # list what would be fetched
    python3 -m tools.early_rounds.watch --date 2026-12-11 --output-dir scratch/early-watcher

Output: <output-dir>/candidates-YYYY-MM-DD.json (default scratch/early-watcher/).
Standard library only, so it runs anywhere Python 3.9+ does.
"""
from __future__ import annotations

import argparse
import datetime as dt
import email.utils
import gzip
import json
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from typing import Callable, Optional
from urllib.parse import urljoin, urlparse

REPO = Path(__file__).resolve().parents[2]
DATA = REPO / "data" / "early-rounds" / "schools.json"
DEFAULT_OUTPUT = REPO / "scratch" / "early-watcher"
USER_AGENT = "QuadfileEarlyRoundsWatcher/1.0 (+https://www.quadfile.org/early-index)"

KEYWORDS = (
    "early decision",
    "early action",
    "restrictive early action",
    "single-choice early action",
    "single choice early action",
    "class of 2031",
)
KEYWORD_RE = re.compile("|".join(re.escape(k) for k in KEYWORDS), re.IGNORECASE)
COUNT_RE = re.compile(r"(?<![\d.])(\d{1,3}(?:,\d{3})+|\d{3,6})(?![\d.%])")
PERCENT_RE = re.compile(r"(\d{1,2}(?:\.\d{1,2})?)\s?(?:%|percent\b)", re.IGNORECASE)
MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec"
DATE_RE = re.compile(
    rf"\b(?:{MONTHS})[a-z]*\.?\s+\d{{1,2}}(?:,\s*\d{{4}})?|\b\d{{4}}-\d{{2}}-\d{{2}}\b", re.IGNORECASE
)
SCRIPT_RE = re.compile(r"(?is)<(script|style)\b.*?</\1>")
# A year like 2031 or 2026 is not a count.
YEARISH = re.compile(r"^(19|20)\d\d$")

Fetcher = Callable[[str], "FetchResult"]


@dataclass
class FetchResult:
    url: str
    status: int
    body: str
    content_type: str = ""
    error: Optional[str] = None
    raw: bytes = b""


@dataclass
class Item:
    title: str
    link: str
    published: Optional[str] = None
    summary: str = ""


@dataclass
class SourceReport:
    kind: str
    url: str
    status: Optional[int] = None
    error: Optional[str] = None
    feed_url: Optional[str] = None
    items_seen: int = 0
    candidates: list = field(default_factory=list)


WEB_SCHEMES = ("https", "http")


def http_fetch(url: str, timeout: float = 20.0) -> FetchResult:
    # urlopen also opens file:// and data: URLs; a page we read must never point it there.
    if urlparse(url).scheme not in WEB_SCHEMES:
        return FetchResult(url=url, status=0, body="", error="refused: not an http(s) URL")
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/rss+xml, application/atom+xml, text/html;q=0.9, */*;q=0.5",
            "Accept-Encoding": "gzip",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(3_000_000)
            if response.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            charset = response.headers.get_content_charset() or "utf-8"
            return FetchResult(
                url=response.geturl(),
                status=response.status,
                body=raw.decode(charset, errors="replace"),
                content_type=response.headers.get("Content-Type", ""),
                raw=raw,
            )
    except urllib.error.HTTPError as error:
        return FetchResult(url=url, status=error.code, body="", error=f"HTTP {error.code}")
    except Exception as error:  # network, TLS, timeout
        return FetchResult(url=url, status=0, body="", error=f"{type(error).__name__}: {error}")


def strip_tags(text: str) -> str:
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", text or ""))).strip()


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def parse_feed(body: str, base_url: str) -> Optional[list[Item]]:
    """RSS 2.0 or Atom items, or None when the body is not a feed."""
    head = body.lstrip()[:500].lower()
    if not (head.startswith("<?xml") or "<rss" in head or "<feed" in head):
        return None
    try:
        root = ET.fromstring(body.lstrip().encode("utf-8"))
    except ET.ParseError:
        return None
    if local(root.tag) not in ("rss", "feed", "rdf"):
        return None
    items: list[Item] = []
    for node in root.iter():
        if local(node.tag) not in ("item", "entry"):
            continue
        title = link = published = summary = ""
        for child in node:
            name = local(child.tag)
            if name == "title":
                title = strip_tags(child.text or "")
            elif name == "link":
                link = child.get("href") or (child.text or "").strip() or link
            elif name in ("pubdate", "published", "updated", "date") and not published:
                published = (child.text or "").strip()
            elif name in ("description", "summary", "encoded", "content") and not summary:
                summary = strip_tags(child.text or "")
        if title:
            items.append(Item(title=title, link=urljoin(base_url, link), published=published or None,
                              summary=summary[:2000]))
    return items


class _LinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.feeds: list[str] = []
        self.anchors: list[tuple[str, str]] = []
        self._href: Optional[str] = None
        self._text: list[str] = []

    def handle_starttag(self, tag, attrs):
        attr = {k.lower(): (v or "") for k, v in attrs}
        if tag == "link" and "alternate" in attr.get("rel", "").lower() and (
            "rss" in attr.get("type", "") or "atom" in attr.get("type", "")
        ):
            if attr.get("href"):
                self.feeds.append(attr["href"])
        if tag == "a" and attr.get("href"):
            self._href, self._text = attr["href"], []

    def handle_data(self, data):
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self._href is not None:
            text = re.sub(r"\s+", " ", "".join(self._text)).strip()
            if text:
                self.anchors.append((self._href, text))
            self._href = None


def parse_html(body: str, base_url: str) -> tuple[list[str], list[Item]]:
    parser = _LinkParser()
    try:
        parser.feed(body)
    except Exception:  # malformed HTML: keep what parsed
        pass
    # Only web feeds: a <link rel="alternate" href="file:///..."> is ignored.
    feeds = [
        url for url in (urljoin(base_url, href) for href in parser.feeds)
        if urlparse(url).scheme in WEB_SCHEMES
    ]
    items = [Item(title=text, link=urljoin(base_url, href)) for href, text in parser.anchors]
    return feeds, items


def published_date(value: Optional[str]) -> Optional[dt.date]:
    if not value:
        return None
    try:
        return email.utils.parsedate_to_datetime(value).date()
    except (TypeError, ValueError, IndexError):
        pass
    try:
        return dt.date.fromisoformat(value[:10])
    except ValueError:
        return None


def extract_figures(text: str) -> dict:
    counts = []
    for match in COUNT_RE.findall(text):
        if YEARISH.match(match.replace(",", "")):
            continue
        value = int(match.replace(",", ""))
        if value >= 50 and value not in counts:
            counts.append(value)
    percents = []
    for match in PERCENT_RE.findall(text):
        value = float(match)
        if value not in percents:
            percents.append(value)
    dates = []
    for match in DATE_RE.findall(text):
        cleaned = re.sub(r"\s+", " ", match.strip())
        if cleaned not in dates:
            dates.append(cleaned)
    return {"counts": counts[:12], "percents": percents[:6], "dates": dates[:6]}


def matching_items(items: list[Item], run_date: dt.date, max_age_days: int) -> list[Item]:
    seen: set[str] = set()
    out: list[Item] = []
    for item in items:
        if not KEYWORD_RE.search(f"{item.title} {item.summary}"):
            continue
        when = published_date(item.published)
        if when is not None and (run_date - when).days > max_age_days:
            continue
        key = item.link or item.title
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def check_source(
    kind: str,
    url: str,
    fetch: Fetcher,
    run_date: dt.date,
    max_age_days: int = 45,
    fetch_articles: int = 3,
    pause: Callable[[], None] = lambda: None,
) -> SourceReport:
    report = SourceReport(kind=kind, url=url)
    page = fetch(url)
    report.status = page.status
    if page.error or page.status >= 400 or not page.body:
        report.error = page.error or f"HTTP {page.status}"
        return report
    items = parse_feed(page.body, page.url)
    if items is None:
        feeds, anchors = parse_html(page.body, page.url)
        items = anchors
        if feeds:
            pause()
            feed = fetch(feeds[0])
            parsed = parse_feed(feed.body, feed.url) if not feed.error else None
            if parsed is not None:
                report.feed_url = feeds[0]
                items = parsed + anchors
    else:
        report.feed_url = url
    report.items_seen = len(items)
    for index, item in enumerate(matching_items(items, run_date, max_age_days)):
        text = f"{item.title}. {item.summary}"
        article_checked = False
        if index < fetch_articles and item.link and urlparse(item.link).scheme == "https":
            pause()
            article = fetch(item.link)
            if not article.error and article.body:
                article_text = strip_tags(SCRIPT_RE.sub(" ", article.body))[:20000]
                text = f"{text} {article_text}"
                article_checked = True
        report.candidates.append({
            "title": item.title,
            "url": item.link,
            "published": item.published,
            "matched_terms": sorted({m.lower() for m in KEYWORD_RE.findall(text)}),
            "figures": extract_figures(text),
            "article_checked": article_checked,
        })
    return report


def load_schools(path: Path = DATA) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def select_schools(data: dict, school_ids: list[str]) -> list[dict]:
    schools = data["schools"]
    if school_ids:
        known = {s["school_id"]: s for s in schools}
        missing = [sid for sid in school_ids if sid not in known]
        if missing:
            raise SystemExit(f"unknown school_id(s): {', '.join(missing)}")
        return [known[sid] for sid in school_ids]
    return [s for s in schools if s["in_december_tracker"]]


def safe_output_dir(path: Path) -> Path:
    resolved = path.resolve()
    store = (REPO / "data" / "early-rounds").resolve()
    if resolved == store or store in resolved.parents:
        raise SystemExit("refusing to write inside data/early-rounds/: the watcher never edits the store")
    return resolved


def run(
    schools: list[dict],
    fetch: Fetcher,
    run_date: dt.date,
    delay_seconds: float = 1.0,
    max_age_days: int = 45,
) -> dict:
    sleeper = (lambda: time.sleep(delay_seconds)) if delay_seconds > 0 else (lambda: None)
    results = []
    for school in schools:
        sources = []
        for kind, key in (("newsroom", "newsroom_url"), ("student_paper", "student_paper_url")):
            url = school["watcher"].get(key)
            if not url:
                continue
            report = check_source(kind, url, fetch, run_date, max_age_days, pause=sleeper)
            sources.append(report.__dict__)
            sleeper()
        results.append({
            "school_id": school["school_id"],
            "display_name": school["display_name"],
            "early_plan_label": school["early_plan_label"],
            "dec_2026_status": school["dec_2026"]["status"],
            "scheduled_or_released": school["dec_2026"]["scheduled_or_released"],
            "sources": sources,
            "candidate_count": sum(len(s["candidates"]) for s in sources),
        })
    return {
        "generated_for": run_date.isoformat(),
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "note": "Candidates only. Verify each primary post before editing data/early-rounds/schools.json.",
        "schools_checked": len(results),
        "schools_with_candidates": sum(1 for r in results if r["candidate_count"]),
        "fetch_errors": [
            {"school_id": r["school_id"], "url": s["url"], "error": s["error"]}
            for r in results for s in r["sources"] if s["error"]
        ],
        "results": results,
    }


def main(argv: Optional[list[str]] = None, fetch: Fetcher = http_fetch) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--school", action="append", default=[], help="school_id to check (repeatable)")
    parser.add_argument("--date", help="run date, YYYY-MM-DD (default: today)")
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT))
    parser.add_argument("--dry-run", action="store_true", help="list the URLs that would be fetched")
    parser.add_argument("--delay", type=float, default=1.0, help="seconds between requests")
    parser.add_argument("--max-age-days", type=int, default=45)
    parser.add_argument("--data", default=str(DATA), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    run_date = dt.date.fromisoformat(args.date) if args.date else dt.date.today()
    schools = select_schools(load_schools(Path(args.data)), args.school)
    output_dir = safe_output_dir(Path(args.output_dir))

    if args.dry_run:
        for school in schools:
            for key in ("newsroom_url", "student_paper_url"):
                url = school["watcher"].get(key)
                print(f"{school['school_id']}\t{key}\t{url or '-'}")
        print(f"dry run: {len(schools)} schools, nothing fetched or written", file=sys.stderr)
        return 0

    report = run(schools, fetch, run_date, delay_seconds=args.delay, max_age_days=args.max_age_days)
    output_dir.mkdir(parents=True, exist_ok=True)
    out = output_dir / f"candidates-{run_date.isoformat()}.json"
    out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"checked {report['schools_checked']} schools; {report['schools_with_candidates']} with candidates; "
        f"{len(report['fetch_errors'])} fetch errors; wrote {out}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
