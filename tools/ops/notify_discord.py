#!/usr/bin/env python3
"""Post Quadfile ops events to Bolewood Discord webhooks.

Never fails the calling job. Missing webhook secrets skip the post.
Webhook URLs are never written to stdout/stderr.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.common.site import SITE_ORIGIN  # noqa: E402


PROJECT_NAME = "Quadfile"
PIPELINE_BOARD_URL = SITE_ORIGIN + "/pipeline-observation"
PIPELINE_JSON_URL = SITE_ORIGIN + "/pipeline-observation.json"
COLOR_FAILURE = 0xD7263D
COLOR_SUCCESS = 0x1F7A4D
# Blue: outside contributors on GitHub. Not a failure, not a recovery.
COLOR_COMMUNITY = 0x2563EB

# GitHub community events that can post an "external activity" embed to #alerts.
# External PRs are polled on the hourly schedule instead of pull_request_target.
COMMUNITY_EVENTS = frozenset(
    {
        "issues",
        "issue_comment",
        "pull_request_review",
        "pull_request_review_comment",
    }
)
EXTERNAL_PR_LOOKBACK_HOURS = 48
EXTERNAL_PR_STATE_LIMIT = 200
MAINTAINER_ASSOCIATIONS = frozenset({"OWNER", "MEMBER", "COLLABORATOR"})
FIRST_TIME_ASSOCIATIONS = frozenset({"FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR"})
EXCERPT_CHARS = 280
THREAD_TITLE_CHARS = 200

WATCHED_WORKFLOWS = {
    "CI": "ci.yml",
    "Deploy Edge Functions": "deploy-edge-functions.yml",
    "IPEDS release probe": "ipeds-release-probe.yml",
    "Scorecard release probe": "scorecard-release-probe.yml",
    "Ops finder probe": "ops-finder-probe.yml",
    "Ops IR hub backfill": "ops-ir-hub-backfill.yml",
    "API usage ingest": "ops-api-usage-ingest.yml",
    "Ops extraction worker": "ops-extraction-worker.yml",
    "Ops archive seed catchup": "ops-archive-seed-catchup.yml",
    "Ops headless archive": "ops-headless-archive.yml",
    "Ops corpus audit": "ops-corpus-audit.yml",
    "Page refresh sweep": "ops-page-refresh.yml",
    "Ops discovery renewal": "ops-discovery-renewal.yml",
    "Ops monthly hand check": "ops-hand-check.yml",
    "Ops extraction integrity": "ops-extraction-integrity.yml",
}
DEPLOY_SUCCESS_WORKFLOWS = frozenset({"CI", "Deploy Edge Functions"})
EARLY_ROUNDS_BRANCH_PREFIX = "early-rounds/update-"
SELF_WORKFLOW_FILE = "ops-discord-notify.yml"

# Public board lamps that mean "broke". late/capped stay on the board only.
ALERT_LAMPS = frozenset({"down"})
# Lamps that count as healthy again after a `down`. `late`, `capped` and `run`
# (a restarted job that may fail again) do not.
RECOVERED_LAMPS = frozenset({"ok"})

STATION_SLA: dict[str, tuple[str, int]] = {
    "finder_brave": ("40d", 40 * 24 * 3600),
    "finder_stuck_pdf": ("40d", 40 * 24 * 3600),
    "finder_landing_hints": ("40d", 40 * 24 * 3600),
    "archive_enqueue": ("36h", 36 * 3600),
    "archive_process": ("2h", 2 * 3600),
    "headless_archive": ("36h", 36 * 3600),
    # Every 4 hours on the owned machine; same window as the board's lamp.
    "extraction_worker": ("11h", 11 * 3600),
    "coverage_refresh": ("3h", 3 * 3600),
    "serving_cache_refresh": ("3h", 3 * 3600),
    "ipeds_release_probe": ("40d", 40 * 24 * 3600),
    "scorecard_release_probe": ("10d", 10 * 24 * 3600),
    "schema_build": ("18mo", 18 * 30 * 24 * 3600),
    "scorecard_load": ("18mo", 18 * 30 * 24 * 3600),
    "api_usage_ingest": ("8h", 8 * 3600),
    "corpus_audit": ("36h", 36 * 3600),
    "discovery_renewal": ("36h", 36 * 3600),
}

# Stations whose lamp goes down on a RESULT (the job ran on time and reported
# a bad number), not on a missed clock: (down title, recovered title, failed title).
RESULT_STATION_TITLES: dict[str, tuple[str, str, str]] = {
    "discovery_renewal": (
        "Discovery renewal below floor",
        "Discovery renewal recovered",
        "Discovery renewal failed",
    ),
    "finder_stuck_pdf": (
        "Stuck PDFs mostly still stuck",
        "Stuck PDFs recovered",
        "Stuck PDF re-probe failed",
    ),
    "scorecard_release_probe": (
        "College Scorecard release overdue (>30d)",
        "College Scorecard dataset current",
        "College Scorecard release probe failed",
    ),
}
STUCK_SHARE_FAILURE = 0.9

API_USAGE_WORKFLOW = "API usage ingest"
API_USAGE_MAX_AGE_HOURS = 8
DISCOVERY_RENEWAL_WORKFLOW = "Ops discovery renewal"
DISCOVERY_RENEWAL_MAX_AGE_HOURS = 36
# Monthly: a miss is a run more than 35 days old.
HAND_CHECK_WORKFLOW = "Ops monthly hand check"
HAND_CHECK_MAX_AGE_HOURS = 35 * 24
# Daily-or-faster scheduled workflows the hourly poll watches directly, so a
# disabled or deleted workflow is noticed even though nothing runs to report
# it. (workflow name, key in the saved state, max hours since the last
# scheduled run)
SCHEDULED_RUN_WATCHES: tuple[tuple[str, str, int], ...] = (
    (API_USAGE_WORKFLOW, "api_usage_ingest", API_USAGE_MAX_AGE_HOURS),
    (DISCOVERY_RENEWAL_WORKFLOW, "discovery_renewal", DISCOVERY_RENEWAL_MAX_AGE_HOURS),
    (HAND_CHECK_WORKFLOW, "hand_check", HAND_CHECK_MAX_AGE_HOURS),
)
PRODUCTION_ENV_NAMES = frozenset({"production", "prod"})
# Longer than hourly poll + Vercel SWR (60s + 300s). Shorter than a
# build-time seed that sat in cache for days.
BOARD_STALE_SECONDS = 2 * 3600
BOARD_RETRY_SLEEP_SEC = 12
BOARD_UNHEALTHY_STREAK_TO_ALERT = 2
FETCH_FAILED_SNAPSHOT: dict[str, Any] = {
    "load_error": True,
    "activity_load_error": True,
    "as_of": None,
    "stations": [],
    "strip": {"lamp": "down"},
}


class DiscordPostError(RuntimeError):
    """Raised when Discord rejects a post. Must not include the webhook URL."""


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def parse_time(raw: str | None) -> datetime | None:
    if not raw:
        return None
    value = raw.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def age_label(iso: str | None, now: datetime) -> str:
    parsed = parse_time(iso)
    if parsed is None:
        return "never"
    seconds = max(0, int((now - parsed).total_seconds()))
    if seconds < 90:
        return f"{seconds}s"
    minutes = seconds // 60
    if minutes < 90:
        return f"{minutes}m"
    hours = minutes // 60
    if hours < 48:
        return f"{hours}h"
    days = hours // 24
    return f"{days}d"


def short_sha(sha: str | None) -> str:
    if not sha:
        return "unknown"
    return sha[:7]


def branch_name(ref: str | None) -> str:
    if not ref:
        return "unknown"
    if ref.startswith("refs/heads/"):
        return ref[len("refs/heads/") :]
    return ref


def is_production_environment(event: dict[str, Any]) -> bool:
    deployment = event.get("deployment") or {}
    status = event.get("deployment_status") or {}
    if deployment.get("production_environment") is True:
        return True
    names = {
        str(status.get("environment") or "").lower(),
        str(deployment.get("environment") or "").lower(),
        str(deployment.get("original_environment") or "").lower(),
    }
    return bool(names & PRODUCTION_ENV_NAMES)


def redact(text: str, secrets: list[str]) -> str:
    out = text
    for secret in secrets:
        if secret:
            out = out.replace(secret, "[redacted]")
    return out


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def load_state(path: Path) -> dict[str, Any]:
    empty: dict[str, Any] = {"stations": {}}
    if not path.exists():
        return empty
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return empty
    if not isinstance(data, dict):
        return empty
    stations = data.get("stations")
    if not isinstance(stations, dict):
        stations = {}
    out: dict[str, Any] = {
        "stations": {
            str(key): str(value)
            for key, value in stations.items()
            if not str(key).startswith("_")
        },
    }
    for _workflow, state_key, _hours in SCHEDULED_RUN_WATCHES:
        if data.get(state_key):
            out[state_key] = str(data[state_key])
    if isinstance(data.get("usage_alert_at"), str):
        out["usage_alert_at"] = data["usage_alert_at"]
    if "board" in data and data.get("board"):
        out["board"] = str(data["board"])
    if "board_unhealthy_streak" in data:
        try:
            out["board_unhealthy_streak"] = int(data["board_unhealthy_streak"])
        except (TypeError, ValueError):
            out["board_unhealthy_streak"] = 0
    if isinstance(data.get("notified_external_prs"), list):
        seen_prs: list[int] = []
        for item in data["notified_external_prs"]:
            if isinstance(item, int) and not isinstance(item, bool) and item > 0:
                seen_prs.append(item)
        out["notified_external_prs"] = seen_prs[-EXTERNAL_PR_STATE_LIMIT:]
    return out


def save_state(path: Path, state: dict[str, Any]) -> None:
    path.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def embed(
    *,
    title: str,
    color: int,
    url: str | None = None,
    fields: list[tuple[str, str]],
    description: str | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "title": title[:256],
        "color": color,
        "author": {"name": PROJECT_NAME},
        "footer": {"text": PROJECT_NAME},
    }
    if description:
        payload["description"] = description[:4096]
    if url:
        payload["url"] = url
        payload["author"]["url"] = url
    payload["fields"] = [
        {"name": name, "value": (value or "—")[:1024], "inline": True}
        for name, value in fields
        if name
    ]
    return payload


def webhook_payload(body: dict[str, Any]) -> dict[str, Any]:
    """One embed, with every @mention disabled.

    Embeds can carry untrusted GitHub text; an empty `parse` list means
    `@everyone`, `@here`, `<@user>` and `<@&role>` never ping anyone.
    """
    return {"embeds": [body], "allowed_mentions": {"parse": []}}


def post_webhook(url: str, payload: dict[str, Any], timeout_sec: float = 20) -> None:
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "User-Agent": "quadfile-ops-discord",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout_sec) as response:
            if response.status not in (200, 204):
                raise DiscordPostError(f"HTTP {response.status}")
    except urllib.error.HTTPError as exc:
        raise DiscordPostError(f"HTTP {exc.code}") from None
    except urllib.error.URLError:
        raise DiscordPostError("network error") from None


def fetch_json(url: str, timeout_sec: float = 20) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "quadfile-ops-discord", "Accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=timeout_sec) as response:
        return json.loads(response.read().decode("utf-8"))


def run_gh(args: list[str], token: str | None) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    if token:
        env["GH_TOKEN"] = token
        env.setdefault("GITHUB_TOKEN", token)
    return subprocess.run(
        ["gh", *args],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        timeout=45,
    )


def previous_meaningful_conclusion(
    *,
    repo: str,
    workflow: str,
    branch: str,
    current_run_id: int | None,
    token: str | None,
    runner: Callable[..., subprocess.CompletedProcess[str]] = run_gh,
) -> str | None:
    listed = runner(
        [
            "run",
            "list",
            "--repo",
            repo,
            "--workflow",
            workflow,
            "--branch",
            branch,
            *(["--event", "schedule"] if workflow == API_USAGE_WORKFLOW else []),
            "--limit",
            "20",
            "--json",
            "databaseId,conclusion,status",
        ],
        token,
    )
    if listed.returncode != 0:
        print("::warning::could not list previous workflow runs", file=sys.stderr)
        return None
    try:
        rows = json.loads(listed.stdout or "[]")
    except json.JSONDecodeError:
        return None
    for row in rows:
        if current_run_id is not None and int(row.get("databaseId") or 0) == int(current_run_id):
            continue
        if row.get("status") not in (None, "completed"):
            continue
        conclusion = row.get("conclusion")
        if conclusion in {"cancelled", "skipped", None, ""}:
            continue
        return str(conclusion)
    return None


def failed_job_names(
    *,
    repo: str,
    run_id: int,
    token: str | None,
    runner: Callable[..., subprocess.CompletedProcess[str]] = run_gh,
) -> str:
    listed = runner(
        [
            "api",
            f"repos/{repo}/actions/runs/{run_id}/jobs",
            "--jq",
            '[.jobs[] | select(.conclusion=="failure") | .name] | join(", ")',
        ],
        token,
    )
    if listed.returncode != 0:
        return ""
    return (listed.stdout or "").strip()


def latest_scheduled_run(
    *,
    repo: str,
    workflow: str,
    token: str | None,
    success_only: bool = False,
    runner: Callable[..., subprocess.CompletedProcess[str]] = run_gh,
) -> dict[str, Any] | None:
    listed = runner(
        [
            "run",
            "list",
            "--repo",
            repo,
            "--workflow",
            workflow,
            "--event",
            "schedule",
            *(["--status", "success"] if success_only else []),
            "--limit",
            "1",
            "--json",
            "conclusion,createdAt,url,displayTitle,headSha,headBranch",
        ],
        token,
    )
    if listed.returncode != 0:
        print("::warning::could not list scheduled workflow runs", file=sys.stderr)
        return None
    try:
        rows = json.loads(listed.stdout or "[]")
    except json.JSONDecodeError:
        return None
    return rows[0] if rows else None


def should_watch_workflow_run(event_name: str, branch: str) -> bool:
    if event_name == "schedule":
        return True
    return branch == "main"


def as_outcome(conclusion: str | None) -> str | None:
    """Collapse GitHub conclusions to success / failure / ignore."""
    if conclusion in {None, "", "cancelled", "skipped"}:
        return None
    if conclusion == "success":
        return "success"
    return "failure"


def transition(previous: str | None, current: str | None) -> str | None:
    """Return 'failure', 'recovery', or None for an ongoing/quiet state."""
    previous_outcome = as_outcome(previous)
    current_outcome = as_outcome(current)
    if current_outcome is None:
        return None
    if current_outcome == "failure" and previous_outcome != "failure":
        return "failure"
    if current_outcome == "success" and previous_outcome == "failure":
        return "recovery"
    return None


def _early_rounds_pr_info(
    *,
    run: dict[str, Any],
    repo: str,
    branch: str,
    token: str | None,
    runner: Callable[..., subprocess.CompletedProcess[str]] = run_gh,
) -> tuple[int | None, str, str]:
    fallback_title = str(run.get("display_title") or "")
    for pr in run.get("pull_requests") or ():
        number = pr.get("number") if isinstance(pr, dict) else None
        if isinstance(number, int):
            return number, fallback_title, f"https://github.com/{repo}/pull/{number}"
    if branch and "/" in repo:
        owner = repo.split("/", 1)[0]
        listed = runner(
            [
                "api",
                f"repos/{repo}/pulls?head={owner}:{branch}&state=open",
                "--jq",
                ".[0] | {number, title, html_url}",
            ],
            token,
        )
        if listed.returncode == 0:
            try:
                row = json.loads((listed.stdout or "").strip() or "null")
            except json.JSONDecodeError:
                row = None
            if isinstance(row, dict) and isinstance(row.get("number"), int):
                number = row["number"]
                title = str(row.get("title") or fallback_title)
                url = str(row.get("html_url") or f"https://github.com/{repo}/pull/{number}")
                return number, title, url
    return None, fallback_title, ""


def _early_rounds_pr_messages(
    *,
    run: dict[str, Any],
    outcome: str,
    branch: str,
    repo: str,
    token: str | None,
    jobs: str | None,
    runner: Callable[..., subprocess.CompletedProcess[str]],
) -> list[tuple[str, dict[str, Any]]]:
    pr_number, pr_title, pr_url = _early_rounds_pr_info(
        run=run, repo=repo, branch=branch, token=token, runner=runner
    )
    run_id = run.get("id")
    sha = short_sha(str(run.get("head_sha") or ""))
    run_url = str(run.get("html_url") or "")
    pr_label = f"#{pr_number}" if pr_number is not None else "—"
    description = clean_excerpt(pr_title, THREAD_TITLE_CHARS) or None
    target_url = pr_url or run_url or None
    if outcome == "success":
        title = (
            f"Early rounds PR #{pr_number} ready to merge"
            if pr_number is not None
            else "Early rounds PR ready to merge"
        )
        fields = [
            ("PR", pr_label),
            ("CI", "Passed"),
            ("Branch", branch),
            ("Commit", f"`{sha}`"),
        ]
        color = COLOR_SUCCESS
    else:
        if jobs is None and run_id is not None:
            jobs = failed_job_names(repo=repo, run_id=int(run_id), token=token, runner=runner)
        title = (
            f"Early rounds PR #{pr_number} CI failed"
            if pr_number is not None
            else "Early rounds PR CI failed"
        )
        fields = [
            ("PR", pr_label),
            ("Job", jobs or "—"),
            ("Branch", branch),
            ("Commit", f"`{sha}`"),
        ]
        color = COLOR_FAILURE
    return [
        (
            "alerts",
            embed(
                title=title,
                color=color,
                url=target_url,
                fields=fields,
                description=description,
            ),
        )
    ]


def workflow_run_messages(
    event: dict[str, Any],
    *,
    repo: str,
    token: str | None,
    previous: str | None | object = ...,
    jobs: str | None = None,
    runner: Callable[..., subprocess.CompletedProcess[str]] = run_gh,
) -> list[tuple[str, dict[str, Any]]]:
    run = event.get("workflow_run") or {}
    workflow = str(run.get("name") or event.get("workflow", {}).get("name") or "")
    if workflow not in WATCHED_WORKFLOWS:
        return []
    conclusion = str(run.get("conclusion") or "")
    outcome = as_outcome(conclusion)
    if outcome is None:
        return []
    branch = branch_name(str(run.get("head_branch") or ""))
    triggering_event = str(run.get("event") or "")
    if (
        workflow == "CI"
        and triggering_event == "pull_request"
        and branch.startswith(EARLY_ROUNDS_BRANCH_PREFIX)
    ):
        return _early_rounds_pr_messages(
            run=run,
            outcome=outcome,
            branch=branch,
            repo=repo,
            token=token,
            jobs=jobs,
            runner=runner,
        )
    # Manual runs can be read-only. They cannot establish scheduled recovery.
    if workflow == API_USAGE_WORKFLOW and triggering_event != "schedule" and outcome == "success":
        return []
    if not should_watch_workflow_run(triggering_event, branch):
        return []

    run_id = run.get("id")
    sha = short_sha(str(run.get("head_sha") or ""))
    url = str(run.get("html_url") or "")
    if previous is ...:
        previous = previous_meaningful_conclusion(
            repo=repo,
            workflow=workflow,
            branch=branch,
            current_run_id=int(run_id) if run_id is not None else None,
            token=token,
            runner=runner,
        )
    if jobs is None and outcome != "success" and run_id is not None:
        jobs = failed_job_names(repo=repo, run_id=int(run_id), token=token, runner=runner)

    fields = [
        ("Workflow", workflow),
        ("Job", jobs or "—"),
        ("Branch", branch),
        ("Commit", f"`{sha}`"),
        ("Event", triggering_event or "—"),
    ]
    messages: list[tuple[str, dict[str, Any]]] = []
    kind = transition(
        previous if isinstance(previous, str) or previous is None else None,
        conclusion,
    )
    if kind == "failure":
        messages.append(
            (
                "alerts",
                embed(
                    title=f"{workflow} failed",
                    color=COLOR_FAILURE,
                    url=url or None,
                    fields=fields,
                ),
            )
        )
    elif kind == "recovery":
        messages.append(
            (
                "alerts",
                embed(
                    title=f"{workflow} recovered",
                    color=COLOR_SUCCESS,
                    url=url or None,
                    fields=fields,
                ),
            )
        )
    if (
        outcome == "success"
        and workflow in DEPLOY_SUCCESS_WORKFLOWS
        and branch == "main"
        and triggering_event != "schedule"
    ):
        title = (
            "Edge functions deployed"
            if workflow == "Deploy Edge Functions"
            else f"{workflow} succeeded"
        )
        messages.append(
            (
                "deploys",
                embed(title=title, color=COLOR_SUCCESS, url=url or None, fields=fields),
            )
        )
    return messages


def deployment_status_messages(event: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    status = event.get("deployment_status") or {}
    deployment = event.get("deployment") or {}
    state = str(status.get("state") or "")
    if state not in {"success", "failure", "error"}:
        return []
    if not is_production_environment(event):
        return []
    env_name = str(status.get("environment") or deployment.get("environment") or "Production")
    sha = short_sha(str(deployment.get("sha") or ""))
    ref = branch_name(str(deployment.get("ref") or ""))
    url = str(
        status.get("log_url")
        or status.get("target_url")
        or deployment.get("url")
        or ""
    )
    environment_url = str(status.get("environment_url") or "")
    fields = [
        ("Environment", env_name),
        ("Branch", ref),
        ("Commit", f"`{sha}`"),
    ]
    if environment_url:
        fields.append(("URL", environment_url))
    failed = state in {"failure", "error"}
    title = (
        "Vercel production deploy failed"
        if failed
        else "Vercel production deploy succeeded"
    )
    channel = "alerts" if failed else "deploys"
    color = COLOR_FAILURE if failed else COLOR_SUCCESS
    return [(channel, embed(title=title, color=color, url=url or environment_url or None, fields=fields))]


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _renewal_figures(summary: dict[str, Any], prefix: str, name: str) -> str:
    renewed = _num(summary.get(f"{prefix}renewed"))
    prev = _num(summary.get(f"{prefix}prev_schools"))
    if renewed is None or prev is None:
        return ""
    text = f"{name}: {int(renewed)} of {int(prev)} renewed"
    pct = _num(summary.get(f"{prefix}renewal_pct"))
    if pct is not None:
        text += f" ({pct:g}%)"
    floor = _num(summary.get(f"{prefix}floor_pct"))
    if floor is not None:
        text += f" · floor {floor:g}%"
    return text


# (summary flag, summary figure prefix, name) in the order they are reported.
RENEWAL_CHECKS = (
    ("below_floor", "", "one-year"),
    ("two_year_below_floor", "two_year_", "two-year"),
    ("next_below_floor", "next_", "next-year"),
)


def station_failure(station: dict[str, Any]) -> str | None:
    """The one reading of "this result is bad", shared by the title and the
    text: the figures of the first failing check, or None when the summary
    does not show a failure.

    discovery_renewal fails when any of its checks is below its floor
    (one-year, two-year, next-year) or an earlier year with an open alarm is
    still short (`outstanding_below_floor`). finder_stuck_pdf fails when at
    least STUCK_SHARE_FAILURE of its stuck schools are still stuck."""
    summary = station.get("summary")
    if not isinstance(summary, dict):
        return None
    station_id = str(station.get("station_id") or "")
    if station_id == "discovery_renewal":
        for flag, prefix, name in RENEWAL_CHECKS:
            if summary.get(flag) is True:
                return _renewal_figures(summary, prefix, name) or f"{name} below its floor"
        if summary.get("outstanding_below_floor") is True:
            years = str(summary.get("outstanding_years") or "").strip()
            return f"still short: {years}" if years else "an earlier year is still short"
        return None
    if station_id == "finder_stuck_pdf":
        stuck, still = _num(summary.get("stuck")), _num(summary.get("still_stuck"))
        if stuck is not None and still is not None and stuck > 0 and still / stuck >= STUCK_SHARE_FAILURE:
            return f"{int(still)} of {int(stuck)} still stuck"
    if station_id == "scorecard_release_probe":
        if summary.get("update_status") == "update_overdue":
            latest = str(summary.get("latest_release_date") or "").strip()
            loaded = str(summary.get("loaded_release_date") or "").strip()
            if latest and loaded:
                return f"upstream {latest} vs loaded {loaded} (>30d)"
            return "newer College Scorecard release overdue (>30d)"
    return None


def station_result_text(station: dict[str, Any]) -> str:
    """The station's result line: the public JSON's `result_line`, else the
    failing check's figures, else the headline figures from its `summary`,
    else empty."""
    line = str(station.get("result_line") or "")
    if line:
        return line
    failure = station_failure(station)
    if failure:
        return failure
    summary = station.get("summary")
    if not isinstance(summary, dict):
        return ""
    station_id = str(station.get("station_id") or "")
    if station_id == "discovery_renewal":
        return _renewal_figures(summary, "", "one-year")
    if station_id == "finder_stuck_pdf":
        stuck, still = _num(summary.get("stuck")), _num(summary.get("still_stuck"))
        if stuck is not None and still is not None:
            return f"{int(still)} of {int(stuck)} still stuck"
    return ""


def station_shows_failure(station: dict[str, Any]) -> bool:
    """True when the summary's own figures say the result is bad."""
    return station_failure(station) is not None


