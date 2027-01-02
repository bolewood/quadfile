"""Independent, read-only pipeline checks. Only trusted labels and ages leave this host."""
import argparse
import datetime as dt
import fcntl
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request

from tools.common.site import PROJECT_ORIGIN
from tools.ops.notify_discord import STATION_SLA, station_failure
from tools.ops.record_heartbeat import load_env

ROOT = Path.home() / "services/quadfile-watchdog"
CONFIG = ROOT / "discord.json"
STATE = ROOT / "state.json"
ACQUISITION = Path("/run/quadfile-acquisition/current.json")
HOUR = 3600
DAY = 24 * HOUR
SCHEDULED = {k: limit for k, (_, limit) in STATION_SLA.items()
             if k not in {"api_usage_ingest", "schema_build", "scorecard_load"}}
HOOK = re.compile(r"https://discord\.com/api/webhooks/[0-9]{15,22}/[A-Za-z0-9._-]{30,200}")
USER = re.compile(r"[0-9]{15,20}")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(url, headers, body=None):
    req = urllib.request.Request(url, headers={**headers, "User-Agent": "quadfile-pipeline/watchdog"},
                                 data=None if body is None else json.dumps(body).encode())
    with urllib.request.build_opener(NoRedirect).open(req, timeout=12) as res:
        return json.load(res)


def read(table, params):
    # Reuse the existing host file. The key goes only to this fixed project.
    key = load_env(Path.home() / "code/quadfile/.env")["SUPABASE_SERVICE_ROLE_KEY"]
    return request(f"{PROJECT_ORIGIN}/rest/v1/{table}?{params}",
                   {"apikey": key, "Authorization": "Bearer " + key})


