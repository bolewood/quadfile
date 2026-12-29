"""Customer-side exchange. No database or publication access."""
import argparse
import json
import os
import pwd
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from jsonschema import ValidationError

from .feed import checked_reviews, store
from .formats import APPROVED, Review, identify
from .exchange import Filing, S3, create, decode, digest, encode, require

KIT = "22e20eeef8c88534f5b78679374636bcf0effdb48328c5e26cbcf6ded27a3fec"
DOCUMENT = "36fb29eaa9328eb29d5e865eb6d142fdd8ffe362a57ab953bd2a3ad032b42724"
SCHEMAS = {
    "request.schema.json": "3456d865800f1011ee67f716bb7fcaf583d0ca5845b7ddbc4fee9e234a91aab1",
    "result.schema.json": "39654f02ab8b5ed2b71176aeeadc96ed720ce8e34445e381e444dcf884d100ed",
}


def verify_schemas(fixture):
    for name, sha in SCHEMAS.items():
        require(digest((fixture / name).read_bytes()) == sha, "wrong schema")


def step(remote, state, fixture, doc, *, submit=None, check=False, recover=False):
    require(digest(doc.encode()) == DOCUMENT, "wrong synthetic ID")
    sums = (fixture / "SHA256SUMS").read_bytes()
    require(digest(sums) == KIT, "wrong fixture")
    hashes = {name: sha for sha, name in (line.split() for line in sums.decode().splitlines())}
    verify_schemas(fixture)
    f = Filing(state, remote, fixture, doc, expected=hashes)
    head = f.shared_revision()
    local = f.latest(f.requests)
    if check:
        # Rotation check. Never poll, acknowledge, withdraw or return a cached result.
        require(head in (1, 2, 3), "no synthetic request")
        body = remote.get(f"requests/{doc}/{head}.json")
        f.verify_bytes(f"{head}.request", body)
        return dict(state="checked", revision=head, request_sha256=digest(body))
    if recover:
        require(local == 2 and head == 3 and f.notices + "2.json" in remote.keys(f.notices),
                "expected older isolated snapshot and current withdrawal")
    if submit:
        require(submit in (1, 2) and head <= local <= submit, "unexpected prior request")
        if submit == 2:
            receipt = (state / "receipts" / doc / "1.json").read_bytes()
            require(decode(receipt)["disposition"] == "accepted"
                    and remote.get(f"receipts/{doc}/1.json") == receipt, "first receipt required")
        body = (fixture / f"{submit}.request").read_bytes()
        source = (fixture / "source.html").read_bytes()
        f.verify_bytes("source.html", source)
        source_state, request_state = f.issue(submit, body, source)
        require(remote.get(f"requests/{doc}/{submit}.json") == body, "readback failed")
        return dict(state="duplicate" if request_state == "identical" else "submitted",
                    revision=submit, source=source_state, request=request_state,
                    request_sha256=digest(body), source_sha256=digest(source))
    return poll_report(f, hashes["source.html"])


def poll_report(f, source_sha):
    state, remote, doc = f.local, f.remote, f.doc
    status, result = f.poll()
    rev = f.latest(f.requests)
    key = f"{doc}/{rev}.json"
    body = (f.requests / f"{rev}.json").read_bytes()
    f.verify_bytes(f"{rev}.request", body)
    report = dict(state=status, revision=rev, request_sha256=digest(body))
    if status == "suppressed":
        report["cache"] = "suppressed"
    if f.expected and rev == 3:
        notice = (state / "notices" / doc / "2.json").read_bytes()
        f.verify_bytes("2.notice", notice)
        require(result is None and remote.get("requests/" + key) == body, "withdrawal not confirmed")
        report["notice_sha256"] = digest(notice)
    receipt = state / "receipts" / key
    if receipt.exists():
        raw = receipt.read_bytes()
        require(remote.get("receipts/" + key) == raw and decode(raw)["disposition"] == status,
                "receipt readback failed")
        report.update(receipt_sha256=digest(raw), manifest_sha256=decode(raw)["manifest_sha256"])
        if status != "exception":
            original = (state / "sources" / source_sha).read_bytes()
            require(digest(original) == source_sha, "original mismatch")
            data = (state / "results" / key).read_bytes()
            f.verify_bytes(f"{rev}.result", data)
            report.update(result_sha256=digest(data), result=decode(data)["status"])
            report["retained_source_sha256" if status == "suppressed" else "source_sha256"] = digest(original)
    return report