def station_alert_fields(station: dict[str, Any], now: datetime) -> list[tuple[str, str]]:
    station_id = str(station.get("station_id") or "")
    label, limit_sec = STATION_SLA.get(station_id, ("unknown", 0))
    last = station.get("last_scheduled_finished_at") or station.get("last_finished_at")
    age_text = label
    if limit_sec:
        parsed = parse_time(str(last) if last else None)
        age_text = f"{age_label(str(last), now)} / {label}" if parsed is not None else f"never / {label}"
    fields = [("Station", str(station.get("label") or station_id or "unknown"))]
    result = station_result_text(station) if station_id in RESULT_STATION_TITLES else ""
    if result:
        fields.append(("Result", result))
    fields += [
        ("Last success", age_label(str(last) if last else None, now)),
        ("Age vs limit", age_text),
        ("Status", str(station.get("last_scheduled_status") or station.get("lamp") or "—")),
    ]
    error = str(station.get("error_code") or "")
    if error and error != "none":
        fields.append(("Error", error))
    return fields


def station_clock_is_fresh(station: dict[str, Any], now: datetime) -> bool:
    """True when the station's last finish is within its SLA window."""
    _label, limit_sec = STATION_SLA.get(str(station.get("station_id") or ""), ("", 0))
    last = station.get("last_scheduled_finished_at") or station.get("last_finished_at")
    parsed = parse_time(str(last) if last else None)
    if not limit_sec or parsed is None:
        return False
    return (now - parsed).total_seconds() <= limit_sec


