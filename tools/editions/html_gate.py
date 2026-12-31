"""Archive half of the single-HTML gate. No exchange credentials or transcription."""

import argparse
import hmac
from collections import Counter
from tools.editions.html_auth import health, utc, verified
import os
import json
import re
import stat
import sys
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

from tools.common.site import PROJECT_ORIGIN
from tools.editions.exchange import decode, digest, require
from tools.ops.pipeline_watchdog import NoRedirect

LIMIT = 4_000_000  # Static evidence limit, not the archive's retention limit.
PUBLIC = dict(use="public", training=False, logging=False, retention="safety")


def wire(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                       allow_nan=False) + "\n").encode()


class Archive:
    """Narrow decision interface. No database, object or manual upload credential."""
    def __init__(self, gateway, token):
        import base64
        claims = decode(base64.urlsafe_b64decode(gateway.split(".")[1] + "==="))
        require(claims["role"] == "anon" and re.fullmatch("[a-f0-9]{64}", token), "wrong credential")
        self.headers = {"Authorization": "Bearer " + gateway, "User-Agent": "quadfile-pipeline/admission",
                        "Content-Type": "application/json"}
        self._secret = bytes.fromhex(token)
        self._tick = 0

    def work(self, action, key=None, **payload):
        # Single sequential client. The database enforces freshness and a durable replay floor.
        self._tick = max(self._tick + 1, time.time_ns() // 1000)
        data = wire(dict(p_action=action, p_id=key, p_payload=payload, p_tick=self._tick))
        require(len(data) <= 4096, "oversize operation")
        proof = hmac.digest(self._secret, b"quadfile/HTML/admission/v1/archive-upload\n" + data, "sha256")
        request = urllib.request.Request(PROJECT_ORIGIN + "/functions/v1/archive-upload", data=data,
                                         headers={**self.headers, "x-html-admission": proof.hex()})
        with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect).open(
                request, timeout=65) as response:
            data = response.read(1048577)
            require(response.status == 200 and len(data) <= 1048576, "archive request failed")
            return decode(data)


def directory():
    """Use the same release-pinned identity sources as the archive."""
    import yaml
    root = Path(__file__).resolve().parents[1] / "finder"
    schools = yaml.safe_load((root / "schools.yaml").read_bytes())["schools"]
    overrides = yaml.safe_load((root / "school_overrides.yaml").read_bytes())["overrides"]
    auth = {s["school_id"] for s in overrides
            if s.get("hosting_override", {}).get("auth_required", "none") != "none" or s.get("campus_tokens")}
    index = {s["id"]: s for s in schools}
    counts = Counter(row["id"] for row in schools)
    domains = Counter(str(row.get("domain")).lower() for row in schools)
    # A child domain may belong to another institution, even an inactive one.
    return {s: dict(row, child_domains={d for d in domains if d.endswith("." + str(row.get("domain")).lower())})
            for s, row in index.items()
            if counts[s] == 1 and domains[str(row.get("domain")).lower()] == 1
            and s not in auth and row.get("scrape_policy") == "active"}


def packet(blocks, deadline):
    require(len(wire(blocks)) - 1 <= 100_000, "blocks too large")
    return wire(dict(version=1, operation="classify", expires_at=deadline, policy=PUBLIC, blocks=blocks))


