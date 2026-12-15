"""Tests for Discord ops notifications."""

from __future__ import annotations

import io
import json
import re
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import yaml

from tools.ops import notify_discord as nd


NOW = datetime(2026, 10, 8, 15, 0, tzinfo=timezone.utc)
WEBHOOK = "https://discord.com/api/webhooks/123/super-secret-token"
REPO = "bolewood/quadfile"


def gh_result(stdout: str = "[]", returncode: int = 0) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(args=["gh"], returncode=returncode, stdout=stdout, stderr="")


def workflow_event(
    *,
    name: str = "CI",
    conclusion: str = "failure",
    branch: str = "main",
    event: str = "push",
    run_id: int = 99,
    sha: str = "abcdef1234567890",
) -> dict:
    return {
        "workflow_run": {
            "name": name,
            "conclusion": conclusion,
            "head_branch": branch,
            "head_sha": sha,
            "event": event,
            "id": run_id,
            "html_url": f"https://github.com/{REPO}/actions/runs/{run_id}",
        }
    }


def deployment_event(
    *,
    state: str = "success",
    environment: str = "Production",
    production: bool = True,
    sha: str = "abcdef1234567890",
    ref: str = "refs/heads/main",
) -> dict:
    return {
        "deployment": {
            "sha": sha,
            "ref": ref,
            "environment": environment,
            "production_environment": production,
        },
        "deployment_status": {
            "state": state,
            "environment": environment,
            "log_url": "https://github.com/bolewood/collegedata-fyi/deployments/1",
            "environment_url": "https://collegedata.fyi",
        },
    }


def gh_user(login: str = "darshilbabel", type_: str = "User") -> dict:
    return {"login": login, "type": type_}


def community_event(
    event_name: str,
    *,
    association: str | None = "NONE",
    user: dict | None = None,
    body: str = "Hello there, the 2024-25 file for Example College is missing.",
    on_pr: bool = False,
    review_state: str = "commented",
    action: str | None = None,
) -> dict:
    """A trimmed GitHub webhook payload; the actor sits on the event's own subject."""
    actor = user if user is not None else gh_user()
    subject: dict = {"user": actor, "body": body}
    if association is not None:
        subject["author_association"] = association
    owner = {"login": "bolewood", "type": "User"}
    issue = {
        "number": 610,
        "title": "Missing CDS for Example College",
        "html_url": f"https://github.com/{REPO}/issues/610",
        "user": owner,
        "author_association": "OWNER",
    }
    pull = {
        "number": 642,
        "title": "Fix acceptance rate copy",
        "html_url": f"https://github.com/{REPO}/pull/642",
        "user": owner,
        "author_association": "OWNER",
    }
    if event_name == "issues":
        issue = {**issue, **subject}
        if association is None:
            issue.pop("author_association")
        return {"action": action or "opened", "issue": issue, "sender": actor}
    if event_name == "issue_comment":
        if on_pr:
            issue = {**issue, "number": 642, "title": pull["title"], "pull_request": {"url": "x"}}
        subject["html_url"] = f"https://github.com/{REPO}/issues/{issue['number']}#issuecomment-1"
        return {"action": action or "created", "issue": issue, "comment": subject, "sender": actor}
    if event_name == "pull_request_target":
        pull = {**pull, "number": 643, "html_url": f"https://github.com/{REPO}/pull/643", **subject}
        if association is None:
            pull.pop("author_association")
        return {"action": action or "opened", "pull_request": pull, "sender": actor}
    if event_name == "pull_request_review":
        subject["state"] = review_state
        subject["html_url"] = f"https://github.com/{REPO}/pull/642#pullrequestreview-7"
        return {"action": action or "submitted", "pull_request": pull, "review": subject, "sender": actor}
    if event_name == "pull_request_review_comment":
        subject["html_url"] = f"https://github.com/{REPO}/pull/642#discussion_r9"
        return {"action": action or "created", "pull_request": pull, "comment": subject, "sender": actor}
    raise ValueError(event_name)


def workflow_doc() -> tuple[str, dict]:
    root = Path(__file__).resolve().parents[2]
    text = (root / ".github" / "workflows" / nd.SELF_WORKFLOW_FILE).read_text(encoding="utf-8")
    return text, yaml.safe_load(text)


# A small evaluator for the GitHub Actions expressions used in the job `if:`:
# literals, property paths, ! && || == != and parentheses, plus contains,
# endsWith and fromJSON. Semantics follow the Actions docs: && and || return
# an operand, missing properties are null, and string comparison ignores case.
_GHA_TOKEN = re.compile(
    r"\s*(?:(?P<str>'(?:[^']|'')*')|(?P<op>&&|\|\||==|!=|!|\(|\)|,)"
    r"|(?P<ident>[A-Za-z_][A-Za-z0-9_\-]*(?:\.[A-Za-z_][A-Za-z0-9_\-]*)*))"
)


def _gha_tokens(text: str) -> list[tuple[str, str]]:
    tokens: list[tuple[str, str]] = []
    pos = 0
    text = text.strip()
    while pos < len(text):
        match = _GHA_TOKEN.match(text, pos)
        if not match or match.end() == pos:
            raise ValueError(f"cannot parse expression at: {text[pos:pos + 30]!r}")
        pos = match.end()
        kind = match.lastgroup or ""
        tokens.append((kind, match.group(kind)))
        while pos < len(text) and text[pos].isspace():
            pos += 1
    return tokens


def gha_truthy(value: object) -> bool:
    return value not in (None, False, 0, "")


def _gha_equal(left: object, right: object) -> bool:
    if isinstance(left, str) and isinstance(right, str):
        return left.lower() == right.lower()
    return left == right and type(left) is type(right)


def eval_gha_expression(text: str, context: dict) -> object:
    tokens = _gha_tokens(text)
    pos = 0

    def peek() -> tuple[str, str] | None:
        return tokens[pos] if pos < len(tokens) else None

    def take(value: str | None = None) -> tuple[str, str]:
        nonlocal pos
        token = tokens[pos]
        if value is not None and token[1] != value:
            raise ValueError(f"expected {value!r}, got {token[1]!r}")
        pos += 1
        return token

    def parse_or() -> object:
        value = parse_and()
        while peek() == ("op", "||"):
            take()
            right = parse_and()
            value = value if gha_truthy(value) else right
        return value

    def parse_and() -> object:
        value = parse_compare()
        while peek() == ("op", "&&"):
            take()
            right = parse_compare()
            value = right if gha_truthy(value) else value
        return value

    def parse_compare() -> object:
        value = parse_unary()
        while peek() in (("op", "=="), ("op", "!=")):
            op = take()[1]
            right = parse_unary()
            equal = _gha_equal(value, right)
            value = equal if op == "==" else not equal
        return value

    def parse_unary() -> object:
        if peek() == ("op", "!"):
            take()
            return not gha_truthy(parse_unary())
        return parse_primary()

    def parse_primary() -> object:
        kind, value = take()
        if kind == "str":
            return value[1:-1].replace("''", "'")
        if (kind, value) == ("op", "("):
            inner = parse_or()
            take(")")
            return inner
        if kind != "ident":
            raise ValueError(f"unexpected token {value!r}")
        if value in ("true", "false"):
            return value == "true"
        if value == "null":
            return None
        if peek() == ("op", "("):
            take()
            args = []
            if peek() != ("op", ")"):
                args.append(parse_or())
                while peek() == ("op", ","):
                    take()
                    args.append(parse_or())
            take(")")
            return _gha_call(value, args)
        current: object = context
        for part in value.split("."):
            current = current.get(part) if isinstance(current, dict) else None
        return current

    result = parse_or()
    if pos != len(tokens):
        raise ValueError(f"trailing tokens: {tokens[pos:]}")
    return result


def _gha_call(name: str, args: list) -> object:
    if name == "fromJSON":
        return json.loads(args[0])
    if name == "contains":
        haystack, needle = args
        if isinstance(haystack, list):
            return any(_gha_equal(item, needle) for item in haystack)
        return str(needle or "").lower() in str(haystack or "").lower()
    if name == "endsWith":
        return str(args[0] or "").lower().endswith(str(args[1] or "").lower())
    raise ValueError(f"unsupported function {name}")


