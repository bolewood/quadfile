"""Private acquisition snapshot shared by the isolated poll and its watchdog."""
import os
import tempfile
from datetime import datetime

MAX_AGE = 1800
MAX_EVENTS = 10_000
STATES = {"discovered", "review", "failed", "superseded", "duplicate", "unknown"}
LEGACY = {"checked_at", "documents", "held"}


def store(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
        tmp.write(data)
        tmp.flush()
        os.chmod(tmp.name, 0o640)
        staging = path.with_suffix(".next")
        staging.unlink(missing_ok=True)
        staging.hardlink_to(tmp.name)
        staging.replace(path)


def seconds(value):
    stamp = datetime.fromisoformat(value)
    if stamp.tzinfo is None:
        raise ValueError("timezone required")
    return stamp.timestamp()


def holds(events):
    """Direct events that need attention, and the routine subset."""
    held = [e for e in events if e["source_provenance"] == "school_direct"
            and e["state"] in ("review", "failed", "unknown")]
    return [e["event_id"] for e in held], [e["event_id"] for e in held if e["state"] == "review"]


def check_ledger(feed):
    events, docs = feed["events"], feed["documents"]
    ids = [e["event_id"] for e in events]
    if len(ids) > MAX_EVENTS or ids != sorted(set(ids)) or any(type(i) is not int or i <= 0 for i in ids):
        raise ValueError("invalid event ledger")
    if any(e["state"] not in STATES for e in events) or type(feed["remaining"]) is not int or feed["remaining"] < 0:
        raise ValueError("invalid event state")
    latest = {e["document_id"]: e["event_id"] for e in events if e["reason"] != "same_bytes"}
    current = {(e["event_id"], e["document_id"], e["source_sha256"]) for e in events
               if e["state"] == "discovered" and e["checked_at"] == feed["checked_at"]
               and latest.get(e["document_id"]) == e["event_id"]}
    if ((feed["held"], feed["reviews"]) != holds(events)
            or not {(d["event_id"], d["document_id"], d["source_sha256"]) for d in docs} <= current):
        raise ValueError("inconsistent event ledger")


def checked_reviews(feed, now):
    if not 0 <= now - seconds(feed["checked_at"]) <= MAX_AGE:
        raise ValueError("stale acquisition check")
    return snapshot_reviews(feed)


def snapshot_reviews(feed):
    """Validate shape at any age. Readers without the ledger reject its extra keys."""
    ledger = set(feed) == LEGACY | {"reviews", "events", "remaining"}
    if not ledger and set(feed) not in (LEGACY, LEGACY | {"reviews"}):
        raise ValueError("unknown acquisition snapshot")
    docs, held = feed["documents"], feed["held"]
    # Old exporters included operational failures in held. Only a positive
    # classification can turn an entry into a non-failing review.
    reviews = feed.get("reviews", [])
    for ids in (held, reviews):
        if (not isinstance(ids, list) or any(type(i) is not int or i <= 0 for i in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError("invalid acquisition IDs")
    if (not isinstance(docs, list) or len(docs) + len(held) > (MAX_EVENTS if ledger else 100)
            or not set(reviews).issubset(held)):
        raise ValueError("invalid acquisition snapshot")
    if any(not isinstance(row, dict) or not row.get("document_id") for row in docs):
        raise ValueError("invalid acquisition document")
    if "reviews" in feed:
        eligible = [row["event_id"] for row in docs]
        if (any(type(i) is not int or i <= 0 for i in eligible)
                or len(set(eligible + held)) != len(eligible + held)):
            raise ValueError("invalid eligible event")
    if ledger:
        check_ledger(feed)
    return sorted(reviews)
