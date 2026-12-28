"""Read-only status of every archive event. Local files only. Transport state, never publication."""
import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from .exchange import decode, require
from .feed import MAX_AGE, STATES, seconds, snapshot_reviews

REPORTED = STATES | {"submitted", "accepted", "partial", "withdrawn"}


def resolve(event, requests, noticed, filings, sources, reserved, fresh, polled):
    """One event's state and issued revision. The first rule that applies wins."""
    doc, sha, state = event["document_id"], event["source_sha256"], event["state"]
    revisions = requests.get(doc, {})
    issued = max((n for n, r in revisions.items() if r["action"] == "submit" and r["source_sha256"] == sha), default=None)
    head = max(revisions, default=None)
    if issued and (doc in noticed or revisions[head]["action"] == "withdraw"):
        return "withdrawn", issued
    if not fresh:
        return "unknown", issued
    if state in ("superseded", "unknown") or event["reason"] == "same_bytes":
        return state, issued
    if state == "review" and event["reason"] != "predecessor":
        return state, issued
    if issued and issued == head:
        filing = filings.get(doc, {})
        return (filing["state"] if polled and filing.get("revision") == head else "unknown"), issued
    if state == "discovered" and sha in sources and (doc, sha) not in reserved:
        return "duplicate", issued
    return state, issued


def evidence(state, acquisition, now=None):
    """Private detail. Raise rather than return a partial account."""
    state, now = Path(state), time.time() if now is None else now
    feed = decode((Path(acquisition) / "current.json").read_bytes())
    snapshot_reviews(feed)
    require("events" in feed, "snapshot has no event ledger")
    status = decode((state / "status.json").read_bytes())
    acquired, polled_at = (datetime.fromisoformat(s["checked_at"]).astimezone(timezone.utc) for s in (feed, status))
    require(max(seconds(feed["checked_at"]), seconds(status["checked_at"])) <= now, "future check")
    requests = {}
    for path in (state / "requests").glob("*/*.json"):
        requests.setdefault(path.parent.name, {})[int(path.stem)] = decode(path.read_bytes())
    noticed = {p.parent.name for p in (state / "notices").glob("*/*.json")}
    sources = {p.name for p in (state / "sources").glob("*")}
    reserved = {(p.parent.name, decode(p.read_bytes())["source_sha256"])
                for p in (state / "acquisitions").glob("*/*.json")}
    polled = now - seconds(status["checked_at"]) <= MAX_AGE
    rows = []
    for event in feed["events"]:
        fresh = 0 <= now - seconds(event["checked_at"] or feed["checked_at"]) <= MAX_AGE
        result, revision = resolve(event, requests, noticed, status["filings"], sources, reserved, fresh, polled)
        require(result in REPORTED, "unknown filing state")
        rows.append(dict(event_id=event["event_id"], state=result, revision=revision, reason=event["reason"],
                         event_checked_at=event["checked_at"], **{k: event[k] for k in (
                             "document_id", "source_sha256", "event_type", "source_provenance")}))
    return dict(checked_at=min(acquired, polled_at).isoformat(), acquired_at=acquired.isoformat(),
                polled_at=polled_at.isoformat(), rows=rows)


def progress(state, acquisition, now=None):
    """Local summary. Event IDs stay private."""
    detail = evidence(state, acquisition, now)
    return dict(checked_at=detail["checked_at"], rows=[dict(event_id=r["event_id"], state=r["state"]) for r in detail["rows"]])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", required=True)
    parser.add_argument("--acquisition", required=True)
    parser.add_argument("--evidence", action="store_true", help="private detail, never for the bridge")
    args = parser.parse_args()
    try:
        print(json.dumps((evidence if args.evidence else progress)(args.state, args.acquisition)))
    except Exception as exc:
        print(json.dumps(dict(state="failed", error=type(exc).__name__)))
        return 1


if __name__ == "__main__":
    sys.exit(main())