def trial_step(remote, state, fixture, doc, action, pin):
    """One approved filing. Never infer a revision from the current head."""
    f = Filing(state, remote, fixture, doc)
    rev = pin["revision"]
    require(type(rev) is int and 1 <= rev <= 999999999, "invalid revision")
    key = f"requests/{doc}/{rev}.json"
    body = ((fixture if action == "submit" else state) / key).read_bytes()
    require(digest(body) == pin["request_sha256"], "wrong trial request")
    request = decode(body)
    sha = request["source_sha256"]
    require(request["action"] == "submit" and request["eligible"] is True
            and sha == pin["source_sha256"] and len(sha) == 64 and bytes.fromhex(sha).hex() == sha,
            "invalid submission")
    if action == "poll":
        latest = f.latest(f.requests)
        if latest > rev:
            require(decode((f.requests / f"{latest}.json").read_bytes())["action"] == "withdraw",
                    "unapproved head")
        return poll_report(f, sha)

    require(action == "submit", "invalid action")
    return submit(f, rev, body, fixture / "sources" / sha)


def submit(f, rev, body, source, *, acquisition=None):
    remote, state, doc = f.remote, f.local, f.doc
    key = f"requests/{doc}/{rev}.json"
    request = decode(body)
    sha = request["source_sha256"]
    require(not list(remote.keys(f.notices)), "hold submission")
    head = f.shared_revision()
    if head == rev:
        require(f.latest(f.requests) == rev and (state / key).read_bytes() == body
                and remote.get(key) == body, "conflicting submission")
        return dict(state="duplicate", revision=rev, request_sha256=digest(body))
    require(head == rev - 1 and not list(remote.keys(f"deliveries/{doc}/{rev}.json")),
            "unexpected exchange state")
    if head:
        prior = f"{doc}/{head}.json"
        old = decode((state / "requests" / prior).read_bytes())
        require(old["action"] == "submit" and all(old[k] == request[k] for k in
                ("institution_id", "institution", "edition")), "changed identity")
        receipt = (state / "receipts" / prior).read_bytes()
        previous = (state / "deliveries" / prior).read_bytes()
        manifest = decode(previous)
        require(decode(receipt) == dict(disposition="accepted", manifest_sha256=digest(previous))
                and remote.get("receipts/" + prior) == receipt
                and manifest["result_sha256"] == request["supersedes"]["sha256"]
                and manifest["source_sha256"] != sha,
                "expected changed source and accepted predecessor")
    else:
        require("supersedes" not in request, "missing predecessor")
    require(0 < source.stat().st_size <= 64 * 1024 * 1024, "invalid source length")
    original = source.read_bytes()
    require(digest(original) == sha, "source mismatch")
    if acquisition is not None:
        create(state / "acquisitions" / doc / f"{rev}.json", encode(acquisition))
    f.issue(rev, body, original)
    require(remote.get(key) == body, "request mismatch")
    return dict(state="submitted", revision=rev, source_sha256=sha, request_sha256=digest(body))


def trial(remote, state, fixture, action, approved_sha):
    verify_schemas(fixture)
    raw = (fixture / "roster.json").read_bytes()
    require(digest(raw) == approved_sha, "unapproved roster")
    roster = decode(raw)
    require(isinstance(roster, dict) and 0 < len(roster) <= 20, "invalid roster")
    require(len({pin["source_sha256"] for pin in roster.values()}) == len(roster), "duplicate source")
    for doc, pin in roster.items():
        try:
            result = trial_step(remote, state, fixture, doc, action, pin)
            yield dict(result, document_id=doc)
        except Exception as exc:
            # One malformed filing must not prevent checking other withdrawals.
            yield dict(state="failed", error=type(exc).__name__, document_sha256=digest(doc.encode()))


def outcome(report):
    """The recorded state of one issued filing. A failed check establishes nothing."""
    state = report["state"]
    if state == "accepted":
        return {"delivered": "accepted", "partial": "partial"}.get(report.get("result"), "unknown")
    # Exception receipts include untrusted or mismatched manifests. Never
    # infer a routine review from a field on a delivery that did not verify.
    if state == "exception":
        return "failed"
    return {"pending": "submitted", "suppressed": "withdrawn"}.get(state, "unknown")


