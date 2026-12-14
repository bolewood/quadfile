#!/usr/bin/env python3
"""Choose the lookback window for the daily page refresh sweep.

GitHub starts the scheduled sweep hours late, and by a varying amount, so a
fixed window leaves gaps. This script reaches back to the newest scheduled
run that finished its discover and trend steps, minus a 2 h margin.

A run counts only when, in its `sweep` job, the step "Find schools whose CDS
data changed" succeeded and the step "Refresh school_trend_years" succeeded
or was skipped in a job that was not cancelled. The run's overall result does not matter: an insight or page
failure must not hold the watermark back, a trend timeout must. Manual runs
never count.

The optional repository variable PAGE_SWEEP_SINCE_FLOOR (ISO-8601 UTC) says
everything before it is handled; it is applied exactly, with no margin.

Prints the hours and a one-line reason, and writes `hours=<N>` to
$GITHUB_OUTPUT when set. It never fails the run: on any API problem it falls
back to 72 h. Prints run ids, timestamps and hours only.

Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PAGE_SWEEP_SINCE_FLOOR (optional).
"""

from __future__ import annotations

import json
import math
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

WORKFLOW_FILE = "ops-page-refresh.yml"
JOB_NAME = "sweep"
DISCOVER_STEP = "Find schools whose CDS data changed"
TREND_STEP = "Refresh school_trend_years"
MARGIN = timedelta(hours=2)
FALLBACK = timedelta(hours=72)
MAX_RUNS = 30
MIN_HOURS = 1
MAX_HOURS = 336  # revalidate_pages.py --changed-since-hours limit


def parse_time(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.strip())
    return (parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def warn_stdout(message: str) -> None:
    print(f"::warning::{message}")


def run_is_complete(jobs: Optional[list]) -> bool:
    """True when discover succeeded and the trend step succeeded or was skipped."""
    for job in jobs or []:
        if job.get("name") != JOB_NAME:
            continue
        outcome = {s.get("name"): s.get("conclusion") for s in job.get("steps", [])}
        if outcome.get(DISCOVER_STEP) != "success":
            return False
        trend = outcome.get(TREND_STEP)
        # A cancelled job also shows its unreached steps as skipped; only a
        # skip in a job that was not cancelled means "no CDS changes".
        return trend == "success" or (trend == "skipped" and job.get("conclusion") != "cancelled")
    return False


def compute_window(
    runs: list,
    jobs_for: Callable[[int], Optional[list]],
    now: datetime,
    floor: Optional[datetime],
    warn: Callable[[str], None] = warn_stdout,
) -> tuple:
    """Return (hours, reason). `runs` is the workflow run list, newest first."""
    watermark = None
    for run in runs[:MAX_RUNS]:
        if run.get("event") != "schedule" or run.get("status") != "completed":
            continue
        if run_is_complete(jobs_for(run["id"])):
            watermark = run
            break
    if watermark is not None:
        started = parse_time(watermark["run_started_at"])
        since = started - MARGIN
        reason = f"last complete scheduled run {watermark['id']} started {started:%Y-%m-%dT%H:%M:%SZ}, minus 2 h"
    else:
        since = floor if floor is not None else now - FALLBACK
        warn(f"no complete scheduled run among the last {MAX_RUNS}; using {'the floor' if floor else '72 h'}")
        reason = "no complete scheduled run found; " + ("floor" if floor else "72 h fallback")
    if floor is not None and watermark is not None and floor > since:
        since = floor
        reason += f"; floor {floor:%Y-%m-%dT%H:%M:%SZ} is later and applies exactly"
    return clamp_hours(since, now, reason, warn)


def clamp_hours(since: datetime, now: datetime, reason: str, warn: Callable[[str], None]) -> tuple:
    hours = math.ceil((now - since).total_seconds() / 3600)
    if hours > MAX_HOURS:
        warn(f"window of {hours} h clamped to {MAX_HOURS} h; changes older than that are not swept")
        return MAX_HOURS, reason + f"; clamped from {hours} h"
    return max(hours, MIN_HOURS), reason


def api_get(path: str, token: str) -> dict:
    request = urllib.request.Request(
        f"https://api.github.com{path}",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def choose(now: datetime, env: dict, warn: Callable[[str], None] = warn_stdout) -> tuple:
    floor = None
    raw_floor = env.get("PAGE_SWEEP_SINCE_FLOOR", "").strip()
    if raw_floor:
        try:
            floor = parse_time(raw_floor)
        except ValueError:
            warn("PAGE_SWEEP_SINCE_FLOOR is not an ISO-8601 time; ignored")
    try:
        repo, token = env["GITHUB_REPOSITORY"], env["GITHUB_TOKEN"]
        listing = api_get(
            f"/repos/{repo}/actions/workflows/{WORKFLOW_FILE}/runs?event=schedule&status=completed&per_page={MAX_RUNS}",
            token,
        )
        runs = listing["workflow_runs"]
        return compute_window(
            runs,
            lambda run_id: api_get(f"/repos/{repo}/actions/runs/{run_id}/jobs?per_page=100", token)["jobs"],
            now,
            floor,
            warn,
        )
    except Exception as error:  # never fail the sweep: pages must still refresh
        since = max(now - FALLBACK, floor) if floor is not None else now - FALLBACK
        used = "the floor" if floor is not None and floor > now - FALLBACK else "72 h"
        warn(f"could not read run history ({type(error).__name__}); using {used}")
        return clamp_hours(since, now, f"API error; {used} fallback", warn)


def main() -> int:
    hours, reason = choose(datetime.now(timezone.utc), dict(os.environ))
    print(f"sweep window: {hours} h ({reason})")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write(f"hours={hours}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