def station_result_title(station: dict[str, Any], now: datetime, *, recovered: bool) -> str | None:
    """A result-shaped title, or None to keep the missed-heartbeat wording.

    Down: the clock is fresh and the last scheduled run reported `ok` with
    figures that show the failure -> "below floor"; a fresh `error` run -> a
    job failure ("... failed"). Anything else (stale clock, missing or
    malformed figures) stays a missed heartbeat. Recovered: the last scheduled
    run is `ok`.
    """
    titles = RESULT_STATION_TITLES.get(str(station.get("station_id") or ""))
    if titles is None:
        return None
    status = str(station.get("last_scheduled_status") or "")
    if recovered:
        return titles[1] if status == "ok" else None
    if not station_clock_is_fresh(station, now):
        return None
    if status == "error":
        return titles[2]
    if status == "ok" and station_shows_failure(station):
        return titles[0]
    return None


def as_of_is_fresh(snapshot: dict[str, Any], now: datetime) -> bool:
    as_of = parse_time(str(snapshot.get("as_of") or "") or None)
    if as_of is None:
        return False
    return (now - as_of).total_seconds() <= BOARD_STALE_SECONDS


def board_unhealthy_reason(snapshot: dict[str, Any], now: datetime) -> str | None:
    if snapshot.get("load_error"):
        return "fetch failed"
    if snapshot.get("activity_load_error"):
        return "activity_load_error"
    as_of = parse_time(str(snapshot.get("as_of") or "") or None)
    if as_of is None:
        return "as_of missing"
    age = (now - as_of).total_seconds()
    if age > BOARD_STALE_SECONDS:
        return f"as_of {age_label(str(snapshot.get('as_of')), now)} old"
    return None


