"""One customer-side commissioning step. No database or publication access."""
import argparse
import json
import os
import pwd
import sys
from datetime import datetime, timezone
from pathlib import Path

from .exchange import Filing, S3, decode, digest, require

KIT = "22e20eeef8c88534f5b78679374636bcf0effdb48328c5e26cbcf6ded27a3fec"
DOCUMENT = "36fb29eaa9328eb29d5e865eb6d142fdd8ffe362a57ab953bd2a3ad032b42724"
SCHEMAS = {
    "request.schema.json": "3456d865800f1011ee67f716bb7fcaf583d0ca5845b7ddbc4fee9e234a91aab1",
    "result.schema.json": "39654f02ab8b5ed2b71176aeeadc96ed720ce8e34445e381e444dcf884d100ed",
}
TRIAL_ID = "60c6da7df62d3fe7f162b2710d2f1c9835ea8484c35c80a14ed03445545e0194"
TRIAL_REQUEST = "14748c4d0329a0013df0926c5683ea119de1da7733579a5afb2a30677d10dab5"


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


def trial_step(remote, state, fixture, doc, action):
    """One operator-authorized PDF. No queue, automatic submit or paid retry."""
    require(digest(doc.encode()) == TRIAL_ID, "wrong trial ID")
    verify_schemas(fixture)
    f = Filing(state, remote, fixture, doc)
    request = fixture / "1.request" if action == "submit" else f.requests / "1.json"
    body = request.read_bytes()
    require(digest(body) == TRIAL_REQUEST, "wrong trial request")
    if action == "submit":
        require(not f.shared_revision() and not list(remote.keys(f.notices))
                and not list(remote.keys(f"deliveries/{doc}/1.json")), "prior exchange state")
        source = (fixture / "source.pdf").read_bytes()
        require(0 < len(source) <= 64 * 1024 * 1024, "invalid source length")
        f.issue(1, body, source)
        require(remote.get(f"requests/{doc}/1.json") == body, "request mismatch")
        return dict(state="submitted", revision=1, source_sha256=digest(source), request_sha256=digest(body))

    require(action == "poll", "invalid trial action")
    return poll_report(f, decode(body)["source_sha256"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--submit", type=int, choices=(1, 2))
    modes.add_argument("--check", action="store_true")
    modes.add_argument("--recover", action="store_true")
    modes.add_argument("--trial", choices=("submit", "poll"))
    args = parser.parse_args()
    try:
        root = Path("/var/lib/quadfile-exchange")
        require(pwd.getpwuid(os.getuid()).pw_name == root.name == root.owner(), "wrong identity")
        import boto3
        client = boto3.Session(profile_name="default", region_name="us-east-1").client("s3")
        store = S3(client, os.environ["QUADFILE_EXCHANGE_BUCKET"], "")
        doc = os.environ["QUADFILE_EXCHANGE_ID"]
        trial = vars(args).pop("trial")
        if trial:
            report = trial_step(store, root / "trial", Path("/etc/quadfile-exchange/trial"), doc, trial)
        else:
            report = step(store, root / ("recovery" if args.recover else "active"),
                          Path("/etc/quadfile-exchange/fixture"), doc, **vars(args))
        report["document_id"] = doc
    except Exception as exc:
        # Do not log payloads, provider diagnostics or local environment values.
        report = dict(state="failed", error=type(exc).__name__)
    print(json.dumps(dict(utc=datetime.now(timezone.utc).isoformat(), **report)))
    return int(report["state"] in ("failed", "exception"))


if __name__ == "__main__":
    sys.exit(main())