def prepare(f, row, history, state, acquisition, interrupted, live):
    """Check one acquisition row. Return its revision and request, or None if already handled."""
    doc, sha = row["document_id"], row["source_sha256"]
    require(len(sha) == 64 and bytes.fromhex(sha).hex() == sha, "invalid source digest")
    head = f.latest(f.requests) - int(interrupted)
    rev = head + 1
    record = state / "acquisitions" / doc / f"{rev}.json"
    if sha in history["digests"] or (not record.exists() and (state / "sources" / sha).exists()):
        return None
    require(row["private_processing"] is True and row["source_provenance"] == "school_direct"
            and urlsplit(row["source_url"]).netloc in history["origins"].get(row["school_id"], [])
            and doc not in history["holds"] and sha not in history["holds"]
            and row["participation_status"] == "published" and row["source_url"].startswith("https://")
            and row["canonical_year"] == row["cds_year"] != "unknown"
            and row["source_sha256"] == row["artifact_sha256"]
            and not any(row[k] for k in ("removed_at", "source_gone_at", "data_quality_flag",
                                         "sub_institutional")), "acquisition hold")
    require(not live or row["source_format"] in APPROVED, "unapproved format")
    request = dict(action="submit", eligible=True, institution_id=row["school_id"],
                   institution=row["school_name"], edition=row["canonical_year"],
                   format=row["source_format"], source_sha256=sha)
    f.validators["request"](request)
    if head:
        require(row["substantive_change"] is True
                and history["revisions"].get(doc, {}).get(sha) == row["previous_result_sha256"],
                "unverified change")
        request["supersedes"] = dict(sha256=row["previous_result_sha256"], reason="substantive revision")
    else:
        require(doc not in history["ids"] and row["previous_result_sha256"] is None
                and [row["school_id"], row["canonical_year"]] not in history["filings"],
                "unresolved predecessor")
    if not record.exists() and len(list((state / "acquisitions").glob("*/*.json"))) >= 15:
        return None
    body = encode(request)
    if interrupted:
        require((f.requests / f"{rev}.json").read_bytes() == body, "interrupted request changed")
    source = (acquisition / "sources" / sha).read_bytes()
    require(identify(source, expected=row["source_format"]) == row["source_format"], "wrong format")
    return rev, body