def eligible(row, schools, blocks):
    """The public-use rule does not override a notice or ambiguous identity."""
    sid, year, url = row["school_id"], row["cds_year"], row["source_url"]
    school = schools.get(sid)
    if not school or not school.get("domain") or row["school_name"] != school["name"]:
        return False
    # Reject ambiguous spellings before urlsplit can normalize away a notice.
    if not re.fullmatch(r"https://[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:/[a-zA-Z0-9._~/+-]*)?", url):
        return False
    parsed = urlsplit(url)
    if "//" in parsed.path or set(parsed.path.split("/")) & {".", ".."}:
        return False
    host = parsed.hostname
    if (row["source_provenance"] != "school_direct" or not host or parsed.scheme != "https"
            or parsed.netloc.lower() != host or parsed.query or parsed.fragment
            or not ("." + host).endswith("." + school["domain"].lower())
            or not re.fullmatch(r"[a-z0-9-]+", sid)
            or (row["ipeds_id"] and str(school.get("ipeds_id")) != row["ipeds_id"])
            or not re.fullmatch(r"20[0-9]{2}-[0-9]{2}", year)
            or (int(year[:4])+1) % 100 != int(year[-2:])):
        return False
    labels = host.split(".")
    suffixes = {".".join(labels[i:]) for i in range(len(labels))}
    if suffixes.intersection(school.get("child_domains", ())):
        return False
    keys = (sid, f"{sid}/{year}", url, *suffixes, row["sha256"])
    return not {x.casefold() for x in keys}.intersection(x.strip().casefold() for x in blocks)


def checked(reply):
    require(reply["ok"] is True, "admission refused")
    return reply