def try_fetch_snapshot(
    url: str,
    fetch_snapshot: Callable[[str], dict[str, Any]],
) -> dict[str, Any]:
    try:
        snapshot = fetch_snapshot(url)
    except Exception as exc:  # noqa: BLE001 — never fail the job
        print(f"::warning::pipeline observation fetch failed: {type(exc).__name__}", file=sys.stderr)
        return dict(FETCH_FAILED_SNAPSHOT)
    if not isinstance(snapshot, dict):
        return dict(FETCH_FAILED_SNAPSHOT)
    return snapshot


def load_pipeline_snapshot(
    url: str,
    *,
    now: datetime,
    fetch_snapshot: Callable[[str], dict[str, Any]],
    sleeper: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Fetch the public board JSON, retrying once if the first copy looks stale.

    Vercel ISR + stale-while-revalidate can return the build-time seed
    (`x-vercel-cache: STALE`) while a fresh copy generates. A query-string
    cache-bust does not change that cache key; waiting and fetching again
    does. After #226 (force-dynamic / no-store) the first fetch is already
    live and the retry is a no-op.
    """
    snapshot = try_fetch_snapshot(url, fetch_snapshot)
    if board_unhealthy_reason(snapshot, now) is None:
        return snapshot
    sleeper(BOARD_RETRY_SLEEP_SEC)
    return try_fetch_snapshot(url, fetch_snapshot)


def board_health_fields(snapshot: dict[str, Any], reason: str, now: datetime) -> list[tuple[str, str]]:
    as_of = str(snapshot.get("as_of") or "")
    return [
        ("Reason", reason),
        ("as_of", age_label(as_of, now) if as_of else "missing"),
        ("activity_load_error", "true" if snapshot.get("activity_load_error") else "false"),
    ]


def pipeline_observation_messages(
    snapshot: dict[str, Any],
    state: dict[str, Any],
    now: datetime,
) -> list[tuple[str, dict[str, Any]]]:
    messages: list[tuple[str, dict[str, Any]]] = []
    reason = board_unhealthy_reason(snapshot, now)
    if reason:
        streak = int(state.get("board_unhealthy_streak") or 0) + 1
        state["board_unhealthy_streak"] = streak
        if streak >= BOARD_UNHEALTHY_STREAK_TO_ALERT and state.get("board") != "down":
            messages.append(
                (
                    "alerts",
                    embed(
                        title="Pipeline observation board is stale",
                        color=COLOR_FAILURE,
                        url=PIPELINE_BOARD_URL,
                        fields=board_health_fields(snapshot, reason, now),
                    ),
                )
            )
            state["board"] = "down"
    else:
        if state.get("board") == "down":
            messages.append(
                (
                    "alerts",
                    embed(
                        title="Pipeline observation board recovered",
                        color=COLOR_SUCCESS,
                        url=PIPELINE_BOARD_URL,
                        fields=board_health_fields(snapshot, "ok", now),
                    ),
                )
            )
        state["board"] = "ok"
        state["board_unhealthy_streak"] = 0

    if not as_of_is_fresh(snapshot, now):
        return messages

    stations_state: dict[str, str] = state.setdefault("stations", {})
    for station in snapshot.get("stations") or []:
        station_id = str(station.get("station_id") or "")
        if not station_id:
            continue
        lamp = str(station.get("lamp") or "")
        previous = stations_state.get(station_id)
        if lamp in ALERT_LAMPS:
            current = "down"
        elif lamp in RECOVERED_LAMPS or previous != "down":
            current = "ok"
        else:
            # down -> late (or capped): still not healthy. Stay down quietly;
            # "recovered" is only for a lamp that is back to ok or running.
            current = "down"
        if previous is None:
            stations_state[station_id] = current
            continue
        if current == "down" and previous != "down":
            messages.append(
                (
                    "alerts",
                    embed(
                        title=station_result_title(station, now, recovered=False)
                        or "Scheduled pipeline heartbeat missed",
                        color=COLOR_FAILURE,
                        url=PIPELINE_BOARD_URL,
                        fields=station_alert_fields(station, now),
                    ),
                )
            )
        elif current == "ok" and previous == "down":
            messages.append(
                (
                    "alerts",
                    embed(
                        title=station_result_title(station, now, recovered=True)
                        or "Scheduled pipeline heartbeat recovered",
                        color=COLOR_SUCCESS,
                        url=PIPELINE_BOARD_URL,
                        fields=station_alert_fields(station, now),
                    ),
                )
            )
        stations_state[station_id] = current
    return messages


def api_usage_staleness_messages(
    run: dict[str, Any] | None,
    state: dict[str, Any],
    now: datetime,
    *,
    workflow: str = API_USAGE_WORKFLOW,
    state_key: str = "api_usage_ingest",
    max_age_hours: int = API_USAGE_MAX_AGE_HOURS,
) -> list[tuple[str, dict[str, Any]]]:
    created = parse_time(str((run or {}).get("createdAt") or ""))
    age_hours = None if created is None else (now - created).total_seconds() / 3600
    stale = age_hours is None or age_hours > max_age_hours
    current = "down" if stale else "ok"
    previous = state.get(state_key, "ok" if state_key == "community_feedback" else None)
    if run is None and previous is None and workflow != API_USAGE_WORKFLOW:
        # Never seen a scheduled run (a workflow added but not yet run).
        # Record nothing, so its first run is not announced as a recovery.
        return []
    if previous is None:
        if not stale:
            state[state_key] = current
            return []
        # The usage job is established. Missing history also warrants an alert.
        previous = "ok"
    state[state_key] = current
    usage = workflow == API_USAGE_WORKFLOW
    if current == previous:
        if not usage or not stale:
            return []
        sent = parse_time(state.get("usage_alert_at"))
        if sent and (now - sent).total_seconds() < 86400:
            return []
    if usage:
        if stale:
            state["usage_alert_at"] = now.isoformat()
        else:
            state.pop("usage_alert_at", None)
    last = "never" if created is None else age_label(str(run.get("createdAt")), now)
    url = str((run or {}).get("url") or PIPELINE_BOARD_URL)
    sha = short_sha(str((run or {}).get("headSha") or ""))
    fields = [
        ("Workflow", workflow),
        ("Last scheduled success" if usage else "Last run", last),
        ("Age vs limit", f"{last} / {max_age_hours}h"),
        ("Commit", f"`{sha}`"),
    ]
    if current == "down":
        if usage:
            fields.append(("Action", "Check API usage ingest now. Logs expire after seven days."))
            url = "https://github.com/bolewood/quadfile/actions/workflows/ops-api-usage-ingest.yml"
        return [
            (
                "alerts",
                embed(
                    title="Scheduled pipeline heartbeat missed",
                    color=COLOR_FAILURE,
                    url=url,
                    fields=fields,
                ),
            )
        ]
    return [
        (
            "alerts",
            embed(
                title="Scheduled pipeline heartbeat recovered",
                color=COLOR_SUCCESS,
                url=url,
                fields=fields,
            )
        )
    ]


def clean_excerpt(text: str | None, limit: int = EXCERPT_CHARS) -> str:
    """Collapse whitespace to single spaces and cut to `limit` chars with an ellipsis."""
    flat = " ".join(str(text or "").split())
    if len(flat) <= limit:
        return flat
    cut = flat[: limit - 1].rstrip()
    space = cut.rfind(" ")
    if space >= limit * 0.6:
        cut = cut[:space].rstrip()
    return cut + "…"


def is_bot_user(user: dict[str, Any]) -> bool:
    login = str(user.get("login") or "")
    return str(user.get("type") or "").lower() == "bot" or login.lower().endswith("[bot]")


def is_external_actor(user: dict[str, Any], association: str | None, *, repo: str) -> bool:
    """True for a human outside the maintainers. Missing association fails open."""
    if str(association or "").upper() in MAINTAINER_ASSOCIATIONS:
        return False
    if is_bot_user(user):
        return False
    login = str(user.get("login") or "").lower()
    owner = repo.split("/", 1)[0].lower()
    if not login or login == owner:
        return False
    return True


def author_label(login: str, association: str | None) -> str:
    assoc = str(association or "").upper()
    if assoc in FIRST_TIME_ASSOCIATIONS:
        return f"@{login} (first-time)"
    if assoc == "CONTRIBUTOR":
        return f"@{login} (contributor)"
    return f"@{login}"


def community_event_messages(
    event_name: str, event: dict[str, Any], *, repo: str
) -> list[tuple[str, dict[str, Any]]]:
    """External (non-maintainer, non-bot) GitHub activity, as one blue #alerts embed.

    Association and author come from the event's own subject (the comment,
    review, PR or issue), never from the thread it sits in.
    """
    action = str(event.get("action") or "")
    issue = event.get("issue") or {}
    pull = event.get("pull_request") or {}
    comment = event.get("comment") or {}
    review = event.get("review") or {}
    state_label: str | None = None

    if event_name == "issues" and action == "opened":
        subject, thread = issue, issue
        title = f"External issue #{issue.get('number')}"
    elif event_name == "issue_comment" and action == "created":
        subject, thread = comment, issue
        where = "PR" if bool(issue.get("pull_request")) else "issue"
        title = f"External comment on {where} #{issue.get('number')}"
    elif event_name == "pull_request_review" and action == "submitted":
        subject, thread = review, pull
        state = str(review.get("state") or "").lower()
        if state == "commented" and not str(review.get("body") or "").strip():
            # Inline comments arrive as their own pull_request_review_comment events.
            return []
        if state and state != "commented":
            state_label = state
        title = f"External review on PR #{pull.get('number')}"
    elif event_name == "pull_request_review_comment" and action == "created":
        subject, thread = comment, pull
        title = f"External review comment on PR #{pull.get('number')}"
    else:
        return []

    user = subject.get("user") or event.get("sender") or {}
    association = subject.get("author_association")
    if not is_external_actor(user, association, repo=repo):
        return []

    fields = [
        ("Author", author_label(str(user.get("login") or ""), association)),
        ("Thread", clean_excerpt(thread.get("title"), THREAD_TITLE_CHARS)),
    ]
    if state_label:
        fields.append(("State", state_label))
    url = subject.get("html_url") or thread.get("html_url") or None
    return [
        (
            "alerts",
            embed(
                title=title,
                color=COLOR_COMMUNITY,
                url=url,
                fields=fields,
                description=clean_excerpt(subject.get("body")) or None,
            ),
        )
    ]


def list_open_pull_requests(
    *,
    repo: str,
    token: str | None,
    runner: Callable[..., subprocess.CompletedProcess[str]] = run_gh,
) -> list[dict[str, Any]] | None:
    """List recently opened PRs for hourly external-PR polling. Returns None on error."""
    listed = runner(
        [
            "api",
            f"repos/{repo}/pulls?state=open&sort=created&direction=desc&per_page=30",
        ],
        token,
    )
    if listed.returncode != 0:
        print("::warning::could not list open pull requests", file=sys.stderr)
        return None
    try:
        rows = json.loads(listed.stdout or "[]")
    except json.JSONDecodeError:
        print("::warning::could not parse open pull requests response", file=sys.stderr)
        return None
    if not isinstance(rows, list):
        return None
    return [row for row in rows if isinstance(row, dict)]


def external_pr_poll_messages(
    pulls: list[dict[str, Any]] | None,
    state: dict[str, Any],
    now: datetime,
    *,
    repo: str,
) -> list[tuple[str, dict[str, Any]]]:
    """Emit one blue #alerts embed per unseen open external PR.

    On a cold state (first run or cache eviction), only external PRs created
    within EXTERNAL_PR_LOOKBACK_HOURS post, while all open external PR numbers
    are recorded so older standing PRs are not spammed.
    """
    if pulls is None:
        return []

    cold_start = "notified_external_prs" not in state
    seen_list: list[int] = list(state.get("notified_external_prs") or [])
    seen_set = set(seen_list)
    messages: list[tuple[str, dict[str, Any]]] = []
    lookback_sec = EXTERNAL_PR_LOOKBACK_HOURS * 3600

    # Process oldest-first so Discord shows multiple new PRs in chronological order.
    for pr in reversed(pulls):
        number = pr.get("number")
        if not isinstance(number, int) or isinstance(number, bool) or number <= 0:
            continue
        user = pr.get("user") or {}
        association = pr.get("author_association")
        if not is_external_actor(user, association, repo=repo):
            continue
        if number in seen_set:
            continue
        seen_set.add(number)
        seen_list.append(number)
        if cold_start:
            created = parse_time(str(pr.get("created_at") or "") or None)
            if created is None or (now - created).total_seconds() > lookback_sec:
                continue
        fields = [
            ("Author", author_label(str(user.get("login") or ""), association)),
            ("Thread", clean_excerpt(pr.get("title"), THREAD_TITLE_CHARS)),
        ]
        messages.append(
            (
                "alerts",
                embed(
                    title=f"External pull request #{number}",
                    color=COLOR_COMMUNITY,
                    url=pr.get("html_url") or None,
                    fields=fields,
                    description=clean_excerpt(pr.get("body")) or None,
                ),
            )
        )

    state["notified_external_prs"] = seen_list[-EXTERNAL_PR_STATE_LIMIT:]
    return messages


def deliver(
    messages: list[tuple[str, dict[str, Any]]],
    *,
    alerts_url: str,
    deploys_url: str,
    dry_run: bool,
) -> int:
    posted = 0
    for channel, body in messages:
        webhook = alerts_url if channel == "alerts" else deploys_url
        label = f"#{channel}"
        if dry_run:
            print(json.dumps({"channel": channel, "embed": body}, sort_keys=True))
            posted += 1
            continue
        if not webhook:
            print(f"discord notify skipped: {label} webhook unset")
            continue
        try:
            post_webhook(webhook, webhook_payload(body))
        except DiscordPostError as exc:
            print(f"::warning::discord post failed ({label}): {exc}", file=sys.stderr)
            continue
        print(f"discord notify posted {label}: {body.get('title')}")
        posted += 1
    if not messages:
        print("discord notify: nothing to post")
    return posted


def post_custom_embed(
    *,
    title: str,
    fields: list[tuple[str, str]],
    url: str | None = None,
    recovered: bool = False,
    dry_run: bool = False,
    webhook_url: str | None = None,
    poster: Callable[[str, dict[str, Any]], None] = post_webhook,
    raise_on_failure: bool = False,
) -> bool:
    """Post one alert (red) or recovery (green) embed to #alerts.

    For tools that decide for themselves when to alert. Never prints the webhook
    URL. A missing DISCORD_ALERTS_WEBHOOK_URL skips the post with a warning. A
    failed post prints an error and returns False, or with `raise_on_failure`
    raises DiscordPostError (its text never includes the URL).
    """
    body = embed(
        title=title,
        color=COLOR_SUCCESS if recovered else COLOR_FAILURE,
        url=url,
        fields=fields,
    )
    if dry_run:
        print(json.dumps({"channel": "alerts", "embed": body}, sort_keys=True))
        return False
    webhook = (
        webhook_url
        if webhook_url is not None
        else os.environ.get("DISCORD_ALERTS_WEBHOOK_URL", "")
    ).strip()
    if not webhook:
        print("::warning::DISCORD_ALERTS_WEBHOOK_URL not set; skipped Discord post")
        return False
    try:
        poster(webhook, webhook_payload(body))
    except DiscordPostError as exc:
        print(f"::error::discord post failed (#alerts): {exc}", file=sys.stderr)
        if raise_on_failure:
            raise
        return False
    print(f"discord notify posted #alerts: {title}")
    return True


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event-name", required=True)
    parser.add_argument("--event-path", type=Path)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY") or "bolewood/quadfile")
    parser.add_argument("--state-path", type=Path, default=Path(".discord-notify-state.json"))
    parser.add_argument("--pipeline-url", default=PIPELINE_JSON_URL)
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args(argv)


def main(
    argv: list[str] | None = None,
    *,
    fetch_snapshot: Callable[[str], dict[str, Any]] = fetch_json,
    runner: Callable[..., subprocess.CompletedProcess[str]] = run_gh,
    now: datetime | None = None,
    sleeper: Callable[[float], None] = time.sleep,
) -> int:
    args = parse_args(argv if argv is not None else sys.argv[1:])
    alerts_url = (os.environ.get("DISCORD_ALERTS_WEBHOOK_URL") or "").strip()
    deploys_url = (os.environ.get("DISCORD_DEPLOYS_WEBHOOK_URL") or "").strip()
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    clock = now or utc_now()
    secrets = [value for value in (alerts_url, deploys_url) if value]

    try:
        messages: list[tuple[str, dict[str, Any]]] = []
        event: dict[str, Any] = {}
        if args.event_path and args.event_path.exists():
            event = load_json(args.event_path)

        if args.event_name == "workflow_run":
            messages = workflow_run_messages(event, repo=args.repo, token=token, runner=runner)
        elif args.event_name == "deployment_status":
            messages = deployment_status_messages(event)
        elif args.event_name in COMMUNITY_EVENTS:
            # Stateless: no state file is read or written for community events.
            messages = community_event_messages(args.event_name, event, repo=args.repo)
        elif args.event_name in {"schedule", "workflow_dispatch"}:
            state = load_state(args.state_path)
            snapshot = load_pipeline_snapshot(
                args.pipeline_url,
                now=clock,
                fetch_snapshot=fetch_snapshot,
                sleeper=sleeper,
            )
            messages.extend(pipeline_observation_messages(snapshot, state, clock))
            for watched, state_key, max_hours in SCHEDULED_RUN_WATCHES:
                latest = latest_scheduled_run(
                    repo=args.repo,
                    workflow=watched,
                    success_only=watched == API_USAGE_WORKFLOW,
                    token=token,
                    runner=runner,
                )
                messages.extend(
                    api_usage_staleness_messages(
                        latest,
                        state,
                        clock,
                        workflow=watched,
                        state_key=state_key,
                        max_age_hours=max_hours,
                    )
                )
            open_prs = list_open_pull_requests(repo=args.repo, token=token, runner=runner)
            messages.extend(external_pr_poll_messages(open_prs, state, clock, repo=args.repo))
        else:
            print(f"discord notify skipped: unsupported event {args.event_name}")
            return 0

        posted = deliver(messages, alerts_url=alerts_url, deploys_url=deploys_url, dry_run=args.dry_run)
        if args.event_name in {"schedule", "workflow_dispatch"} and not args.dry_run:
            # Retain the previous checkpoint on failed delivery so the next poll retries.
            if posted == len(messages):
                save_state(args.state_path, state)
            else:
                print("::warning::Discord delivery incomplete. Retrying on next poll.", file=sys.stderr)
        return 0
    except Exception as exc:  # noqa: BLE001 — notifier must never fail the job
        detail = redact(f"{type(exc).__name__}", secrets)
        print(f"::warning::discord notify failed: {detail}", file=sys.stderr)
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