def timestamp(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def stations(now, rows, loaded):
    facts = {r["station_id"]: r for r in rows}
    problems = {}
    for name, limit in SCHEDULED.items():
        row = facts.get(name, {})
        finished = row.get("last_scheduled_finished_at")
        if not finished:
            problems[name] = ("scheduled heartbeat missing", 0)
            continue
        # A newer completed manual repair can fix an outcome, but never resets the schedule.
        latest = (row.get("last_status") == "ok" and row.get("last_finished_at")
                  and timestamp(row["last_finished_at"]) > timestamp(finished))
        status = row.get("last_scheduled_status")
        summary = row.get("last_summary") if latest else row.get("last_scheduled_summary")
        age = now - timestamp(finished)
        if age > limit:
            problems[name] = ("scheduled heartbeat overdue", age - limit)
        elif status != "ok" and not latest:
            problems[name] = ("scheduled job failed", age)
        elif name == "scorecard_release_probe":
            upstream = (summary or {}).get("latest_release_date")
            if not upstream or summary.get("update_status") == "check_failed":
                problems[name] = ("release check failed", age)
            elif not loaded or upstream < loaded:
                problems[name] = ("release dates inconsistent", age)
            elif upstream > loaded and now - timestamp(upstream + "T00:00:00Z") >= 31 * DAY:
                problems[name] = ("release overdue", age)
        elif station_failure({"station_id": name, "summary": summary}):
            problems[name] = ("result outside accepted range", age)
    return problems


def usage(now, get):
    # Backfills, dry runs and failed attempts cannot advance the hourly watermark.
    base = "select=window_start,window_end,finished_at,raw_requests,rollup_requests&mode=eq.hourly"
    good = get("api_usage_ingest_runs", base + "&status=eq.ok&order=window_end.desc&limit=1")[0]
    errors = get("api_usage_ingest_runs", base + "&status=eq.error&order=finished_at.desc.nullslast&limit=1")
    heartbeat = get("rpc/pipeline_station_facts",
                    "select=last_status,last_finished_at&station_id=eq.api_usage_ingest")[0]
    start, end = good["window_start"], good["window_end"]
    age = now - timestamp(end)
    if age < 0 or not 0 < timestamp(end) - timestamp(start) <= DAY:
        raise ValueError("clock")
    if heartbeat["last_status"] == "error" and timestamp(heartbeat["last_finished_at"]) > timestamp(good["finished_at"]):
        return {"usage": ("ingest heartbeat failed", age)}
    if errors and timestamp(errors[0]["finished_at"]) > timestamp(good["finished_at"]):
        return {"usage": ("hourly ingest failed", age)}
    if age >= 12 * HOUR:
        return {"usage": ("hourly data overdue", age)}
    # Verify all saved hours and counts against the successful run, even on recovery.
    query = ("select=hour,requests&hour=gte." + start.replace("+00:00", "Z") +
             "&hour=lt." + end.replace("+00:00", "Z") +
             "&order=hour,log_source,host,surface,route_kind,classification,client_family,status_class,inferred")
    hours, total, offset = set(), 0, 0
    while offset < 20000:
        rows = get("api_gateway_rollups_hourly", query + f"&limit=1000&offset={offset}")
        if not rows:
            break
        hours.update(timestamp(r["hour"]) for r in rows)
        total += sum(r["requests"] for r in rows)
        offset += len(rows)
    else:
        raise ValueError("row cap")
    expected = set(range(int(timestamp(start)), int(timestamp(end)), HOUR))
    if hours != expected or total != good["rollup_requests"] or total != good["raw_requests"]:
        return {"usage": ("stored hourly counts disagree", age)}
    return {}


def published(now, get):
    latest = get("usage_public_daily", "select=day&metric=eq.unique_downloads&order=day.desc&limit=1")[0]
    age = now - (timestamp(latest["day"] + "T00:00:00Z") + DAY)
    return {"publication": ("public usage overdue", age - DAY)} if age >= 36 * HOUR else {}


def exchange():
    result = subprocess.check_output(
        ["/usr/bin/systemctl", "show", "-p", "Result", "-p", "LoadState",
         "--", os.environ["QUADFILE_POLL_UNIT"]], text=True, timeout=8)
    if set(result.splitlines()) != {"LoadState=loaded", "Result=success"}:
        return {"exchange": ("customer poll failed", 0)}
    return {}


def collect(now, get=read):
    problems = {}
    def pipeline():
        rows = get("rpc/pipeline_station_facts", "select=*")
        current = get("scorecard_releases", "select=release_id&is_current=eq.true&limit=1")
        return stations(now, rows, current[0]["release_id"] if current else None)

    checks = {
        "stations": pipeline,
        "usage": lambda: usage(now, get),
        "publication": lambda: published(now, get),
    }
    if os.getenv("QUADFILE_POLL_UNIT"):
        checks["exchange"] = exchange
    unknown = set()
    for group, check in checks.items():
        try:
            problems.update(check())
        except Exception:
            unknown.update(SCHEDULED if group == "stations" else [group])
            problems[group + "_check"] = ("verification failed", 0)
    return problems, unknown


def plan(now, prior, problems, unknown, reviews=None):
    state, events = {}, []
    for name, (reason, delay) in problems.items():
        old = prior.get(name, {})
        since = min(old.get("since", now), now - max(delay, 0))
        elapsed = now - since
        level = 3 if elapsed >= 2*DAY else 2 if elapsed >= DAY else 1 if elapsed >= 12*HOUR else 0
        state[name] = dict(old, since=since)
        if level > old.get("level", -1) or now - old.get("sent", 0) >= DAY:
            state[name].update(level=level, sent=now)
            label = ["Failure", "Reminder", "Escalation", "Critical"][level]
            events.append((f"{label} · {name} · {reason} ({int(elapsed/HOUR)}h)", level >= 2))
    for name, old in prior.items():
        if name in unknown:
            state[name] = old
        elif name not in problems and "sent" in old:
            events.append((f"Recovered · {name}", False))
    # Reviews have no reminder clock. Commit their fingerprint only after
    # the same confirmed send as failures, and keep it during a bad read.
    previous = prior.get("reviews")
    if reviews is None and previous:
        state["reviews"] = previous
    elif reviews:
        state["reviews"] = {"digest": hashlib.sha256(json.dumps(reviews).encode()).hexdigest()}
        if state["reviews"] != previous:
            events.append((f"Acquisition list changed · {len(reviews)} held · Review the private acquisition list.", False))
    return state, events


def send(config, events):
    url, owner = config["webhook"], config["owner"]
    if not HOOK.fullmatch(url) or not USER.fullmatch(owner):
        raise ValueError("configuration")
    ping = any(flag for _, flag in events)
    text = (f"<@{owner}> " if ping else "") + "**Quadfile pipeline watchdog**\n"
    text += "\n".join(line for line, _ in events)
    text += "\nhttps://www.quadfile.org/pipeline-observation"
    if any("usage" in line or "publication" in line for line, _ in events):
        text += "\nGateway logs expire after seven days. https://github.com/bolewood/quadfile/actions/workflows/ops-api-usage-ingest.yml"
    result = request(url + "?wait=true", {"Content-Type": "application/json"},
                     {"content": text, "allowed_mentions": {"parse": [], "users": [owner] if ping else []}})
    if not result.get("id") or (ping and not any(m.get("id") == owner for m in result.get("mentions", []))):
        raise RuntimeError("delivery not confirmed")


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as tmp:
        json.dump(data, tmp)
    os.replace(tmp.name, path)


def html_checkpoints(now, activation, release):
    """Once armed, still remind on no traffic, telemetry loss or a paused release."""
    start = dt.datetime.fromisoformat(activation.replace("Z", "+00:00"))
    if (start.utcoffset() != dt.timedelta(0) or start.timestamp() > now
            or not re.fullmatch("[0-9a-f]{64}", release)):
        raise ValueError("check HTML activation")
    path = ROOT / "html-checkpoints.json"
    pin = {"activation": activation, "release": release}
    if not path.exists():
        save(path, {**pin, "sent": {}})
    state = json.loads(path.read_text())
    if state["activation"] != activation:
        raise ValueError("HTML activation changed")
    if state["release"] != release:
        # A new release invalidates prior acknowledgments, never resets the clock.
        state = {**pin, "sent": {}}
        save(path, state)
    due = []
    for day in ("30", "60"):
        if now < start.timestamp() + int(day) * DAY:
            continue
        last = state["sent"].get(day)
        ack = ROOT / f"html-day-{day}.json"
        if last is not None:
            try:
                if json.loads(ack.read_text()) == {**pin, "day": int(day), "sent": last}:
                    continue
            except (OSError, ValueError):
                pass
            if now - last < DAY:
                continue
        due.append(day)
    if due:
        messages = [(f"HTML admission · day {day} since {start.date()} UTC. Check both readers, "
                     "disagreements, coverage, costs and private backlog. Acknowledge this review. "
                     "Both checks remain required.", True) for day in due]
        send(json.loads(CONFIG.read_text()), messages)
        state["sent"].update(dict.fromkeys(due, int(now)))
        save(path, state)


def html_issues(now):
    pin = ROOT / "html-checkpoints.json"
    activation = os.getenv("QUADFILE_HTML_ACTIVATED_UTC")
    release = os.getenv("QUADFILE_HTML_RELEASE")
    if not pin.exists() and not any(k.startswith("QUADFILE_HTML_") for k in os.environ):
        return {}
    issues = {}
    try:
        if pin.exists():
            prior = json.loads(pin.read_text())
            if prior["activation"] != activation or not re.fullmatch("[0-9a-f]{64}", release or ""):
                issues["html_configuration"] = ("restore HTML review configuration", 0)
                activation, release = prior["activation"], prior["release"]
        html_checkpoints(now, activation, release)
    except Exception:
        issues["html_checkpoint"] = ("check activation clock and notification delivery", 0)
    try:
        from tools.editions.html_auth import health
        rules = dict(activation=activation, release=release, public_key=os.environ["QUADFILE_HTML_PUBLIC_KEY"])
        if any(k.startswith(("AWS_", "QUADFILE_GATE_", "HTML_ADMISSION_", "QUADFILE_PUBLIC_JWT"))
               for k in os.environ):
            raise ValueError("mixed credentials")
        status = Path(os.environ["QUADFILE_HTML_HEARTBEAT"])
        producer = int(os.environ["QUADFILE_HTML_PRODUCER_UID"])
        folder, info = status.parent.lstat(), status.lstat()
        if (not stat.S_ISDIR(folder.st_mode) or not stat.S_ISREG(info.st_mode)
                or (folder.st_mode | info.st_mode) & 0o027 or info.st_size > 1153
                or not folder.st_uid == info.st_uid == producer):
            raise ValueError("unsafe status file")
        health(status.read_bytes(), rules, now, monitor=True)
    except Exception:
        issues["html_admission"] = ("check private admission health, both readers and budget", 0)
    return issues


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["configure", "run", "check"])
    mode = parser.parse_args().mode
    os.umask(0o077)
    with (ROOT / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if mode == "configure":
            if not sys.stdin.isatty():
                raise ValueError("TTY required")
            config = {"webhook": getpass.getpass("Discord webhook URL (hidden): ").strip(),
                      "owner": getpass.getpass("Your Discord user ID (hidden): ").strip()}
            send(config, [("Setup test from bolewood-gpu-1. Please confirm you received this mention.", True)])
            save(CONFIG, config)
            print("Discord confirmed the test message and your mention. Settings saved.")
        now = time.time()
        gate = html_issues(now) if mode == "run" else {}
        issues, unknown = collect(now)
        print("Checks:", len(SCHEDULED), "stations plus usage and publication. Open:", sorted(issues))
        if mode == "check":
            return
        issues.update(gate)
        # Optional module: an install without it keeps every other check.
        daily, book, due = None, ROOT / "daily-summary.json", []
        if mode == "run":
            try:
                from tools.ops import daily_summary as daily
            except ImportError:
                print("Daily summary not installed.")
        if daily:
            try:
                saved = json.loads(book.read_text()) if book.exists() else {}
                saved, ready, failed = daily.prepare(now, read, saved)
                save(book, saved)
                due = ready  # Nothing is posted unless the book could be saved.
            except Exception:
                failed = True
            if failed:
                issues["summary_check"] = ("verification failed", 0)
        old = json.loads(STATE.read_text()) if STATE.exists() else {}
        reviews = None
        if os.getenv("QUADFILE_POLL_UNIT"):
            # The exporter runs after this check. Read its last atomic snapshot.
            from tools.editions.feed import checked_reviews
            try:
                feed = json.loads(ACQUISITION.read_bytes())
                ids = checked_reviews(feed, now)
                if ids or not feed["held"]:
                    reviews = ids
            except (OSError, ValueError, TypeError, KeyError):
                issues["acquisition_check"] = ("snapshot verification failed", 0)
        state, events = plan(now, old, issues, unknown, reviews)
        if events:
            for message, _ in events:
                print(message)
            if not CONFIG.exists():
                print("Local checks only. Discord setup pending.")
                return
            send(json.loads(CONFIG.read_text()), events)
        save(STATE, state)
        # Sent after alerts are committed. Only a confirmed post marks a date.
        for day, notice, lines in due if CONFIG.exists() else []:
            send(json.loads(CONFIG.read_text()), [(line, False) for line in lines])
            daily.mark_sent(saved, day, notice)
            save(book, saved)
        print("Discord configured." if CONFIG.exists() else "Local checks only. Discord setup pending.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        sys.exit(f"Watchdog failed ({type(exc).__name__}). Check credentials or connectivity. Delivery will retry.")