def process(archive, relay, row, permitted, healthy, rules, clock=time.time):
    """One immutable candidate. Private evidence is read only after checking access."""
    from . import html_verdict

    key, prior = row["id"], row["request_key"]

    def hold(reason, cancel=False):
        params = {"request_key": prior} if prior else {}
        result = checked(archive.work("decide", key, disposition="reject" if reason == "negative" else "hold",
                                      reason=reason, **params))
        if cancel and prior:
            relay(None, cancel=prior)
        require(not result.get("cleanup_path"), "inspect reserved object")
        return reason

    if row["conflicts"] or not permitted(row):
        return hold("access", True)
    if not 0 < row["byte_count"] <= LIMIT:
        return hold("oversize", True)
    chunks = row["chunk_count"]
    require(chunks == (row["byte_count"] + 262143) // 262144, "invalid length")
    data = bytearray()
    for i in range(chunks):
        part = archive.work("bytes", key, index=i)
        if part.get("code") in ("restricted", "not_fileable", "competing_candidate"):
            if prior:
                relay(None, cancel=prior)
            require(not part.get("cleanup_path"), "inspect reserved object")
            return "restricted"
        checked(part)
        require(part["total"] == chunks and part["index"] == i, "invalid chunk")
        data.extend(bytes.fromhex(part["hex"]))
    body = bytes(data)
    require(len(body) == row["byte_count"] and digest(body) == row["sha256"], "invalid original")

    now = int(clock())
    recovering = row["state"] in ("approved", "authorized")
    if (recovering and not prior) or (prior and row["expires_at"] <= now + 90):
        return hold("expired", True)
    deadline = row["expires_at"] if prior else now + 3500
    try:
        blocks = html_verdict.prepare(body)
        request = packet(blocks, deadline)
    except ValueError:
        return hold("unsafe", True)
    binding = digest(request)
    if prior and prior != binding and row["expires_at"] > now:
        return hold("changed", True)
    if not permitted(row):
        return hold("access", True)
    healthy()
    if not recovering:
        bound = checked(archive.work("bind", key, request_key=binding, expires_at=deadline))
        require(bound["request_key"] == binding, "wrong reservation")
    prior = binding
    if not permitted(row):
        return hold("access", True)
    require(clock() < deadline, "expired request")
    reply = relay(request)
    if reply is None:
        return "awaiting"
    healthy()
    decision = html_verdict.decide(verified(reply, "result", rules), binding, blocks, row["school_name"], row["cds_year"])
    if clock() + 90 >= deadline:
        return hold("expired", True)
    if not permitted(row):
        return hold("access", True)
    if decision != "supported":
        return hold(decision)
    # Local checks are necessary but never replace a fresh database authorization.
    if row["state"] != "authorized":
        checked(archive.work("decide", key, request_key=binding, disposition="approve",
                             reason="matched", evidence_sha256=digest(reply), rights_clear=True,
                             notice_clear=True, hold_clear=True))
    healthy()
    if clock() + 90 >= deadline:
        return hold("expired", True)
    if not permitted(row):
        return hold("access", True)
    result = checked(archive.work("publish", key, request_key=binding, stored_sha256=digest(body)))
    require(result["state"] == "filed", "unconfirmed commit")
    return "filed"


class RetentionAlarm(ValueError):
    """Only fixed public-safe reasons are sent to the local operator."""


def measure(archive):
    # The handler measures its own disk. The decision client can neither
    # supply the reading nor change the owner's limits, even on an idle pass.
    measured = archive.work("measure")
    if not isinstance(measured, dict) or set(measured) != {"ok"} or measured["ok"] is not True:
        raise RetentionAlarm("unconfirmed private headroom")


def capacity(report, started=None):
    """Could one more file of the configured maximum be kept? "ready", "insufficient" or "unknown". Reports only.

    new_file_fault asks about min(file_bytes, room left), so its null proves nothing unless the whole maximum fits.
    """
    try:
        now, observed = time.time(), utc(report["now"]).timestamp()
        # Bound elapsed time on the producer clock too, including the status round trip.
        elapsed = 0 if started is None else time.monotonic() - started
        if not 0 <= elapsed < 30 or abs(observed - now) >= 30:
            return "unknown"
        storage, counts = report["storage"], report["counts"]
        files, file_bytes, fault = storage["files"], storage["file_bytes"], storage["new_file_fault"]
        total, retained = report["capacity_bytes"], report["retained_bytes"]
        if (set(counts) != {"receiving", "ready", "approved", "authorized", "held", "rejected", "filed"}
                or any(type(n) is not int or n < 0 for n in (files, file_bytes, total, retained, *counts.values()))):
            return "unknown"
        # Room is reserved in whole 256 KiB chunks, and the reservation must fit both limits.
        needed = (file_bytes + 262143) // 262144 * 262144
        # These are kept facts that no new disk reading changes.
        if not 0 < needed <= min(file_bytes, total - retained) or sum(counts.values()) >= files:
            return "insufficient"
        if fault in ("no_allowance", "files_full", "file_too_large", "space_full"):
            return "insufficient"
        # The disk part needs a reading that is still good.
        if (report["storage_ok"] is not True or storage["fault"] is not None
                or utc(storage["expires_at"]).timestamp() <= max(observed + elapsed, now)):
            return "unknown"
    except (AttributeError, KeyError, TypeError, ValueError):
        return "unknown"
    if fault == "headroom_low":
        return "insufficient"
    return "ready" if fault is None else "unknown"


def cycle(archive, relay, allowed, rules):
    def status():
        report = checked(archive.work("status"))
        require(report["state"] == "active" and report["activated_at"] == rules["activation"]
                and abs(utc(report["now"]).timestamp() - time.time()) < 30, "gate or clock mismatch")
        if report["storage_ok"] is not True:
            raise RetentionAlarm("unconfirmed private headroom")
        return report

    def healthy():
        raw = relay(None, health=True)
        health(raw, rules, time.time())
        return raw

    measure(archive)
    start = status()
    healthy()
    counts = Counter()
    for item in checked(archive.work("list", limit=20))["items"]:
        # With a possible uncommitted upload, recover only that exact approval.
        if start["cleanup_count"] and not item["cleanup_path"]:
            continue
        try:
            counts[process(archive, relay, item, allowed, healthy, rules)] += 1
        except Exception:
            counts["failure"] += 1
            break
    started = time.monotonic()
    summary = status()
    require(start["state_changed_at"] == summary["state_changed_at"], "gate changed")
    print(json.dumps(dict(checked=counts, current=summary["counts"],
                          retained_bytes=summary["retained_bytes"], activated_at=rules["activation"])))
    require(not counts["failure"] and not summary["cleanup_count"], "unconfirmed HTML work")
    # A quota alarm cannot strand an original already safely retained.
    for field in ("oldest_due_at", "oldest_receiving_at", "oldest_ready_at"):
        if summary[field]:
            if time.time() - utc(summary[field]).timestamp() >= 7200:
                raise RetentionAlarm("stalled HTML admission")
    room = capacity(summary, started)
    if room == "insufficient":
        raise RetentionAlarm("retained storage high: a maximum file cannot fit")
    if room != "ready":
        raise RetentionAlarm("maximum file capacity unknown")
    if summary["retained_bytes"] * 5 >= summary["capacity_bytes"] * 4:
        raise RetentionAlarm("retained storage high")
    signed = healthy()
    # The final relay read can outlast the lease or the status freshness window.
    if capacity(summary, started) != "ready":
        raise RetentionAlarm("maximum file capacity unknown")
    return signed


def root_policy(path):
    parent = path.parent.stat()
    require(parent.st_uid == 0 and not parent.st_mode & 0o022, "unsafe policy directory")
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o027,
            "unsafe rules file")
    rules = decode(path.read_bytes())
    require(set(rules) == {"activation", "blocked", "enabled", "release", "archive_uid", "public_key"}
            and type(rules["archive_uid"]) is int and rules["archive_uid"] == os.geteuid()
            and isinstance(rules["blocked"], list)
            and all(isinstance(x, str) and x.strip() and x.strip() == x for x in rules["blocked"])
            and type(rules["enabled"]) is bool, "invalid rules")
    return rules


