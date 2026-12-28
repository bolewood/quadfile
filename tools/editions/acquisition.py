"""Protected acquisition side only. No exchange access. Read the existing archive once per cycle."""
import hashlib
import json
import re
import shutil
import signal
import subprocess
import time
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlsplit
from uuid import UUID

from tools.editions.feed import MAX_EVENTS, holds, store
from tools.editions.formats import APPROVED, MAX_BYTES, Review, identify
from tools.ops.pipeline_watchdog import NoRedirect, PROJECT_ORIGIN, read

PAGE = 100  # Also the most events inspected in one pass.
PASS_SECONDS = 75  # Start no further inspection. The host unit allows 180.
ITEM_SECONDS = 45
FAILURES = (ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError, OSError)
FIELDS = ("id,school_id,school_name,cds_year,detected_year,source_provenance,source_sha256,"
          "source_url,participation_status,sub_institutional,removed_at,source_gone_at,data_quality_flag")
# The archiver's own section-file name signals (supabase/functions/_shared/resolve.ts).
SECTION = re.compile(
    r"(?<![a-z])section[-_ ]?[a-j](?=[-_ .0-9]|$)|^[a-j]\d*\.pdf$"
    r"|^((19|20)\d{2}([-_ ](\d{4}|\d{2}))?[-_ ]+)?[a-j]\.?\s+(general|enrollment|first[- ]?time|ftft|transfer|academic"
    r"|student|annual|financial|instructional|degrees|disciplinary)"
    r"|(?<![a-z])cds[-_ ]?(\d{4}([-_ ]?(\d{4}|\d{2}))?[-_ ]?)?[a-j](?=[-_ .0-9]|$)", re.I)


@contextmanager
def limit(seconds):
    """Socket timeouts restart on every byte. Bound the whole step instead."""
    def stop(*_):
        raise TimeoutError
    previous = signal.signal(signal.SIGALRM, stop)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def original(key):
    # Never send the database credential to storage or follow a supplied URL.
    request = urllib.request.Request(f"{PROJECT_ORIGIN}/storage/v1/object/public/sources/{key}",
                                     headers={"User-Agent": "quadfile-pipeline/acquisition"})
    with urllib.request.build_opener(NoRedirect).open(request, timeout=25) as response:
        data = response.read(MAX_BYTES + 1)
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError("source length")
    return data


def listing(policy, get):
    """Every event since the fixed baseline, whatever its provenance. No cursor to lose."""
    events, last = [], 0
    while True:
        page = get("cds_publish_events", "select=id,school_id,document_id,cds_year,event_type,source_sha256,"
                   f"source_provenance&occurred_at=gte.{policy['since']}&id=gt.{last}&order=id&limit={PAGE}")
        if not isinstance(page, list) or len(page) > PAGE:
            raise ValueError("invalid event page")
        for event in page:
            if type(event["id"]) is not int or event["id"] <= last:
                raise ValueError("invalid event ID")
            last = event["id"]
        events += page
        if len(events) > MAX_EVENTS:
            raise ValueError("refresh archive baseline")
        if len(page) < PAGE:
            return events