class NotifyDiscordTests(unittest.TestCase):
    def test_watched_workflows_match_checked_in_names(self) -> None:
        root = Path(__file__).resolve().parents[2]
        workflows = root / ".github" / "workflows"
        names: dict[str, str] = {}
        for path in workflows.glob("*.yml"):
            first_name = None
            for line in path.read_text(encoding="utf-8").splitlines():
                if line.startswith("name:"):
                    first_name = line.split(":", 1)[1].strip().strip('"')
                    break
            self.assertIsNotNone(first_name, path.name)
            names[path.name] = first_name or ""

        notify = (workflows / nd.SELF_WORKFLOW_FILE).read_text(encoding="utf-8")
        self.assertIn("secrets.DISCORD_ALERTS_WEBHOOK_URL", notify)
        self.assertIn("secrets.DISCORD_DEPLOYS_WEBHOOK_URL", notify)
        self.assertNotIn("echo \"$DISCORD_", notify)
        self.assertIn("github.event_name != 'deployment_status'", notify)
        self.assertIn("production_environment == true", notify)
        for display, filename in nd.WATCHED_WORKFLOWS.items():
            self.assertEqual(names[filename], display, filename)
            self.assertTrue((workflows / filename).is_file())
            self.assertIn(f"- {display}", notify)

        for path in workflows.glob("*.yml"):
            if path.name == nd.SELF_WORKFLOW_FILE:
                continue
            if path.name.startswith("ops-") or path.name in {
                "ci.yml",
                "deploy-edge-functions.yml",
                "ipeds-release-probe.yml",
                "scorecard-release-probe.yml",
            }:
                self.assertIn(path.name, nd.WATCHED_WORKFLOWS.values(), path.name)

    def test_workflow_run_failure_on_main_posts_alert(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(),
            repo=REPO,
            token=None,
            previous="success",
            jobs="Python unit tests",
        )
        self.assertEqual(len(messages), 1)
        channel, body = messages[0]
        self.assertEqual(channel, "alerts")
        self.assertEqual(body["title"], "CI failed")
        self.assertEqual(body["color"], nd.COLOR_FAILURE)
        self.assertEqual(body["author"]["name"], "Quadfile")
        names = {field["name"]: field["value"] for field in body["fields"]}
        self.assertEqual(names["Workflow"], "CI")
        self.assertEqual(names["Job"], "Python unit tests")
        self.assertEqual(names["Branch"], "main")
        self.assertEqual(names["Commit"], "`abcdef1`")
        self.assertIn("/actions/runs/99", body["url"])

    def test_workflow_run_repeat_failure_is_quiet(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(),
            repo=REPO,
            token=None,
            previous="failure",
            jobs="Python unit tests",
        )
        self.assertEqual(messages, [])

    def test_workflow_run_recovery_posts_green_alert(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(conclusion="success"),
            repo=REPO,
            token=None,
            previous="failure",
            jobs="",
        )
        channels = [channel for channel, _ in messages]
        self.assertIn("alerts", channels)
        self.assertIn("deploys", channels)
        alert = next(body for channel, body in messages if channel == "alerts")
        self.assertEqual(alert["title"], "CI recovered")
        self.assertEqual(alert["color"], nd.COLOR_SUCCESS)

    def test_workflow_run_ci_success_on_main_posts_deploys(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(conclusion="success"),
            repo=REPO,
            token=None,
            previous="success",
            jobs="",
        )
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0][0], "deploys")
        self.assertEqual(messages[0][1]["title"], "CI succeeded")
        self.assertEqual(messages[0][1]["color"], nd.COLOR_SUCCESS)

    def test_workflow_run_edge_deploy_success_uses_deploy_copy(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(name="Deploy Edge Functions", conclusion="success"),
            repo=REPO,
            token=None,
            previous="success",
            jobs="",
        )
        self.assertEqual(messages[0][1]["title"], "Edge functions deployed")

    def test_scheduled_ops_success_does_not_spam_deploys(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(
                name="Ops headless archive",
                conclusion="success",
                event="schedule",
            ),
            repo=REPO,
            token=None,
            previous="success",
            jobs="",
        )
        self.assertEqual(messages, [])

    def test_scheduled_ci_success_does_not_spam_deploys(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(
                name="CI",
                conclusion="success",
                event="schedule",
            ),
            repo=REPO,
            token=None,
            previous="success",
            jobs="",
        )
        self.assertEqual(messages, [])
        failing = nd.workflow_run_messages(
            workflow_event(
                name="CI",
                conclusion="failure",
                event="schedule",
            ),
            repo=REPO,
            token=None,
            previous="success",
            jobs="Tier 2 field map tests (shard 4/4)",
        )
        self.assertEqual(failing[0][0], "alerts")
        self.assertEqual(failing[0][1]["title"], "CI failed")

    def test_pull_request_ci_is_ignored(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(branch="cursor/discord-ops-alerts-6f0a", event="pull_request"),
            repo=REPO,
            token=None,
            previous="success",
            jobs="Python unit tests",
        )
        self.assertEqual(messages, [])

    def test_early_rounds_pr_ci_success_posts_ready_to_merge_alert(self) -> None:
        event = workflow_event(branch="early-rounds/update-2026-12-10-0523", conclusion="success", event="pull_request")
        event["workflow_run"]["pull_requests"] = [{"number": 674}]
        event["workflow_run"]["display_title"] = "Early rounds update: UNC (Dec 9, 2026)"
        messages = nd.workflow_run_messages(event, repo=REPO, token=None)
        self.assertEqual(len(messages), 1)
        channel, body = messages[0]
        self.assertEqual(channel, "alerts")
        self.assertEqual(body["title"], "Early rounds PR #674 ready to merge")
        self.assertEqual(body["color"], nd.COLOR_SUCCESS)
        self.assertEqual(body["url"], f"https://github.com/{REPO}/pull/674")
        self.assertEqual(body["description"], "Early rounds update: UNC (Dec 9, 2026)")
        fields = {field["name"]: field["value"] for field in body["fields"]}
        self.assertEqual(fields["PR"], "#674")
        self.assertEqual(fields["CI"], "Passed")
        self.assertEqual(fields["Branch"], "early-rounds/update-2026-12-10-0523")

    def test_early_rounds_pr_ci_failure_posts_red_alert(self) -> None:
        event = workflow_event(branch="early-rounds/update-2026-12-10-0523", conclusion="failure", event="pull_request")
        event["workflow_run"]["pull_requests"] = [{"number": 674}]
        event["workflow_run"]["display_title"] = "Early rounds update: UNC (Dec 9, 2026)"
        messages = nd.workflow_run_messages(event, repo=REPO, token=None, jobs="Next.js build")
        self.assertEqual(len(messages), 1)
        channel, body = messages[0]
        self.assertEqual(channel, "alerts")
        self.assertEqual(body["title"], "Early rounds PR #674 CI failed")
        self.assertEqual(body["color"], nd.COLOR_FAILURE)
        self.assertEqual(body["url"], f"https://github.com/{REPO}/pull/674")
        fields = {field["name"]: field["value"] for field in body["fields"]}
        self.assertEqual(fields["Job"], "Next.js build")

    def test_early_rounds_pr_ci_success_falls_back_to_pr_lookup(self) -> None:
        event = workflow_event(branch="early-rounds/update-2026-12-10-0523", conclusion="success", event="pull_request")
        event["workflow_run"]["pull_requests"] = []
        calls: list[list[str]] = []

        def fake_runner(args: list[str], _token: str | None) -> subprocess.CompletedProcess[str]:
            calls.append(args)
            return gh_result(
                json.dumps(
                    {
                        "number": 674,
                        "title": "Early rounds update: UNC (Dec 9, 2026)",
                        "html_url": f"https://github.com/{REPO}/pull/674",
                    }
                )
            )

        messages = nd.workflow_run_messages(event, repo=REPO, token="tok", runner=fake_runner)
        self.assertEqual(len(calls), 1)
        self.assertIn("pulls?head=bolewood:early-rounds/update-2026-12-10-0523&state=open", calls[0][1])
        self.assertEqual(messages[0][1]["title"], "Early rounds PR #674 ready to merge")
        self.assertEqual(messages[0][1]["url"], f"https://github.com/{REPO}/pull/674")
        self.assertEqual(messages[0][1]["description"], "Early rounds update: UNC (Dec 9, 2026)")

    def test_early_rounds_pr_ci_cancelled_is_ignored(self) -> None:
        event = workflow_event(branch="early-rounds/update-2026-12-10-0523", conclusion="cancelled", event="pull_request")
        event["workflow_run"]["pull_requests"] = [{"number": 674}]
        self.assertEqual(nd.workflow_run_messages(event, repo=REPO, token=None), [])

    def test_timed_out_run_is_a_failure(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(conclusion="timed_out"),
            repo=REPO,
            token=None,
            previous="success",
            jobs="Drain pending extraction rows",
        )
        self.assertEqual(messages[0][0], "alerts")
        self.assertEqual(messages[0][1]["title"], "CI failed")

    def test_cancelled_run_is_ignored(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(conclusion="cancelled"),
            repo=REPO,
            token=None,
            previous="success",
            jobs="",
        )
        self.assertEqual(messages, [])

    def test_scheduled_failure_on_default_branch_alerts(self) -> None:
        messages = nd.workflow_run_messages(
            workflow_event(name="API usage ingest", event="schedule"),
            repo=REPO,
            token=None,
            previous=None,
            jobs="Ingest gateway logs",
        )
        self.assertEqual(messages[0][0], "alerts")
        self.assertEqual(messages[0][1]["title"], "API usage ingest failed")

    def test_dispatch_cannot_recover_usage_or_reset_scheduled_failure_history(self):
        event = workflow_event(name=nd.API_USAGE_WORKFLOW, event="workflow_dispatch", conclusion="success")
        self.assertEqual(nd.workflow_run_messages(event, repo=REPO, token=None, previous="failure"), [])

        def scheduled_only(args, token):
            self.assertEqual(args[args.index("--event") + 1], "schedule")
            return gh_result('[{"databaseId": 98, "status": "completed", "conclusion": "failure"}]')

        event["workflow_run"]["event"] = "schedule"
        actual = nd.workflow_run_messages(event, repo=REPO, token=None, runner=scheduled_only)
        self.assertEqual(actual[0][1]["title"], "API usage ingest recovered")

    def test_preview_deployment_is_ignored(self) -> None:
        messages = nd.deployment_status_messages(
            deployment_event(environment="Preview", production=False, state="failure")
        )
        self.assertEqual(messages, [])

    def test_production_deploy_success_goes_to_deploys(self) -> None:
        messages = nd.deployment_status_messages(deployment_event())
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0][0], "deploys")
        self.assertEqual(messages[0][1]["title"], "Vercel production deploy succeeded")
        self.assertEqual(messages[0][1]["color"], nd.COLOR_SUCCESS)

    def test_production_deploy_failure_goes_to_alerts(self) -> None:
        messages = nd.deployment_status_messages(deployment_event(state="failure"))
        self.assertEqual(messages[0][0], "alerts")
        self.assertEqual(messages[0][1]["title"], "Vercel production deploy failed")
        self.assertEqual(messages[0][1]["color"], nd.COLOR_FAILURE)

    def test_pipeline_observation_baselines_without_spamming(self) -> None:
        snapshot = {
            "as_of": NOW.isoformat().replace("+00:00", "Z"),
            "activity_load_error": False,
            "strip": {"lamp": "down"},
            "stations": [
                {
                    "station_id": "archive_process",
                    "label": "Process",
                    "lamp": "down",
                    "last_scheduled_finished_at": "2026-10-08T10:00:00Z",
                    "last_scheduled_status": "error",
                    "error_code": "job_failed",
                }
            ],
        }
        state: dict = {"stations": {}}
        self.assertEqual(nd.pipeline_observation_messages(snapshot, state, NOW), [])
        self.assertEqual(state["stations"]["archive_process"], "down")

    def test_stale_seed_does_not_baseline_or_alert_stations(self) -> None:
        snapshot = {
            "as_of": "2026-10-06T16:24:30.330Z",
            "activity_load_error": True,
            "strip": {"lamp": "down", "text": "10 stations overdue · Finder no heartbeat"},
            "stations": [
                {
                    "station_id": "archive_process",
                    "label": "Process",
                    "lamp": "down",
                    "last_scheduled_status": "never",
                    "last_scheduled_finished_at": None,
                }
            ],
        }
        state: dict = {"stations": {}}
        self.assertEqual(nd.pipeline_observation_messages(snapshot, state, NOW), [])
        self.assertNotIn("archive_process", state["stations"])
        self.assertEqual(state["board_unhealthy_streak"], 1)
        self.assertNotEqual(state.get("board"), "down")

    def test_board_health_alerts_on_second_unhealthy_poll_and_recovers(self) -> None:
        stale = {
            "as_of": "2026-10-06T16:24:30.330Z",
            "activity_load_error": True,
            "stations": [],
        }
        state: dict = {"stations": {}}
        self.assertEqual(nd.pipeline_observation_messages(stale, state, NOW), [])
        second = nd.pipeline_observation_messages(stale, state, NOW)
        self.assertEqual(len(second), 1)
        self.assertEqual(second[0][1]["title"], "Pipeline observation board is stale")
        self.assertEqual(second[0][1]["color"], nd.COLOR_FAILURE)
        self.assertEqual(state["board"], "down")
        self.assertEqual(nd.pipeline_observation_messages(stale, state, NOW), [])
        fresh = {
            "as_of": NOW.isoformat().replace("+00:00", "Z"),
            "activity_load_error": False,
            "stations": [],
        }
        recovered = nd.pipeline_observation_messages(fresh, state, NOW)
        self.assertEqual(recovered[0][1]["title"], "Pipeline observation board recovered")
        self.assertEqual(state["board"], "ok")
        self.assertEqual(state["board_unhealthy_streak"], 0)

    def test_retry_then_fresh_does_not_alert(self) -> None:
        stale = {
            "as_of": "2026-10-06T16:24:30.330Z",
            "activity_load_error": True,
            "stations": [
                {
                    "station_id": "archive_process",
                    "label": "Process",
                    "lamp": "down",
                    "last_scheduled_status": "never",
                }
            ],
        }
        fresh = {
            "as_of": NOW.isoformat().replace("+00:00", "Z"),
            "activity_load_error": False,
            "stations": [
                {
                    "station_id": "archive_process",
                    "label": "Process",
                    "lamp": "ok",
                    "last_scheduled_status": "ok",
                    "last_scheduled_finished_at": "2026-10-08T15:50:00Z",
                }
            ],
        }
        fetches = [stale, fresh]
        slept: list[float] = []

        def fetch(_url: str) -> dict:
            return fetches.pop(0)

        snapshot = nd.load_pipeline_snapshot(
            nd.PIPELINE_JSON_URL,
            now=NOW,
            fetch_snapshot=fetch,
            sleeper=slept.append,
        )
        self.assertEqual(slept, [nd.BOARD_RETRY_SLEEP_SEC])
        self.assertEqual(snapshot["as_of"], fresh["as_of"])
        state: dict = {"stations": {}}
        self.assertEqual(nd.pipeline_observation_messages(snapshot, state, NOW), [])
        self.assertEqual(state["stations"]["archive_process"], "ok")
        self.assertEqual(state.get("board_unhealthy_streak", 0), 0)

    def test_pipeline_observation_posts_first_down_and_skips_repeat(self) -> None:
        snapshot = {
            "as_of": NOW.isoformat().replace("+00:00", "Z"),
            "activity_load_error": False,
            "strip": {"lamp": "down"},
            "stations": [
                {
                    "station_id": "archive_process",
                    "label": "Process",
                    "lamp": "down",
                    "last_scheduled_finished_at": "2026-10-08T10:00:00Z",
                    "last_scheduled_status": "error",
                    "error_code": "job_failed",
                }
            ],
        }
        state: dict = {"stations": {"archive_process": "ok", "_board": "ok"}}
        first = nd.pipeline_observation_messages(snapshot, state, NOW)
        self.assertEqual(len(first), 1)
        self.assertEqual(first[0][1]["title"], "Scheduled pipeline heartbeat missed")
        names = {field["name"]: field["value"] for field in first[0][1]["fields"]}
        self.assertEqual(names["Station"], "Process")
        self.assertIn("2h", names["Age vs limit"])
        repeat = nd.pipeline_observation_messages(snapshot, state, NOW)
        self.assertEqual(repeat, [])
        snapshot["stations"][0]["lamp"] = "ok"
        recovered = nd.pipeline_observation_messages(snapshot, state, NOW)
        self.assertEqual(recovered[0][1]["title"], "Scheduled pipeline heartbeat recovered")
        self.assertEqual(recovered[0][1]["color"], nd.COLOR_SUCCESS)

    def test_first_poll_alerts_on_a_stale_run_and_baselines_a_fresh_one(self) -> None:
        stale_run = {
            "createdAt": (NOW - timedelta(hours=10)).isoformat().replace("+00:00", "Z"),
            "url": "https://github.com/bolewood/collegedata-fyi/actions/runs/1",
            "headSha": "fff1111",
        }
        state: dict = {"stations": {}}
        first = nd.api_usage_staleness_messages(stale_run, state, NOW)
        self.assertEqual(first[0][1]["title"], "Scheduled pipeline heartbeat missed")
        self.assertEqual(state["api_usage_ingest"], "down")
        self.assertEqual(nd.api_usage_staleness_messages(stale_run, state, NOW), [])
        fresh = dict(stale_run, createdAt=(NOW - timedelta(hours=1)).isoformat().replace("+00:00", "Z"))
        state = {"stations": {}}
        self.assertEqual(nd.api_usage_staleness_messages(fresh, state, NOW), [])
        self.assertEqual(state["api_usage_ingest"], "ok")

    def test_api_usage_staleness_first_miss_and_recovery(self) -> None:
        state: dict = {"stations": {}, "api_usage_ingest": "ok"}
        stale_run = {
            "createdAt": (NOW - timedelta(hours=10)).isoformat().replace("+00:00", "Z"),
            "url": "https://github.com/bolewood/collegedata-fyi/actions/runs/1",
            "headSha": "fff1111",
        }
        missed = nd.api_usage_staleness_messages(stale_run, state, NOW)
        self.assertEqual(missed[0][1]["title"], "Scheduled pipeline heartbeat missed")
        self.assertEqual(nd.api_usage_staleness_messages(stale_run, state, NOW), [])
        fresh = {
            "createdAt": (NOW - timedelta(minutes=20)).isoformat().replace("+00:00", "Z"),
            "url": "https://github.com/bolewood/collegedata-fyi/actions/runs/2",
            "headSha": "abc2222",
        }
        recovered = nd.api_usage_staleness_messages(fresh, state, NOW)
        self.assertEqual(recovered[0][1]["title"], "Scheduled pipeline heartbeat recovered")

    def _station(self, station_id="discovery_renewal", lamp="down", status="ok",
                 finished=None, summary=None, **extra) -> dict:
        # Shaped like toPublicJson: station.summary holds the heartbeat figures.
        return {
            "station_id": station_id, "label": "Discovery renewal", "lamp": lamp,
            "last_scheduled_finished_at": (finished or NOW - timedelta(hours=2)).isoformat(),
            "last_scheduled_status": status,
            "summary": summary if summary is not None else {
                "renewed": 364, "prev_schools": 479, "renewal_pct": 76, "floor_pct": 82.5,
                "below_floor": True},
            **extra,
        }

    def _poll(self, station: dict, previous: str = "ok") -> list:
        snapshot = {"as_of": NOW.isoformat(), "strip": {}, "stations": [station]}
        state: dict = {"stations": {station["station_id"]: previous}}
        return nd.pipeline_observation_messages(snapshot, state, NOW)

    def test_down_to_late_is_not_a_recovery(self) -> None:
        state: dict = {"stations": {"finder_stuck_pdf": "down"}}

        def poll(lamp: str) -> list:
            station = self._station(station_id="finder_stuck_pdf", lamp=lamp, summary={"stuck": 78, "still_stuck": 70},
                                    finished=NOW - timedelta(days=3))
            snapshot = {"as_of": NOW.isoformat(), "strip": {}, "stations": [station]}
            return nd.pipeline_observation_messages(snapshot, state, NOW)

        self.assertEqual(poll("late"), [])  # not "recovered"
        self.assertEqual(poll("capped"), [])
        self.assertEqual(state["stations"]["finder_stuck_pdf"], "down")
        self.assertEqual(poll("down"), [])  # still the same outage: no second alert
        self.assertEqual(poll("run"), [])  # a restarted job may fail again: not recovered
        back = poll("ok")
        self.assertEqual(len(back), 1)
        self.assertEqual(back[0][1]["color"], nd.COLOR_SUCCESS)
        self.assertEqual(poll("late"), [])  # a healthy station going late is not announced
        self.assertEqual(poll("run"), [])

    def _renewal_down(self, summary: dict) -> dict:
        out = self._poll(self._station(summary=summary))
        return {"title": out[0][1]["title"],
                "fields": {f["name"]: f["value"] for f in out[0][1]["fields"]}}

    def test_every_renewal_check_counts_as_a_result_failure_with_its_own_figures(self) -> None:
        healthy = {"below_floor": False, "two_year_below_floor": False, "next_below_floor": None,
                   "outstanding_below_floor": False}
        next_only = self._renewal_down({
            **healthy, "next_below_floor": True, "next_renewed": 40, "next_prev_schools": 417,
            "next_renewal_pct": 9.6, "next_floor_pct": 50.7})
        self.assertEqual(next_only["title"], "Discovery renewal below floor")
        self.assertEqual(next_only["fields"]["Result"], "next-year: 40 of 417 renewed (9.6%) · floor 50.7%")
        two_only = self._renewal_down({
            **healthy, "two_year_below_floor": True, "two_year_renewed": 377,
            "two_year_prev_schools": 536, "two_year_renewal_pct": 70.3, "two_year_floor_pct": 74.5,
            "renewed": 410, "prev_schools": 479})
        self.assertEqual(two_only["title"], "Discovery renewal below floor")
        self.assertEqual(two_only["fields"]["Result"], "two-year: 377 of 536 renewed (70.3%) · floor 74.5%")
        outstanding = self._renewal_down({
            **healthy, "outstanding_below_floor": True, "outstanding_years": "2025-26"})
        self.assertEqual(outstanding["title"], "Discovery renewal below floor")
        self.assertEqual(outstanding["fields"]["Result"], "still short: 2025-26")

    def test_the_first_failing_check_leads_and_healthy_summaries_show_the_headline(self) -> None:
        both = self._renewal_down({"below_floor": True, "renewed": 364, "prev_schools": 479,
                                   "two_year_below_floor": True, "two_year_renewed": 377,
                                   "two_year_prev_schools": 536})
        self.assertTrue(both["fields"]["Result"].startswith("one-year: 364 of 479"))
        self.assertFalse(nd.station_shows_failure(self._station(summary={"below_floor": False})))
        text = nd.station_result_text(self._station(summary={
            "below_floor": False, "renewed": 410, "prev_schools": 479, "renewal_pct": 85.6, "floor_pct": 82.5}))
        self.assertEqual(text, "one-year: 410 of 479 renewed (85.6%) · floor 82.5%")

    def test_down_to_ok_still_recovers(self) -> None:
        state: dict = {"stations": {"finder_brave": "down"}}
        station = self._station(station_id="finder_brave", lamp="ok")
        snapshot = {"as_of": NOW.isoformat(), "strip": {}, "stations": [station]}
        out = nd.pipeline_observation_messages(snapshot, state, NOW)
        self.assertEqual(out[0][1]["title"], "Scheduled pipeline heartbeat recovered")

    def test_result_title_with_text_derived_from_the_public_summary(self) -> None:
        down = self._poll(self._station())
        self.assertEqual(down[0][1]["title"], "Discovery renewal below floor")
        names = [f["name"] for f in down[0][1]["fields"]]
        self.assertEqual(len(names), len(set(names)))
        self.assertIn("Last success", names)
        fields = {f["name"]: f["value"] for f in down[0][1]["fields"]}
        self.assertEqual(fields["Result"], "one-year: 364 of 479 renewed (76%) · floor 82.5%")
        self.assertIn("/ 36h", fields["Age vs limit"])
        self.assertEqual(names[:2], ["Station", "Result"])

    def test_result_line_wins_over_derived_text(self) -> None:
        down = self._poll(self._station(result_line="364 of 479 renewed (76%) · floor 82%"))
        fields = {f["name"]: f["value"] for f in down[0][1]["fields"]}
        self.assertEqual(fields["Result"], "364 of 479 renewed (76%) · floor 82%")

    def test_result_recovery_title(self) -> None:
        back = self._poll(self._station(lamp="ok", summary={"below_floor": False, "renewed": 410, "prev_schools": 479}),
                          previous="down")
        self.assertEqual(back[0][1]["title"], "Discovery renewal recovered")

    def test_fresh_error_run_is_a_failure_not_below_floor(self) -> None:
        down = self._poll(self._station(status="error", summary={}))
        self.assertEqual(down[0][1]["title"], "Discovery renewal failed")

    def test_missing_or_ambiguous_figures_stay_a_missed_heartbeat(self) -> None:
        for summary in ({}, {"below_floor": None}, {"below_floor": False}, {"renewed": 1}):
            down = self._poll(self._station(summary=summary))
            self.assertEqual(down[0][1]["title"], "Scheduled pipeline heartbeat missed", summary)
        stale = self._poll(self._station(finished=NOW - timedelta(hours=60)))
        self.assertEqual(stale[0][1]["title"], "Scheduled pipeline heartbeat missed")
        other = self._poll(self._station(station_id="finder_brave"))
        self.assertEqual(other[0][1]["title"], "Scheduled pipeline heartbeat missed")

    def test_stuck_pdf_title_needs_the_share_from_the_summary(self) -> None:
        def stuck(summary):
            return self._poll(self._station(station_id="finder_stuck_pdf", summary=summary,
                                            finished=NOW - timedelta(days=3)))
        self.assertEqual(stuck({"stuck": 78, "still_stuck": 71})[0][1]["title"], "Stuck PDFs mostly still stuck")
        self.assertEqual(stuck({"stuck": 78, "still_stuck": 30})[0][1]["title"], "Scheduled pipeline heartbeat missed")
        self.assertEqual(stuck({"stuck": 0, "still_stuck": 0})[0][1]["title"], "Scheduled pipeline heartbeat missed")

    def test_discovery_renewal_staleness_alerts_once_then_recovers(self) -> None:
        state: dict = {"stations": {}, "discovery_renewal": "ok"}
        kwargs = {
            "workflow": nd.DISCOVERY_RENEWAL_WORKFLOW,
            "state_key": "discovery_renewal",
            "max_age_hours": nd.DISCOVERY_RENEWAL_MAX_AGE_HOURS,
        }
        # 30h old is fine for a daily job; 40h is a miss.
        ok_run = {"createdAt": (NOW - timedelta(hours=30)).isoformat().replace("+00:00", "Z"), "url": "u", "headSha": "abc1234"}
        self.assertEqual(nd.api_usage_staleness_messages(ok_run, state, NOW, **kwargs), [])
        stale_run = {"createdAt": (NOW - timedelta(hours=40)).isoformat().replace("+00:00", "Z"), "url": "u", "headSha": "abc1234"}
        missed = nd.api_usage_staleness_messages(stale_run, state, NOW, **kwargs)
        self.assertEqual(len(missed), 1)
        self.assertEqual(missed[0][1]["title"], "Scheduled pipeline heartbeat missed")
        fields = {f["name"]: f["value"] for f in missed[0][1]["fields"]}
        self.assertEqual(fields["Workflow"], "Ops discovery renewal")
        self.assertIn("/ 36h", fields["Age vs limit"])
        # Still stale: no repeat.
        self.assertEqual(nd.api_usage_staleness_messages(stale_run, state, NOW, **kwargs), [])
        # A fresh run: one recovery.
        fresh = {"createdAt": (NOW - timedelta(hours=2)).isoformat().replace("+00:00", "Z"), "url": "u", "headSha": "abc1234"}
        recovered = nd.api_usage_staleness_messages(fresh, state, NOW, **kwargs)
        self.assertEqual(recovered[0][1]["title"], "Scheduled pipeline heartbeat recovered")
        self.assertEqual(state["discovery_renewal"], "ok")

    def test_discovery_renewal_never_run_is_not_announced_as_a_recovery_later(self) -> None:
        state: dict = {"stations": {}}
        kwargs = {"workflow": nd.DISCOVERY_RENEWAL_WORKFLOW, "state_key": "discovery_renewal",
                  "max_age_hours": 36}
        self.assertEqual(nd.api_usage_staleness_messages(None, state, NOW, **kwargs), [])
        self.assertNotIn("discovery_renewal", state)
        first = {"createdAt": (NOW - timedelta(hours=1)).isoformat().replace("+00:00", "Z"), "url": "u", "headSha": "abc1234"}
        self.assertEqual(nd.api_usage_staleness_messages(first, state, NOW, **kwargs), [])
        self.assertEqual(state["discovery_renewal"], "ok")

    def test_deleted_workflow_that_was_ok_alerts(self) -> None:
        state: dict = {"stations": {}, "discovery_renewal": "ok"}
        out = nd.api_usage_staleness_messages(
            None, state, NOW, workflow=nd.DISCOVERY_RENEWAL_WORKFLOW,
            state_key="discovery_renewal", max_age_hours=36)
        self.assertEqual(len(out), 1)

    def test_state_round_trip_keeps_every_watched_workflow_key(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "state.json"
            path.write_text(json.dumps({"stations": {}, "api_usage_ingest": "down", "discovery_renewal": "ok"}))
            loaded = nd.load_state(path)
            self.assertEqual(loaded["api_usage_ingest"], "down")
            self.assertEqual(loaded["discovery_renewal"], "ok")

    def test_usage_reminder_retries_and_waits_for_success(self):
        def runner(args, token):
            if "API usage ingest" in args:
                self.assertEqual(args[args.index("--status") + 1], "success")
                return gh_result(json.dumps([{"createdAt": (NOW - timedelta(days=2)).isoformat()}]))
            return gh_result()

        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", {}, clear=True):
            path = Path(tmp) / "state.json"

            def poll(now, count):
                with patch.object(nd, "deliver", return_value=count) as send:
                    code = nd.main(["--event-name", "schedule", "--state-path", str(path)],
                                   runner=runner, now=now, sleeper=lambda _: None,
                                   fetch_snapshot=lambda _: {"as_of": now.isoformat(), "stations": [], "strip": {}})
                    self.assertEqual(code, 0)
                    return send.call_args.args[0]

            self.assertEqual(len(poll(NOW, 0)), 1)
            self.assertFalse(path.exists())
            self.assertEqual(len(poll(NOW, 1)), 1)
            self.assertEqual(poll(NOW + timedelta(hours=23), 0), [])
            self.assertEqual(len(poll(NOW + timedelta(hours=24), 1)), 1)

    def test_hourly_poll_checks_every_watched_workflow(self) -> None:
        seen: list[str] = []

        def runner(args, token):
            if args[:2] == ["run", "list"] and "--event" in args:
                seen.append(args[args.index("--workflow") + 1])
            return subprocess.CompletedProcess(args, 0, "[]", "")

        with tempfile.TemporaryDirectory() as d:
            nd.main(
                ["--event-name", "schedule", "--state-path", str(Path(d) / "s.json"), "--dry-run"],
                fetch_snapshot=lambda url: {"as_of": NOW.isoformat(), "stations": [], "strip": {}},
                runner=runner, now=NOW, sleeper=lambda s: None,
            )
        self.assertEqual(seen, ["API usage ingest", "Ops discovery renewal", "Ops monthly hand check"])

    def test_the_monthly_hand_check_is_watched_with_a_35_day_limit(self) -> None:
        watch = {w: (key, hours) for w, key, hours in nd.SCHEDULED_RUN_WATCHES}
        self.assertEqual(watch["Ops monthly hand check"], ("hand_check", 35 * 24))
        kwargs = {"workflow": "Ops monthly hand check", "state_key": "hand_check",
                  "max_age_hours": 35 * 24}
        state: dict = {"stations": {}, "hand_check": "ok"}

        def run_at(days: float) -> dict:
            created = (NOW - timedelta(days=days)).isoformat().replace("+00:00", "Z")
            return {"createdAt": created, "url": "u", "headSha": "abc1234"}

        self.assertEqual(nd.api_usage_staleness_messages(run_at(31), state, NOW, **kwargs), [])
        missed = nd.api_usage_staleness_messages(run_at(36), state, NOW, **kwargs)
        self.assertEqual(len(missed), 1)
        self.assertIn("/ 840h", {f["name"]: f["value"] for f in missed[0][1]["fields"]}["Age vs limit"])
        self.assertEqual(nd.api_usage_staleness_messages(run_at(40), state, NOW, **kwargs), [])
        back = nd.api_usage_staleness_messages(run_at(2), state, NOW, **kwargs)
        self.assertEqual(back[0][1]["title"], "Scheduled pipeline heartbeat recovered")
        # The state file keeps the new key between hourly polls.
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "s.json"
            path.write_text(json.dumps({"stations": {}, "hand_check": "down"}))
            self.assertEqual(nd.load_state(path)["hand_check"], "down")

    def test_missing_webhook_skips_without_failing_or_logging_url(self) -> None:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            patch.dict("os.environ", {}, clear=True),
            patch.object(nd.sys, "stdout", stdout),
            patch.object(nd.sys, "stderr", stderr),
            tempfile.TemporaryDirectory() as tmp,
        ):
            event_path = Path(tmp) / "event.json"
            event_path.write_text(json.dumps(workflow_event()), encoding="utf-8")
            code = nd.main(
                [
                    "--event-name",
                    "workflow_run",
                    "--event-path",
                    str(event_path),
                    "--repo",
                    REPO,
                ],
                runner=lambda *_args, **_kwargs: gh_result(
                    '[{"databaseId": 1, "conclusion": "success", "status": "completed"}]'
                ),
            )
        self.assertEqual(code, 0)
        combined = stdout.getvalue() + stderr.getvalue()
        self.assertIn("webhook unset", combined)
        self.assertNotIn("discord.com/api/webhooks", combined)
        self.assertNotIn("super-secret-token", combined)

    def test_http_error_does_not_log_webhook_url(self) -> None:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            patch.dict(
                "os.environ",
                {"DISCORD_ALERTS_WEBHOOK_URL": WEBHOOK, "DISCORD_DEPLOYS_WEBHOOK_URL": ""},
                clear=True,
            ),
            patch.object(nd, "post_webhook", side_effect=nd.DiscordPostError("HTTP 500")),
            patch.object(nd.sys, "stdout", stdout),
            patch.object(nd.sys, "stderr", stderr),
            tempfile.TemporaryDirectory() as tmp,
        ):
            event_path = Path(tmp) / "event.json"
            event_path.write_text(json.dumps(workflow_event()), encoding="utf-8")
            code = nd.main(
                [
                    "--event-name",
                    "workflow_run",
                    "--event-path",
                    str(event_path),
                    "--repo",
                    REPO,
                ],
                runner=lambda *_args, **_kwargs: gh_result(
                    '[{"databaseId": 1, "conclusion": "success", "status": "completed"}]'
                ),
            )
        self.assertEqual(code, 0)
        combined = stdout.getvalue() + stderr.getvalue()
        self.assertIn("discord post failed", combined)
        self.assertNotIn(WEBHOOK, combined)
        self.assertNotIn("super-secret-token", combined)

    def test_post_webhook_swallows_url_from_http_error(self) -> None:
        error = HTTPError(WEBHOOK, 429, "rate limited", hdrs=None, fp=None)
        with patch.object(nd.urllib.request, "urlopen", side_effect=error):
            with self.assertRaises(nd.DiscordPostError) as raised:
                nd.post_webhook(WEBHOOK, {"embeds": []})
        self.assertEqual(str(raised.exception), "HTTP 429")
        self.assertNotIn("super-secret-token", str(raised.exception))

    def test_previous_run_lookup_skips_current_and_cancelled(self) -> None:
        rows = [
            {"databaseId": 99, "conclusion": "failure", "status": "completed"},
            {"databaseId": 98, "conclusion": "cancelled", "status": "completed"},
            {"databaseId": 97, "conclusion": "success", "status": "completed"},
        ]
        conclusion = nd.previous_meaningful_conclusion(
            repo=REPO,
            workflow="CI",
            branch="main",
            current_run_id=99,
            token="t",
            runner=lambda *_args, **_kwargs: gh_result(json.dumps(rows)),
        )
        self.assertEqual(conclusion, "success")


