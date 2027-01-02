"""One private summary per scheduled archive batch, after it drains.

A date with no counts by the next UTC day also gets one notice saying why.

Only counts and fixed labels leave this module. Raw errors are classified, never copied.
"""
import datetime as dt
import hashlib
import re
import uuid

LOOKBACK_DAYS = 7
# The enqueue cron runs at 02:00 UTC and may take five minutes.
SETTLE = dt.timedelta(hours=2, minutes=10)
PAGE, ROW_CAP = 500, 5000

CORE = ("DNS", "timeout", "TLS", "connection", "HTTP 403", "other")
OUTCOMES = {"http_403": "HTTP 403", "dead_url": "dead link", "bot_challenge": "bot challenge",
            "auth_walled_microsoft": "sign-in wall", "auth_walled_okta": "sign-in wall",
            "auth_walled_google": "sign-in wall", "no_pdfs_found": "no file found"}
DNS = r"dns error|failed to lookup|name or service not known|no such host|nxdomain|enotfound"
TEXT = (("TLS", r"certificate|\btls\b|\bssl\b|handshake"),
        ("timeout", r"timed? ?out|timeout|signal has been aborted|aborterror"),
        ("connection", r"connection (?:refused|reset|closed|error|aborted)|client error \(connect\)|"
                       r"tcp connect|econnreset|econnrefused|unreachable|broken pipe|unexpected eof"),
        ("HTTP 403", r"\bhttp 403\b"))


NOTICES = {"empty": "No school rows were found for this batch. There are no counts to report.",
           "draining": "The batch was still draining. Counts will follow when it finishes.",
           "unverified": "The batch could not be verified. Counts will follow if it verifies.",
           "unread": "The batch could not be read. Counts will follow if it can be read."}


def run_id(day):
    """Match archiveEnqueueRunId in supabase/functions/archive-enqueue/schedule.ts."""
    return str(uuid.UUID(hashlib.sha256(f"archive-enqueue:{day}".encode()).hexdigest()[:32]))


def read_batch(day, get):
    # Embedding the claim ledger reads each school and its claims in one statement.
    query = ("select=status,attempts,last_outcome,last_error,"
             "archive_queue_attempts(attempt_number,terminal_state,last_outcome,finished_at)"
             f"&source=eq.schools_yaml&enqueued_run_id=eq.{run_id(day)}&order=id")
    rows = []
    while len(rows) <= ROW_CAP:
        page = get("archive_queue", query + f"&limit={PAGE}&offset={len(rows)}")
        # An error object or null must never pass for the end of the batch.
        if not isinstance(page, list) or not all(isinstance(row, dict) for row in page):
            raise ValueError("page")
        if not page:
            return rows
        rows += page
    raise ValueError("row cap")


def reason(row):
    # URLs can contain any of the words below, so drop them first.
    text = re.sub(r"https?://[^\s\"'<>)]+", "", row["last_error"] or "").lower()
    if re.match(r"exhausted \d+ attempts before processing", text):
        return "lease expired"
    if row["last_outcome"] in OUTCOMES:
        return OUTCOMES[row["last_outcome"]]
    if re.search(DNS, text):
        return "DNS"
    return next((label for label, pattern in TEXT if re.search(pattern, text)), "other")


def check_ledger(row):
    """A finished row needs every claim, retries first and a final claim that agrees."""
    final = {"done": "completed", "failed_permanent": "failed_permanent"}[row["status"]]
    claims = sorted(row["archive_queue_attempts"], key=lambda c: c["attempt_number"])
    if (not claims
            or row["attempts"] != len(claims)
            or [c["attempt_number"] for c in claims] != list(range(1, len(claims) + 1))
            or not all(c["finished_at"] for c in claims)
            or any(c["terminal_state"] not in ("retryable_failure", "timed_out") for c in claims[:-1])
            or claims[-1]["terminal_state"] != final
            or claims[-1]["last_outcome"] != row["last_outcome"]):
        raise ValueError("ledger")