def candidate(event, row, policy, get, formats=APPROVED):
    """Return a settled state and reason, or an eligible row. Known holds raise Review."""
    doc, sha = event["document_id"], event["source_sha256"]
    if row["id"] != doc or not re.fullmatch("[0-9a-f]{64}", row["source_sha256"]):
        raise ValueError("invalid document digest")
    if row["source_sha256"] != sha:
        return "superseded", "changed", None
    school, year = row["school_id"], row["cds_year"]
    url = urlsplit(row["source_url"] or "")
    if (event["school_id"] != school or event["cds_year"] != year or not url.hostname
            or not re.fullmatch(r"[a-z0-9-]+", school) or not re.fullmatch(r"20[0-9]{2}-[0-9]{2}|unknown", year)):
        raise ValueError("invalid filing identity")
    if year != "unknown" and (int(year[:4]) + 1) % 100 != int(year[-2:]):
        raise ValueError("invalid filing period")
    if (year == "unknown" or row["participation_status"] != "published" or row["source_provenance"] != "school_direct"
            or url.scheme != "https" or url.netloc not in policy["origins"].get(school, [])
            or row["detected_year"] not in (None, year)
            or any(row[k] for k in ("sub_institutional", "removed_at", "source_gone_at", "data_quality_flag"))
            or doc in policy["holds"] or sha in policy["holds"]):
        raise Review("year" if year == "unknown" else "hold")
    prior = policy["revisions"].get(doc, {}).get(sha)
    if (event["event_type"] != "inserted" or doc in policy["ids"]
            or [school, year] in policy["filings"]):
        if not prior:
            raise Review("predecessor")
    artifact, = get("cds_artifacts", f"select=storage_path,sha256,notes&document_id=eq.{doc}"
                    "&kind=eq.source&order=created_at.desc,id.desc&limit=1")
    if artifact["sha256"] != sha:
        raise ValueError("artifact mismatch")
    stem, _, extension = artifact["storage_path"].rpartition(".")
    if stem != f"{school}/{year}/{sha}" or extension not in ("pdf", "xlsx", "xls", "xlsm", "docx", "html"):
        raise ValueError("unverified source path")
    if extension not in formats:
        raise Review("format")
    bundle = (artifact.get("notes") or {}).get("source_package")
    if bundle is not None:
        if bundle.get("kind") != "section_package" or sorted(bundle.get("sections", [])) != list("ABCDEFGHIJ"):
            raise Review("scope")
        if bundle.get("bundle_sha256") != sha:
            raise ValueError("package mismatch")
    elif SECTION.search(unquote(unquote(url.path)).rpartition("/")[2]):
        raise Review("scope")
    item = dict(row, document_id=doc, event_id=event["id"], canonical_year=year, source_format=extension,
                artifact_sha256=sha, storage_path=artifact["storage_path"],
                previous_result_sha256=prior, substantive_change=bool(prior))
    del item["id"]
    return "discovered", None, item


def poppler(tool, data, *options):
    return subprocess.check_output([f"/usr/bin/{tool}", *options, "-", *(["-"] if tool == "pdftotext" else [])],
                                   input=data, stderr=subprocess.DEVNULL, timeout=10, env={"LC_ALL": "C"})


def retain(root, item, fetch):
    """Check the bytes on every inspection. A cached file may predate a check."""
    path = root / "sources" / item["source_sha256"]
    cached = path.exists()
    if not cached and shutil.disk_usage(root).free < 4 * MAX_BYTES:
        raise OSError("source space")
    data = path.read_bytes() if cached else fetch(item["storage_path"])
    if hashlib.sha256(data).hexdigest() != item["source_sha256"] or identify(data, expected=item["source_format"]) != item["source_format"]:
        raise ValueError("archive mismatch")
    if item["source_format"] == "pdf":
        info = poppler("pdfinfo", data)
        if re.search(rb"(?m)^(Encrypted:\s+yes\b|JavaScript:\s+yes\b|Form:\s+XFA\b)", info):
            raise Review("content")
        if not re.search(rb"(?m)^Encrypted:\s+no$", info):
            raise ValueError("check document permissions")
        pages = poppler("pdftotext", data).removesuffix(b"\f").split(b"\f")
        if 2 * sum(len(b"".join(p.split())) >= 50 for p in pages) < len(pages):
            raise Review("scan")  # Mostly pages without readable text.
    if not cached:
        store(path, data)


def subject(event):
    return (event["school_id"], event["cds_year"], event["source_sha256"],
            event["event_type"], event["source_provenance"])


def settle(event, policy, latest, first):
    """Decide what the event list alone can establish, without an inspection."""
    doc, sha = event["document_id"], event["source_sha256"]
    if str(UUID(doc)) != doc or not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("invalid archive identity")
    if any(e["event_type"] not in ("inserted", "refreshed") for e in (event, latest[doc])):
        return "unknown", "event_type"
    if event["id"] < first[doc]:
        return "superseded", "changed"
    if event["source_provenance"] != "school_direct":
        return "review", "provenance"
    if sha in policy["digests"]:
        return "duplicate", "history"