def main():
    import pwd
    from .html_relay import EXCHANGE_HOME, connect_archive
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["status", "measure", "process"])
    parser.add_argument("--policy", type=Path)
    parser.add_argument("--heartbeat", type=Path)
    parser.add_argument("--socket", type=Path)
    opts = parser.parse_args()
    require(not any(k.startswith(("AWS_", "OPENROUTER_", "QUADFILE_EXCHANGE_", "SUPABASE_", "DATABASE_", "PG", "POSTGRES")) for k in os.environ),
            "unexpected exchange or billing environment")
    peer = pwd.getpwnam(EXCHANGE_HOME.name).pw_uid
    require(os.getuid() not in (0, peer), "isolate archive")
    archive = Archive(os.environ["QUADFILE_PUBLIC_JWT"], os.environ["QUADFILE_GATE_PROOF_KEY"])
    if opts.mode == "measure":
        measure(archive)
        return
    if opts.mode == "status":
        print(json.dumps(checked(archive.work("status"))))
        return
    require(opts.socket and opts.heartbeat and opts.policy, "isolate archive")
    directory_info = opts.heartbeat.parent.lstat()
    require(stat.S_ISDIR(directory_info.st_mode) and directory_info.st_uid == os.geteuid()
            and not directory_info.st_mode & 0o027
            and not opts.socket.parent.samefile(opts.heartbeat.parent), "unsafe status directory")
    rules = root_policy(opts.policy)
    require(rules["enabled"], "not enabled")
    schools = directory()

    def allowed(row):
        # A changed restriction file invalidates in-flight checks as well.
        require(root_policy(opts.policy) == rules, "policy changed")
        return eligible(row, schools, rules["blocked"])

    with connect_archive(opts.socket, peer) as relay:
        ok = cycle(archive, relay, allowed, rules)
        require(root_policy(opts.policy) == rules, "rules changed")
        import tempfile
        with tempfile.NamedTemporaryFile(dir=opts.heartbeat.parent, delete=False) as f:
            f.write(ok)
            os.fchmod(f.fileno(), 0o640)
        os.replace(f.name, opts.heartbeat)


if __name__ == "__main__":
    try:
        main()
    except RetentionAlarm as exc:
        sys.exit(f"HTML admission alarm: {exc}")
    except Exception as exc:
        sys.exit(f"HTML admission stopped ({type(exc).__name__}). Inspect private status.")