class CommunityAlertTests(unittest.TestCase):
    def one(self, event_name: str, event: dict) -> dict:
        messages = nd.community_event_messages(event_name, event, repo=REPO)
        self.assertEqual(len(messages), 1, messages)
        channel, body = messages[0]
        self.assertEqual(channel, "alerts")
        self.assertEqual(body["color"], nd.COLOR_COMMUNITY)
        return body

    def fields(self, body: dict) -> dict[str, str]:
        return {f["name"]: f["value"] for f in body["fields"]}

    def test_external_issue_posts_blue_alert(self) -> None:
        body = self.one("issues", community_event("issues", association="FIRST_TIMER"))
        self.assertEqual(body["title"], "External issue #610")
        self.assertEqual(body["url"], f"https://github.com/{REPO}/issues/610")
        fields = self.fields(body)
        self.assertEqual(fields["Author"], "@darshilbabel (first-time)")
        self.assertEqual(fields["Thread"], "Missing CDS for Example College")
        self.assertNotIn("State", fields)
        self.assertIn("2024-25 file", body["description"])

    def test_issue_comment_distinguishes_issue_from_pr(self) -> None:
        body = self.one("issue_comment", community_event("issue_comment"))
        self.assertEqual(body["title"], "External comment on issue #610")
        self.assertTrue(body["url"].endswith("#issuecomment-1"))
        body = self.one("issue_comment", community_event("issue_comment", on_pr=True))
        self.assertEqual(body["title"], "External comment on PR #642")
        self.assertEqual(self.fields(body)["Thread"], "Fix acceptance rate copy")

    def test_external_comment_on_owner_issue_still_posts(self) -> None:
        # The issue is the owner's; the association that counts is the comment's.
        event = community_event("issue_comment", association="CONTRIBUTOR")
        self.assertEqual(event["issue"]["author_association"], "OWNER")
        body = self.one("issue_comment", event)
        self.assertEqual(self.fields(body)["Author"], "@darshilbabel (contributor)")

    def test_external_pull_request_poll_posts_dedupes_and_handles_cold_start(self) -> None:
        fresh_pr = {
            "number": 643,
            "title": "Fix typo on methodology page",
            "html_url": f"https://github.com/{REPO}/pull/643",
            "body": "Small typo fix.",
            "user": gh_user("darshilbabel"),
            "author_association": "FIRST_TIME_CONTRIBUTOR",
            "created_at": (NOW - timedelta(hours=2)).isoformat().replace("+00:00", "Z"),
        }
        ancient_pr = {
            "number": 500,
            "title": "Very old standing PR",
            "html_url": f"https://github.com/{REPO}/pull/500",
            "body": "Older than lookback.",
            "user": gh_user("someoneelse"),
            "author_association": "NONE",
            "created_at": (NOW - timedelta(days=14)).isoformat().replace("+00:00", "Z"),
        }
        owner_pr = {
            "number": 644,
            "title": "Maintainer PR",
            "html_url": f"https://github.com/{REPO}/pull/644",
            "body": "",
            "user": gh_user("santhonys"),
            "author_association": "OWNER",
            "created_at": (NOW - timedelta(minutes=10)).isoformat().replace("+00:00", "Z"),
        }
        bot_pr = {
            "number": 645,
            "title": "Bump deps",
            "html_url": f"https://github.com/{REPO}/pull/645",
            "body": "",
            "user": gh_user("dependabot[bot]", "Bot"),
            "author_association": "NONE",
            "created_at": (NOW - timedelta(minutes=5)).isoformat().replace("+00:00", "Z"),
        }

        # Cold start: only fresh external PR posts, while ancient external PR is recorded as seen.
        state: dict = {"stations": {}}
        msgs = nd.external_pr_poll_messages([bot_pr, owner_pr, fresh_pr, ancient_pr], state, NOW, repo=REPO)
        self.assertEqual(len(msgs), 1)
        channel, body = msgs[0]
        self.assertEqual(channel, "alerts")
        self.assertEqual(body["color"], nd.COLOR_COMMUNITY)
        self.assertEqual(body["title"], "External pull request #643")
        self.assertEqual(body["url"], f"https://github.com/{REPO}/pull/643")
        self.assertEqual(self.fields(body)["Author"], "@darshilbabel (first-time)")
        self.assertEqual(set(state["notified_external_prs"]), {500, 643})

        # Repeat poll with same PRs is completely quiet.
        self.assertEqual(
            nd.external_pr_poll_messages([bot_pr, owner_pr, fresh_pr, ancient_pr], state, NOW, repo=REPO),
            [],
        )

        # State round-trips through save_state / load_state.
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "state.json"
            nd.save_state(p, state)
            reloaded = nd.load_state(p)
            self.assertEqual(reloaded["notified_external_prs"], state["notified_external_prs"])

        # API error (None) is fail-soft and leaves state untouched.
        self.assertEqual(nd.external_pr_poll_messages(None, state, NOW, repo=REPO), [])

    def test_review_comment_posts(self) -> None:
        body = self.one("pull_request_review_comment", community_event("pull_request_review_comment"))
        self.assertEqual(body["title"], "External review comment on PR #642")
        self.assertTrue(body["url"].endswith("#discussion_r9"))

    def test_empty_commented_review_is_suppressed(self) -> None:
        for blank in ("", "  \n\t "):
            event = community_event("pull_request_review", body=blank, review_state="commented")
            self.assertEqual(nd.community_event_messages("pull_request_review", event, repo=REPO), [])
        # Uppercase state from other payload shapes is treated the same.
        event = community_event("pull_request_review", body="", review_state="COMMENTED")
        self.assertEqual(nd.community_event_messages("pull_request_review", event, repo=REPO), [])

    def test_reviews_with_body_or_verdict_post(self) -> None:
        body = self.one(
            "pull_request_review",
            community_event("pull_request_review", body="Looks close.", review_state="commented"),
        )
        self.assertEqual(body["title"], "External review on PR #642")
        self.assertNotIn("State", self.fields(body))
        self.assertTrue(body["url"].endswith("#pullrequestreview-7"))
        for state in ("approved", "changes_requested", "APPROVED"):
            body = self.one(
                "pull_request_review",
                community_event("pull_request_review", body="", review_state=state),
            )
            self.assertEqual(self.fields(body)["State"], state.lower())
            self.assertNotIn("description", body)

    def test_maintainers_bots_and_owner_are_suppressed(self) -> None:
        cases = {
            "owner association": dict(association="OWNER"),
            "member association": dict(association="member"),
            "collaborator association": dict(association="COLLABORATOR"),
            "bot type": dict(user=gh_user("helper-app", "Bot")),
            "bot type lowercase": dict(user=gh_user("helper-app", "bot")),
            "bot login suffix": dict(user=gh_user("dependabot[BOT]", "User")),
            "repo owner login": dict(user=gh_user("Bolewood")),
        }
        for event_name in sorted(nd.COMMUNITY_EVENTS):
            for label, kwargs in cases.items():
                with self.subTest(event=event_name, case=label):
                    event = community_event(event_name, review_state="approved", **kwargs)
                    self.assertEqual(
                        nd.community_event_messages(event_name, event, repo=REPO), []
                    )

    def test_missing_association_fails_open_for_humans(self) -> None:
        for event_name in sorted(nd.COMMUNITY_EVENTS):
            with self.subTest(event=event_name):
                event = community_event(event_name, association=None, review_state="approved")
                self.one(event_name, event)

    def test_sender_is_the_fallback_actor(self) -> None:
        event = community_event("issues")
        del event["issue"]["user"]
        self.one("issues", event)
        event["sender"] = gh_user("bolewood")
        self.assertEqual(nd.community_event_messages("issues", event, repo=REPO), [])

    def test_other_actions_are_ignored(self) -> None:
        for event_name, action in (
            ("issues", "edited"),
            ("issue_comment", "deleted"),
            ("pull_request_review", "dismissed"),
            ("pull_request_review_comment", "edited"),
        ):
            event = community_event(event_name, action=action, review_state="approved")
            self.assertEqual(nd.community_event_messages(event_name, event, repo=REPO), [])
        self.assertEqual(nd.community_event_messages("pull_request", {"action": "opened"}, repo=REPO), [])
        self.assertEqual(nd.community_event_messages("pull_request_target", {"action": "opened"}, repo=REPO), [])

    def test_excerpt_collapses_whitespace_and_truncates(self) -> None:
        self.assertEqual(nd.clean_excerpt("  a\n\n\n b\t\tc  \r\n"), "a b c")
        self.assertEqual(nd.clean_excerpt(None), "")
        self.assertEqual(nd.clean_excerpt("   \n "), "")
        long_text = ("word " * 200).strip()
        cut = nd.clean_excerpt(long_text)
        self.assertLessEqual(len(cut), nd.EXCERPT_CHARS)
        self.assertTrue(cut.endswith("word…"), cut[-12:])
        unbroken = "x" * 1000
        cut = nd.clean_excerpt(unbroken)
        self.assertEqual(len(cut), nd.EXCERPT_CHARS)
        self.assertTrue(cut.endswith("…"))
        exact = "y" * nd.EXCERPT_CHARS
        self.assertEqual(nd.clean_excerpt(exact), exact)

    def test_long_body_and_title_are_cleaned_in_the_embed(self) -> None:
        event = community_event("issues", body="Line one.\n\n\n\nLine   two. " + "z " * 400)
        event["issue"]["title"] = "T " * 300
        body = self.one("issues", event)
        self.assertTrue(body["description"].startswith("Line one. Line two. z z"))
        self.assertLessEqual(len(body["description"]), nd.EXCERPT_CHARS)
        self.assertTrue(body["description"].endswith("…"))
        self.assertLessEqual(len(self.fields(body)["Thread"]), nd.THREAD_TITLE_CHARS)

    def test_webhook_payload_disables_mentions(self) -> None:
        sent: list[tuple[str, dict]] = []
        event = community_event("issue_comment", body="@everyone @here <@&123> look")
        messages = nd.community_event_messages("issue_comment", event, repo=REPO)
        with patch.object(nd, "post_webhook", side_effect=lambda u, p: sent.append((u, p))):
            nd.deliver(messages, alerts_url=WEBHOOK, deploys_url="", dry_run=False)
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][1]["allowed_mentions"], {"parse": []})
        self.assertIn("@everyone", sent[0][1]["embeds"][0]["description"])

        posted: list[dict] = []
        self.assertTrue(
            nd.post_custom_embed(
                title="t",
                fields=[("a", "b")],
                webhook_url=WEBHOOK,
                poster=lambda _u, p: posted.append(p),
            )
        )
        self.assertEqual(posted[0]["allowed_mentions"], {"parse": []})

    def test_main_dry_run_prints_embed_and_writes_no_state(self) -> None:
        stdout = io.StringIO()
        with (
            patch.dict("os.environ", {}, clear=True),
            patch.object(nd.sys, "stdout", stdout),
            tempfile.TemporaryDirectory() as tmp,
        ):
            event_path = Path(tmp) / "event.json"
            state_path = Path(tmp) / "state.json"
            event_path.write_text(json.dumps(community_event("issue_comment")), encoding="utf-8")
            code = nd.main(
                [
                    "--event-name", "issue_comment",
                    "--event-path", str(event_path),
                    "--repo", REPO,
                    "--state-path", str(state_path),
                    "--dry-run",
                ],
                runner=lambda *_a, **_k: self.fail("community events must not call gh"),
            )
            self.assertFalse(state_path.exists())
        self.assertEqual(code, 0)
        line = json.loads(stdout.getvalue().strip())
        self.assertEqual(line["channel"], "alerts")
        self.assertEqual(line["embed"]["title"], "External comment on issue #610")

    def test_main_routes_every_community_event(self) -> None:
        for event_name in sorted(nd.COMMUNITY_EVENTS):
            stdout = io.StringIO()
            with (
                patch.dict("os.environ", {}, clear=True),
                patch.object(nd.sys, "stdout", stdout),
                tempfile.TemporaryDirectory() as tmp,
            ):
                event_path = Path(tmp) / "event.json"
                event_path.write_text(
                    json.dumps(community_event(event_name, review_state="approved")),
                    encoding="utf-8",
                )
                nd.main(["--event-name", event_name, "--event-path", str(event_path), "--repo", REPO, "--dry-run"])
            with self.subTest(event=event_name):
                self.assertNotIn("unsupported event", stdout.getvalue())
                self.assertIn('"channel": "alerts"', stdout.getvalue())


