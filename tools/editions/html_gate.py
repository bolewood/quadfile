"""Archive half of the single-HTML gate. No exchange credentials or transcription."""

import argparse
import base64
import contextlib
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
RECOVERIES = 4  # interrupted originals tried per pass
SETTLE = 600  # seconds a writer has to finish before its file counts as interrupted
STATES = frozenset(("receiving", "ready", "approved", "authorized", "held", "rejected", "filed"))
PUBLIC = dict(use="public", training=False, logging=False, retention="safety")
# Refusals for which the database has just held the file.
RESTRICTED = ("restricted", "not_fileable", "competing_candidate", "reservation_missing")


def wire(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                       allow_nan=False) + "\n").encode()


class Archive:
    """Narrow decision interface. No database, object or manual upload credential."""
    def __init__(self, gateway, token):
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
            # Only an original, as base64, may exceed the usual reply.
            cap = 4 * ((LIMIT + 2) // 3) + 1024 if action == "bytes" else 1048576
            data = response.read(cap + 1)
            require(response.status == 200 and len(data) <= cap, "archive request failed")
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

    def restricted(reply):
        if reply.get("code") not in RESTRICTED:
            return False
        if prior:
            relay(None, cancel=prior)
        require(not reply.get("cleanup_path"), "inspect reserved object")
        return True

    if row["conflicts"] or not permitted(row):
        return hold("access", True)
    if not 0 < row["byte_count"] <= LIMIT:
        return hold("oversize", True)
    if prior and row["state"] in ("ready", "held") and row["expires_at"] > int(clock()) + 90:
        # An exact repeat reserves nothing new. It rechecks every restriction and moves the item back.
        bound = archive.work("bind", key, request_key=prior, expires_at=row["expires_at"], if_bound=True)
        if restricted(bound):
            return "restricted"
        require(checked(bound)["request_key"] == prior, "wrong reservation")
        if not permitted(row):
            return hold("access", True)
        healthy()
        # The hint can only defer work. A result must take the full path below.
        if relay(None, waiting=prior):
            if not permitted(row):
                return hold("access", True)
            if clock() + 90 >= row["expires_at"]:
                return hold("expired", True)
            return "awaiting"
    reply = archive.work("bytes", key)
    if restricted(reply):
        return "restricted"
    body = base64.b64decode(checked(reply)["base64"], validate=True)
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
        bound = archive.work("bind", key, request_key=binding, expires_at=deadline,
                             **({"if_bound": True} if prior else {}))
        if restricted(bound):
            return "restricted"
        require(checked(bound)["request_key"] == binding, "wrong reservation")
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


def recover(archive, healthy, counts, clock=time.time):
    """Confirm originals whose private write was interrupted. Nothing is fetched again, filed or replaced."""
    # The database lists the least recently tried first, so a lasting failure cannot starve the rest.
    items = checked(archive.work("list", state="receiving", limit=20))["items"]
    settled = [i for i in items if clock() - utc(i["first_seen_at"]).timestamp() >= SETTLE]
    for item in settled[:RECOVERIES]:
        # Keeps the one relay connection from idling out. The last health check still decides the pass.
        with contextlib.suppress(Exception):
            healthy()
        try:
            reply = archive.work("recover", item["id"])
            # A file that may not be read, or was just finished, is not a failed recovery. Age still reports it.
            if reply.get("code") not in ("restricted", "not_fileable", "competing_candidate", "wrong_state"):
                require(set(reply) == {"ok"} and reply["ok"] is True, "unconfirmed recovery")
                counts["recovered"] += 1
        except Exception:
            counts["unrecovered"] += 1


def require_known(report):
    """An archive that cannot say what it still holds is not healthy, even with nothing to do."""
    try:
        states = report["counts"]
        numbers = (report["blocked_receiving"], report["retained_bytes"], report["stalled_count"], report["cleanup_count"], *states.values())
        if (set(states) == STATES and all(type(n) is int and n >= 0 for n in numbers)
                and report["blocked_receiving"] <= states["receiving"]):
            return
    except (AttributeError, KeyError, TypeError):
        pass
    raise RetentionAlarm("retained state unknown")


def cycle(archive, relay, allowed, rules):
    def status():
        report = checked(archive.work("status"))
        require(report["state"] == "active" and report["activated_at"] == rules["activation"]
                and abs(utc(report["now"]).timestamp() - time.time()) < 30, "gate or clock mismatch")
        return report

    def healthy():
        raw = relay(None, health=True)
        health(raw, rules, time.time())
        return raw

    start = status()
    healthy()
    counts = Counter()
    # An interrupted publish can sit behind a whole page of earlier arrivals.
    # A potentially exposed path alone (e.g. a pre-switch upload) is no approval.
    query = {"state": "authorized"} if start["cleanup_count"] else {}
    for item in checked(archive.work("list", limit=20, **query))["items"]:
        if (start["cleanup_count"] or item["cleanup_path"]) and not (
                item["state"] == "authorized" and item["cleanup_path"]):
            continue
        try:
            counts[process(archive, relay, item, allowed, healthy, rules)] += 1
        except Exception:
            counts["failure"] += 1
            break
    try:
        recover(archive, healthy, counts)
    except Exception:
        counts["unrecovered"] += 1
    summary = status()
    require(start["state_changed_at"] == summary["state_changed_at"], "gate changed")
    require_known(summary)
    print(json.dumps(dict(checked=counts, current=summary["counts"], stalled=summary["stalled_count"],
                          blocked_receiving=summary["blocked_receiving"], retained_bytes=summary["retained_bytes"],
                          activated_at=rules["activation"])))
    require(not counts["failure"] and not summary["cleanup_count"], "unconfirmed HTML work")
    oldest = (summary[f"oldest_{kind}_at"] for kind in ("due", "receiving", "ready"))
    if summary["stalled_count"] or any(at and time.time() - utc(at).timestamp() >= 7200 for at in oldest):
        raise RetentionAlarm("stalled HTML admission")
    if counts["unrecovered"]:
        raise RetentionAlarm("unrecovered HTML original")
    return healthy()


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
    parser.add_argument("mode", choices=["status", "process"])
    parser.add_argument("--policy", type=Path)
    parser.add_argument("--heartbeat", type=Path)
    parser.add_argument("--socket", type=Path)
    opts = parser.parse_args()
    require(not any(k.startswith(("AWS_", "OPENROUTER_", "QUADFILE_EXCHANGE_", "SUPABASE_", "DATABASE_", "PG", "POSTGRES")) for k in os.environ),
            "unexpected exchange or billing environment")
    peer = pwd.getpwnam(EXCHANGE_HOME.name).pw_uid
    require(os.getuid() not in (0, peer), "isolate archive")
    archive = Archive(os.environ["QUADFILE_PUBLIC_JWT"], os.environ["QUADFILE_GATE_PROOF_KEY"])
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