def ordinary(remote, state, fixture, acquisition, *, producer_home=None, enabled=False):
    """Single writer. Poll *all* issued heads before taking one fresh acquisition."""
    verify_schemas(fixture)
    blocked = False
    interrupted = set()
    stamp, filings = datetime.now(timezone.utc), {}

    def save():
        nonlocal stamp
        state.mkdir(parents=True, exist_ok=True, mode=0o700)
        store(state / "status.json", encode(dict(checked_at=stamp.isoformat(), filings=filings)))
        stamp += timedelta(microseconds=1)  # A second save must order after the first without looking fresher.

    for folder in sorted((state / "requests").glob("*")):
        doc = folder.name
        try:
            f = Filing(state, remote, fixture, doc)
            rev = f.latest(folder)
            request = decode((folder / f"{rev}.json").read_bytes())
            if request["action"] == "withdraw":
                request = decode((folder / f"{rev-1}.json").read_bytes())
            elif (state / "acquisitions" / doc / f"{rev}.json").exists() and f.shared_revision() == rev - 1:
                f.check_notices()
                interrupted.add(doc)
                filings[doc] = dict(revision=rev, state="discovered")
                continue
            result = poll_report(f, request["source_sha256"])
            require(result["state"] in ("accepted", "suppressed", "pending", "exception"), "unknown poll result")
            filings[doc] = dict(revision=result["revision"], state=outcome(result))
        except Exception as exc:
            result = dict(state="failed", error=type(exc).__name__)
        blocked |= result["state"] in ("failed", "exception", "pending")
        yield dict(result, document_id=doc)
    save()
    if blocked or not enabled:
        return

    # A private, read-only snapshot from the protected acquisition job.
    current = acquisition / "current.json"
    if producer_home is not None:
        for path in (acquisition, current, acquisition / "sources"):
            account = pwd.getpwuid(path.stat().st_uid)
            require(not path.is_symlink() and not path.stat().st_mode & 0o022
                    and account.pw_name == producer_home.name and account.pw_dir == str(producer_home),
                    "untrusted acquisition")
    feed = decode(current.read_bytes())
    reviews = checked_reviews(feed, datetime.now(timezone.utc).timestamp())
    require(producer_home is None or "events" in feed, "acquisition predates content checks")
    if reviews:
        yield dict(state="review", count=len(reviews))
    failures = len(feed["held"]) - len(reviews)
    if failures:
        yield dict(state="failed", error="AcquisitionCheck", count=failures)
    # A staged request that never left is safe to keep back while its source is under review.
    latest = {e["document_id"]: e for e in feed.get("events", []) if e["reason"] != "same_bytes"}
    interrupted -= {doc for doc in interrupted if latest.get(doc, {}).get("event_id") in reviews}
    require(len(interrupted) <= 1, "reconcile interrupted requests")
    history = decode((fixture / "history.json").read_bytes())
    failure = None
    for row in feed["documents"]:
        doc = row["document_id"]
        if interrupted and doc not in interrupted:
            continue
        f = rev = None
        try:
            f = Filing(state, remote, fixture, doc)
            ready = prepare(f, row, history, state, acquisition, doc in interrupted, producer_home is not None)
            if ready is None:
                continue
            rev, body = ready
            report = submit(f, rev, body, acquisition / "sources" / row["source_sha256"], acquisition=row)
        except (ValueError, KeyError, TypeError, AttributeError, FileNotFoundError, ValidationError, Review) as exc:
            # Once a request is staged, stop. Otherwise nothing left this host and other filings can proceed.
            if doc in interrupted or (rev and (f.requests / f"{rev}.json").exists()):
                raise
            failure = failure or exc
            yield dict(state="failed", error=type(exc).__name__, document_id=doc)
            continue
        filings[doc] = dict(revision=rev, state="submitted")
        save()
        yield dict(report, document_id=doc)
        return
    if failure:
        raise failure
    for doc in interrupted:
        event = latest.get(doc)
        require(event and event["state"] == "discovered" and event["checked_at"] != feed["checked_at"] and feed["remaining"],
                "interrupted acquisition missing")


def report_exit(reports):
    failed = False
    for report in reports:
        print(json.dumps(dict(utc=datetime.now(timezone.utc).isoformat(), **report)), flush=True)
        failed |= report["state"] not in ("accepted", "pending", "suppressed", "checked",
                                          "submitted", "duplicate", "review")
    return int(failed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--submit", type=int, choices=(1, 2))
    modes.add_argument("--check", action="store_true")
    modes.add_argument("--recover", action="store_true")
    modes.add_argument("--ordinary", action="store_true")
    modes.add_argument("--trial", choices=("submit", "poll"))
    args = parser.parse_args()
    try:
        root = Path("/var/lib/quadfile-exchange")
        require(pwd.getpwuid(os.getuid()).pw_name == root.name == root.owner(), "wrong identity")
        import boto3
        client = boto3.Session(profile_name="default", region_name="us-east-1").client("s3")
        store = S3(client, os.environ["QUADFILE_EXCHANGE_BUCKET"], "")
        action = vars(args).pop("trial")
        if vars(args).pop("ordinary"):
            reports = ordinary(store, root / "trial", Path("/etc/quadfile-exchange/trial"),
                               Path("/run/quadfile-acquisition"), producer_home=Path("/var/lib/quadfile-watchdog"),
                               enabled=os.getenv("QUADFILE_INTAKE_ENABLED") == "1")
        elif action:
            reports = trial(store, root / "trial", Path("/etc/quadfile-exchange/trial"), action,
                            os.environ["QUADFILE_ROSTER_SHA256"])
        else:
            doc = os.environ["QUADFILE_EXCHANGE_ID"]
            report = step(store, root / ("recovery" if args.recover else "active"),
                          Path("/etc/quadfile-exchange/fixture"), doc, **vars(args))
            reports = [dict(report, document_id=doc)]
        return report_exit(reports)
    except Exception as exc:
        print(json.dumps(dict(utc=datetime.now(timezone.utc).isoformat(), state="failed", error=type(exc).__name__)))
        return 1


if __name__ == "__main__":
    sys.exit(main())