class CommunityWorkflowSafetyTests(unittest.TestCase):
    def test_community_triggers(self) -> None:
        _text, doc = workflow_doc()
        on = doc.get(True) or doc.get("on")
        expected = {
            "issues": ["opened"],
            "issue_comment": ["created"],
            "pull_request_review": ["submitted"],
            "pull_request_review_comment": ["created"],
        }
        for event_name, types in expected.items():
            self.assertEqual(on[event_name], {"types": types}, event_name)
        self.assertEqual(set(expected), set(nd.COMMUNITY_EVENTS))
        for kept in ("workflow_run", "deployment_status", "schedule", "workflow_dispatch"):
            self.assertIn(kept, on)
        self.assertNotIn("pull_request", on)
        self.assertNotIn("pull_request_target", on)

    def test_checkout_stays_on_the_default_branch(self) -> None:
        _text, doc = workflow_doc()
        steps = doc["jobs"]["notify"]["steps"]
        checkouts = [s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@")]
        self.assertEqual(len(checkouts), 1)
        ref = (checkouts[0].get("with") or {}).get("ref")
        # Unpinned is not enough: pull_request_review(_comment) default to the PR merge ref.
        self.assertEqual(ref, "${{ github.event.repository.default_branch }}")
        self.assertNotIn("head", str(checkouts[0]))
        self.assertNotIn("pull_request", str(checkouts[0]))
        self.assertIs((checkouts[0].get("with") or {}).get("persist-credentials"), False)

    def test_run_blocks_interpolate_only_trusted_values(self) -> None:
        _text, doc = workflow_doc()
        allowed = {"github.event_name", "github.event_path", "github.repository"}
        seen: set[str] = set()
        for step in doc["jobs"]["notify"]["steps"]:
            for expr in re.findall(r"\$\{\{(.*?)\}\}", str(step.get("run") or "")):
                seen.add(expr.strip())
        self.assertTrue(seen)
        self.assertLessEqual(seen, allowed, seen - allowed)

    def test_permissions_stay_read_only(self) -> None:
        _text, doc = workflow_doc()
        self.assertEqual(
            doc["permissions"],
            {
                "actions": "read",
                "contents": "read",
                "deployments": "read",
                "pull-requests": "read",
            },
        )
        self.assertNotIn("permissions", doc["jobs"]["notify"])

    def guard(self, event_name: str, event: dict) -> bool:
        _text, doc = workflow_doc()
        context = {
            "github": {
                "event_name": event_name,
                "event": event,
                "repository_owner": REPO.split("/")[0],
            }
        }
        return gha_truthy(eval_gha_expression(doc["jobs"]["notify"]["if"], context))

    def test_job_guard_keeps_the_deployment_clause(self) -> None:
        _text, doc = workflow_doc()
        guard = doc["jobs"]["notify"]["if"]
        for clause in (
            "github.event_name != 'deployment_status'",
            "github.event.deployment.production_environment == true",
            "github.event.deployment_status.environment == 'Production'",
            "github.event.deployment.environment == 'Production'",
        ):
            self.assertIn(clause, guard)

    def test_job_guard_passes_every_non_community_event(self) -> None:
        self.assertTrue(self.guard("workflow_run", workflow_event()))
        self.assertTrue(self.guard("schedule", {"schedule": "13 * * * *"}))
        self.assertTrue(self.guard("workflow_dispatch", {"inputs": {}}))
        self.assertTrue(self.guard("deployment_status", deployment_event()))
        self.assertTrue(
            self.guard("deployment_status", deployment_event(environment="production", production=False))
        )
        self.assertFalse(
            self.guard("deployment_status", deployment_event(environment="Preview", production=False))
        )

    def test_job_guard_matches_python_for_community_events(self) -> None:
        """The runner-side guard never drops an event that Python would post."""
        cases = {
            "external": {},
            "first timer": dict(association="FIRST_TIMER"),
            "no association": dict(association=None),
            "empty association": dict(association=""),
            "owner": dict(association="OWNER"),
            "member": dict(association="member"),
            "collaborator": dict(association="COLLABORATOR"),
            "bot type": dict(user=gh_user("helper-app", "Bot")),
            "bot login": dict(user=gh_user("dependabot[bot]", "User")),
            "repo owner login": dict(user=gh_user("Bolewood")),
        }
        for event_name in sorted(nd.COMMUNITY_EVENTS):
            for label, kwargs in cases.items():
                with self.subTest(event=event_name, case=label):
                    event = community_event(event_name, review_state="approved", **kwargs)
                    posts = bool(nd.community_event_messages(event_name, event, repo=REPO))
                    self.assertEqual(self.guard(event_name, event), posts)
                    self.assertEqual(posts, label in {"external", "first timer", "no association", "empty association"})

    def test_job_guard_ignores_the_thread_for_comments_and_reviews(self) -> None:
        """An outside comment or review on an owner's or bot's thread still runs."""
        threads = {
            "owner thread": ({"login": "bolewood", "type": "User"}, "OWNER"),
            "bot thread": ({"login": "github-actions[bot]", "type": "Bot"}, "NONE"),
        }
        for event_name in ("issue_comment", "pull_request_review", "pull_request_review_comment"):
            parent_key = "issue" if event_name == "issue_comment" else "pull_request"
            subject_key = "review" if event_name == "pull_request_review" else "comment"
            for label, (thread_user, thread_assoc) in threads.items():
                for missing in ("author_association", "user", "both"):
                    with self.subTest(event=event_name, thread=label, missing=missing):
                        event = community_event(event_name, review_state="approved")
                        event[parent_key]["user"] = thread_user
                        event[parent_key]["author_association"] = thread_assoc
                        if missing in {"author_association", "both"}:
                            event[subject_key].pop("author_association")
                        if missing in {"user", "both"}:
                            event[subject_key].pop("user")
                        self.assertTrue(self.guard(event_name, event))
                        self.assertEqual(
                            len(nd.community_event_messages(event_name, event, repo=REPO)), 1
                        )
            # A maintainer, bot or owner subject on that thread is still skipped.
            for kwargs in (
                dict(association="OWNER"),
                dict(association="MEMBER"),
                dict(association="COLLABORATOR"),
                dict(user=gh_user("helper-app", "Bot")),
                dict(user=gh_user("renovate[bot]")),
                dict(user=gh_user("bolewood")),
            ):
                with self.subTest(event=event_name, skipped=kwargs):
                    event = community_event(event_name, review_state="approved", **kwargs)
                    self.assertFalse(self.guard(event_name, event))

    def test_job_guard_lists_every_community_event(self) -> None:
        _text, doc = workflow_doc()
        guard = doc["jobs"]["notify"]["if"]
        for event_name in nd.COMMUNITY_EVENTS:
            self.assertIn(f'"{event_name}"', guard)
        for assoc in nd.MAINTAINER_ASSOCIATIONS:
            self.assertIn(f'"{assoc}"', guard)

    def test_concurrency_keys_distinct_community_events(self) -> None:
        _text, doc = workflow_doc()
        group = doc["concurrency"]["group"]
        keys = [
            "github.event.workflow_run.id",
            "github.event.deployment.id",
            "github.event.comment.id",
            "github.event.review.id",
            "github.event.issue.id",
            "github.event.pull_request.id",
            "github.run_id",
        ]
        positions = [group.index(key) for key in keys]
        self.assertEqual(positions, sorted(positions))

    def test_state_cache_is_only_for_scheduled_polls(self) -> None:
        _text, doc = workflow_doc()
        for step in doc["jobs"]["notify"]["steps"]:
            if str(step.get("uses", "")).startswith("actions/cache@"):
                self.assertEqual(
                    step["if"],
                    "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'",
                )


if __name__ == "__main__":
    unittest.main()