def render(rows):
    """Count lines for a drained batch, None while it drains, an error if the ledger disagrees."""
    if any(r["status"] in ("ready", "processing") for r in rows):
        return None
    for row in rows:
        check_ledger(row)
    done = [r for r in rows if r["status"] == "done"]
    reasons = dict.fromkeys(CORE, 0)
    for row in rows:
        if row["status"] == "failed_permanent":
            label = reason(row)
            reasons[label] = reasons.get(label, 0) + 1
    states = [[c["terminal_state"] for c in r["archive_queue_attempts"]] for r in rows]
    recovered = sum(len(r["archive_queue_attempts"]) > 1 for r in done)
    expired = [s.count("timed_out") for s in states]
    incomplete = sum(r["last_outcome"] in ("partial", "http_403") for r in done)
    held = sum(r["last_outcome"] == "held" for r in done)
    lines = [f"Schools · {len(rows)} total, completed {len(done)}, failed {len(rows) - len(done)}."]
    if incomplete or held:
        lines.append(f"Among completed checks · {incomplete} incomplete (partial or refused), "
                     f"{held} held for review.")
    lines += [f"Schools recovered on retry · {recovered}",
              "Failed schools by reason · " + ", ".join(f"{k} {v}" for k, v in reasons.items()) + ".",
              f"Claims · {sum(map(len, states))}",
              f"Expired leases · {sum(expired)}. Schools affected · {sum(map(bool, expired))}."]
    finished = [dt.datetime.fromisoformat(c["finished_at"].replace("Z", "+00:00"))
                for r in rows for c in r["archive_queue_attempts"]]
    lines.append(f"Last claim finished {max(finished).astimezone(dt.timezone.utc):%Y-%m-%d %H:%M} UTC.")
    return lines


def header(day, kind="summary"):
    return f"Daily archive {kind} · scheduled batch {day} UTC"


def prepare(now, get, book):
    """Return the new book, posts due as (day, is_notice, lines) and whether a check failed.

    A date stays open until its summary is confirmed. Once the next UTC day starts,
    an open date with no counts gets one notice saying why.
    """
    clock = dt.datetime.fromtimestamp(now, dt.timezone.utc)
    today = clock.date()
    floor = (today - dt.timedelta(LOOKBACK_DAYS - 1)).isoformat()
    # Every date since the last run is owed a summary. The first run starts today.
    seen = dt.date.fromisoformat(book.get("seen") or (today - dt.timedelta(1)).isoformat())
    owed = set(book.get("open", []))
    owed.update((seen + dt.timedelta(n)).isoformat() for n in range(1, (today - seen).days + 1))
    noted = set(book.get("noted", []))
    settled = clock >= dt.datetime.combine(today, dt.time(), dt.timezone.utc) + SETTLE
    due, failed, down = [], False, False
    for day in sorted(owed):
        if day == today.isoformat() and not settled:
            continue
        rows, lines = None, None
        if not down:
            try:
                rows = read_batch(day, get)
            except (OSError, KeyError):
                # No connection or access: skip other reads to stay inside the unit timeout.
                down = failed = True
            except Exception:
                failed = True
        if rows is None:
            why = "unread"
        elif not rows:
            why = "empty"
        else:
            try:
                lines = render(rows)
                why = None if lines else "draining"
            except Exception:
                why, failed = "unverified", True
        if not why:
            due.append((day, False, [header(day), *lines]))
        elif day in noted:
            # Explained and past the window. Draining and unread dates stay open.
            if why in ("empty", "unverified") and day < floor:
                owed.remove(day)
        elif day < today.isoformat():
            due.append((day, True, [header(day, "notice"), NOTICES[why]]))
    book = {"seen": max(seen, today).isoformat(), "open": sorted(owed), "noted": sorted(noted & owed)}
    return book, due, failed


def mark_sent(book, day, notice):
    if notice:
        book["noted"].append(day)
        return
    book["open"].remove(day)
    if day in book["noted"]:
        book["noted"].remove(day)