def previous(root, latest):
    """Earlier inspections by event ID. A newer event on the document voids them all."""
    try:
        old = json.loads((root / "current.json").read_bytes())["events"]
        newest = {e["document_id"]: e["event_id"] for e in old}
        return {e["event_id"]: e for e in old if latest[e["document_id"]]["id"] == newest[e["document_id"]]}
    except (OSError, ValueError, KeyError, TypeError):
        return {}  # Costs a fresh inspection, nothing else.


def export(root, policy, get=read, fetch=original, formats=APPROVED):
    began, stamp = time.monotonic(), datetime.now(timezone.utc).isoformat()
    policy = dict(policy, digests=set(policy["digests"]))
    with limit(ITEM_SECONDS):
        events = listing(policy, get)
    # Only the final uninterrupted run of identical events represents the filing.
    # A refresh back to the first digest still needs a predecessor.
    latest, first, revised = {}, {}, set()
    for event in events:
        doc = event["document_id"]
        if doc in latest and subject(latest[doc]) != subject(event):
            revised.add(doc)
            first[doc] = event["id"]
        elif doc not in latest:
            first[doc] = event["id"]
        latest[doc] = event
    # A second insert after a change also needs a verified predecessor.
    policy["ids"] = set(policy["ids"]) | revised
    prior, ledger, queue, documents = previous(root, latest), {}, [], []

    def record(event, state, reason, checked=stamp):
        ledger[event["id"]] = dict(event_id=event["id"], state=state, reason=reason, checked_at=checked, **{
            k: event[k] for k in ("document_id", "source_sha256", "event_type", "source_provenance")})

    repeats = []
    for event in events:
        try:
            settled = settle(event, policy, latest, first)
        except FAILURES as exc:
            settled = "failed", type(exc).__name__
        if settled:
            record(event, *settled)
            continue
        primary = first[event["document_id"]]
        if event["id"] != primary:
            repeats.append((event, primary))
            continue
        queue.append(event)
        old = prior.get(event["id"])
        record(event, *((old["state"], old["reason"], old["checked_at"]) if old else ("discovered", "waiting", None)))

    # Least recently inspected first, so slow or failing events cannot starve the rest.
    queue.sort(key=lambda e: ledger[e["id"]]["checked_at"] or "")
    turn, rows, error, done = queue[:PAGE], {}, None, 0
    try:
        with limit(ITEM_SECONDS):
            ids = ",".join(sorted({e["document_id"] for e in turn}))
            rows = {r["id"]: r for r in get("cds_documents", f"select={FIELDS}&id=in.({ids})")} if turn else {}
    except FAILURES as exc:
        error = exc
    for event in turn:
        if error is None and time.monotonic() - began > PASS_SECONDS:
            break
        done += 1
        doc = event["document_id"]
        try:
            if error:
                raise error
            with limit(ITEM_SECONDS):
                state, reason, item = candidate(event, rows[doc], policy, get, formats)
                if item:
                    retain(root, item, fetch)
                    documents.append(dict(item, private_processing=True))
            record(event, state, reason)
        except Review as exc:
            record(event, "review", str(exc))
        except FAILURES as exc:
            record(event, "failed", type(exc).__name__)
    for event, first in repeats:
        primary = ledger[first]
        if primary["state"] == "discovered" and primary["checked_at"]:
            record(event, "duplicate", "same_bytes", primary["checked_at"])
        else:
            record(event, primary["state"], primary["reason"], primary["checked_at"])
    entries = [ledger[e["id"]] for e in events]
    # Keep held inclusive. Only explicit reviews may be subtracted from it.
    # The extra keys make readers that expect a complete pass refuse this one.
    held, reviews = holds(entries)
    feed = dict(checked_at=stamp, documents=sorted(documents, key=lambda d: d["event_id"]), held=held,
                reviews=reviews, events=entries, remaining=len(queue) - done)
    store(root / "current.json", json.dumps(feed).encode())


if __name__ == "__main__":
    export(Path("/run/quadfile-acquisition"), json.loads(Path("/etc/quadfile-acquisition.json").read_bytes()))
