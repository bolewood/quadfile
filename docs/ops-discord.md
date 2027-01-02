# Discord ops notifications

Quadfile posts concise Discord embeds to the Bolewood server so humans (or bots) can act on breaks without watching GitHub.

Webhooks already exist on that server, both named **CollegeData.fyi**. Store the URLs as GitHub Actions **repository secrets** (Settings → Secrets and variables → Actions). This repo never commits them, and the notifier never prints them.

| Secret | Channel | When it is used |
|---|---|---|
| `DISCORD_ALERTS_WEBHOOK_URL` | `#alerts` | Something broke and needs action, plus the matching recovery; outside contributor activity on GitHub |
| `DISCORD_DEPLOYS_WEBHOOK_URL` | `#deploys` | Routine FYI for successful production-shaped deploys |

If a secret is missing or empty, that channel is skipped and the job still succeeds.

Implementation: [`tools/ops/notify_discord.py`](../tools/ops/notify_discord.py), triggered by [`.github/workflows/ops-discord-notify.yml`](../.github/workflows/ops-discord-notify.yml). Embeds are red on failure, green on recovery or success, and blue for outside contributor activity on GitHub. They always include the project name **Quadfile**, what happened, workflow/job or station, branch/commit when GitHub has one, and a link.

`workflow_run` listeners only fire from the default-branch copy of this workflow. Adding or changing the notifier does nothing in Discord until it is merged to `main`.

## `#alerts`

Operational failures and recoveries, plus outside contributor activity (see below). The notifier suppresses repeat failures except for the reminders described below.

- Failed runs of `ci.yml`, `deploy-edge-functions.yml`, `ipeds-release-probe.yml`, and `ops-*.yml` when the run is on `main` or was started by `schedule`
- Recoveries of those same runs (the next successful run after a failure)
- Failed Vercel **production** GitHub `deployment_status` events (Preview deploys are ignored)
- Public pipeline-board lamps that go `down` (hourly poll of [`/pipeline-observation.json`](https://www.quadfile.org/pipeline-observation.json)): missed or errored heartbeats for enqueue, archive-process, coverage, serving caches, finder, headless archive, extraction, IPEDS probe, and the yearly schema/scorecard stations if they actually go down
- Board-health: `as_of` older than 2 hours, `activity_load_error: true`, or a failed JSON fetch. The poller waits 12s and re-fetches before deciding (Vercel SWR can return the build-time seed as `STALE`; a query-string cache-bust does not bypass that). It posts only after two consecutive unhealthy polls, then once on recovery
- API usage ingest alerts when 8 hours pass without a successful scheduled run. Manual successes, including dry runs, cannot clear a scheduled failure. While overdue, the first poll at least 24 hours after the last alert sends a reminder. GitHub can delay polls. If a poll cannot deliver all messages, the next poll retries from the previous state and may repeat a delivered message. This check tracks workflow success. Verify the actual saved hours in `api_usage_ingest_runs` during recovery.
- Ops discovery renewal scheduled-run staleness (no scheduled run newer than 36 hours). This catches the workflow being disabled or deleted, when nothing runs to report it. Posts on the first miss and once on recovery; a workflow that has never had a scheduled run is not announced until it has one
- Ops discovery renewal failed run (a short or empty read of the archive, a previous-year denominator under 350 schools, or a freshness floor that disagrees with the database)
- A station whose lamp is down while its clock is fresh (the job ran on time and reported a bad result, such as `discovery_renewal` below its floor) posts with a result title, for example "Discovery renewal below floor", and the station's result line, instead of "heartbeat missed"
- Discovery is behind: current-year, two-year or next-year renewal fell below its floor (any one of the three). Posted by `tools/ops/renewal_alarm.py` when it opens the alarm issue (label `alarm:discovery-renewal`), and a green recovery post when it closes it. A standing issue gets its body updated and no further posts. Manual test runs post with a `[test]` title prefix

The hourly poller records current station lamps on first *fresh* snapshot without posting, so a deploy does not dump every station that is already red. Stale or seed responses (`as_of` older than 2 hours) never baseline or alert individual stations. After a fresh baseline it posts only transitions.

### Outside contributors (blue)

Activity on `bolewood/quadfile` by someone outside the maintainers posts one blue embed to `#alerts`, so it is not seen only in GitHub email:

- A new issue, a comment on an issue or PR, a submitted PR review, an inline review comment (event-driven), or a newly opened external pull request (detected on the hourly `schedule` poll)
- Titles read like "External issue #610", "External comment on PR #642", "External review on PR #642". The embed links to the comment, review, issue or PR, names the author (tagged "(first-time)" for a first-time contributor, or "(contributor)" for someone with merged work), the thread title, a review's verdict when it is approved or changes requested, and up to 280 characters of the text with whitespace collapsed
- Skipped: authors whose association is `OWNER`, `MEMBER` or `COLLABORATOR`, bots (user type `Bot` or a login ending `[bot]`), and the repository owner's own login. An author with no association is treated as outside. A PR review in the `commented` state with no body is skipped, because its inline comments post on their own
- The workflow's job `if:` skips obvious maintainer and bot events before a runner starts; the script applies the same filter again. Both read the association and author from the event's own issue, PR, comment or review (the author falls back to the event's sender), never from the thread a comment or review is on
- No Discord mention can fire from these posts: every webhook post sends `allowed_mentions: {"parse": []}`, so `@everyone`, `@here` and role mentions in GitHub text stay plain text
- Safety: checkout is pinned to the default branch for every event (review events otherwise check out the PR merge ref). No `pull_request_target` trigger is used (GitHub blocks it at startup on public repositories), no PR code runs, and no event text reaches the shell
- Known gap: GitHub withholds secrets from `pull_request_review` and `pull_request_review_comment` runs triggered from fork PRs, so reviews on fork PRs log "webhook unset" and do not post. Issues, comments, and new PRs from forks (via the hourly poll) do post

Not posted: pull-request CI, feature-branch workflow_dispatch, cancelled/skipped runs, `late`/`capped` board lamps, or successful scheduled ops jobs.

## `#deploys`

- Successful `CI` runs on `main`
- Successful `Deploy Edge Functions` runs on `main`
- Successful Vercel **production** `deployment_status` events, when Vercel's GitHub integration emits them

## Outside check-in for the renewal check (dead man's switch)

Every alert above lives in GitHub. GitHub disables scheduled workflows after 60 days without repository activity, and then the renewal check, the Discord poll and the failure notifier all go quiet together, with nothing to say so. The renewal workflow can therefore check in with an outside service, which alerts when the check-in stops.

Setup, once:

1. Create one free check at [healthchecks.io](https://healthchecks.io) (or any service with the same URL convention). Schedule: every 1 day, grace time 2 days. Send the alert email to the owner.
2. Copy the check's ping URL into the repository secret `RENEWAL_DEADMAN_URL` (Settings, Secrets and variables, Actions).

What it does: scheduled runs of `Ops discovery renewal` end with `curl -fsS -m 10 --retry 3 "$RENEWAL_DEADMAN_URL"` when the job succeeded, and with `"$RENEWAL_DEADMAN_URL/fail"` when an earlier step failed. Manual runs never check in. If the secret is unset the step prints `RENEWAL_DEADMAN_URL not set; no outside check-in (see docs/ops-discord.md)` and the job passes. The URL is never printed.

## Discovery renewal alarm: what posts, and when again

Alarm issues carry the label `alarm:discovery-renewal`, one per scope (see below). A year's renewal issue opens when any of its renewal checks is below its floor: one-year, two-year, or next-year (from March). The floors are the posting curve scaled by mature renewal, less 5 points: the curve counts only schools that post a new year's file, while renewal also counts schools that never post again, so a fully caught-up year tops out near mature renewal times the curve. Mature renewal (about 87 to 89% one-year, 83 to 84% two-year) is the median of the last five mature year-pairs of the same manifest, measured on every run, clamped to 80 to 95% (70 to 95% two-year), with 88% and 82% as the fallback when fewer than three usable pairs exist. The next-year floor is that scaled curve times 0.75, and expected arrivals are scaled by the same ratio. The ratios and the year-pairs behind them are in the run's state file (artifact) and named in the report; they are not heartbeat summary keys. Arrivals open separately. The arrivals check counts schools that gained a usable current- or next-year document in the last 30 days and compares with what the posting curve expects. Both windows are judged every day, each from its own expectation: 30 days when the curve expects at least 6 new documents in that time, 60 days when it expects at least 10. A year is short when EITHER judgeable window is under 40% of what is expected, so a stop cannot hide behind the 60-day window, which still holds a month of arrivals from before it. If neither window can be judged (a small archive, or the year's curve has run out), the report says "not checked" and that year cannot open an alarm.

The arrivals check judges the current year and the next year each on their own (hand-archiving one year cannot hide a stopped pipeline for the other), counting only schools in that year's cohort, once, on their earliest live document for the year. A year is short when its arrivals are under 40% of what the curve expects (the highest ratio that did not false-alarm on the Sep to Nov 2026 replay; 25% left a loss of half the arrivals unseen for months). Both years' counts are in the summary (`arrivals_current_*`, `arrivals_next_*`).

There are two kinds of alarm issue, each with its own scope marker in the body. `renewal:<Y>` is the renewal numbers of CDS year Y (one-year, two-year, and the next year's early-curve check). `arrivals:<Y>` is that year's arrivals, for the current year and the next year only (the older `year:<Y>` markers read as `renewal:<Y>`). They open, re-notify (every 30 days; renewal also when its gap grows by 5 points) and close independently, so arrivals stopping is announced as its own issue, titled "Almost nothing new arrived for 2026-27: 1 schools in 60 days (expected 11)", even while the renewal issue is open.

An arrivals issue closes only when that year's own 30-day arrivals are back to at least the larger of 3 and half the expected 30-day arrivals (it opens under 40%, so a count on the boundary cannot open and close it every day). A change of window, or a window too small to judge, never closes it. Its year is out of scope once it is no longer the current or next year, and then it is closed as "No longer tracked". The heartbeat summary's `outstanding_years` covers both kinds and `arrivals_years` lists the years with an arrivals issue.

An open issue is not a latch. While it stays below its floor it is replaced by a new assigned issue and a new Discord post after 30 days, or when the gap to the floor has grown by 5 points since it opened (the gap at open is in the `alarm-gap` marker). The old one is closed with "Superseded by #N: still behind". It closes for good only when its year is back above its floors (a recovery post).

A year two or more cycles old is retired: its issue is closed with "No longer tracked: final one-year X%, two-year Y%", and it never counts as outstanding. `Ops monthly hand check` is watched like the daily workflows, with a limit of 35 days since its last scheduled run.

## Repeated failures

The notifier posts the first failure of a run of failures only. When a scheduled `Ops discovery renewal` run fails and the one before it failed too, the run prints `::error::renewal check has failed N days running` (a red annotation on the run), and every 7th consecutive failure also posts to `#alerts` directly (`tools/ops/consecutive_failures.py`).

## Local check

```bash
python -m unittest tools.ops.test_notify_discord
```

## Independent pipeline watchdog

On bolewood-gpu-1, the user timer `quadfile-watchdog.timer` runs every 15 minutes,
independently of GitHub Actions. It reads the existing host configuration at
`~/code/quadfile/.env` and uses GET requests to Quadfile's Supabase project.
It checks scheduled heartbeats against the station limits in `notify_discord.py`,
including renewal results, stuck PDFs and the current Scorecard release. Annual
and manual jobs are excluded. For API usage it checks the most recent successful
hourly window, saved counts and hours, failures since that window, and the age
of the latest published download day. It does not replay historical gaps.

The same watchdog reads the scheduled archive batch and its attempt ledger
with the existing read-only queries. After the batch drains, it posts one
private summary for that UTC run. Completed schools include held and partial
checks. Recovery counts schools that finished after a retry. Several expired
leases may belong to one school. Failure reasons use fixed labels. Messages
contain no identifiers, URLs from the queue or raw errors. Keep the summary
receipt file (`daily-summary.json`) alongside the alert state across restarts. Delivery is acknowledged
by message ID. A lost acknowledgement can cause a repeat. If a day closes
without verified counts, report the gap once and keep checking late batches.

The first observed failure posts to the configured channel. For usage, age starts
at the end of the last saved window. At 12 hours the watchdog sends a reminder,
at 24 hours it mentions the owner and at 48 hours it sends a critical mention.
If a check first catches a later stage, it sends that stage only. Other stations
use their normal deadline for a missed run or the time of a failed result.
Daily publication allows 36 hours from the end of the last published day.
Unresolved incidents repeat daily. When a read fails, prior incidents stay open.
A confirmed healthy check sends one recovery. Only confirmed Discord posts
advance alert state, so a failed send retries on the next poll.

For an existing managed installation, update the two modules
`pipeline_watchdog.py` and `daily_summary.py` together in the running
watchdog's import tree. Preserve its existing timer, account, state, checks
and configuration. Verify the next scheduled exit and the first drained
batch receipt. To roll back, restore the previous modules and retain state.
Do not start a second sender.

For a standalone installation, install in a private directory under the service user's home. Run from repo root.
Keep the installed source layout for Python imports. Reinstall after relevant
changes to notification code or station limits.

```bash
w="$HOME/services/quadfile-watchdog"
install -d -m 700 "$w" "$w/tools" "$w/tools/ops" "$w/tools/common"
install -m 600 tools/ops/{notify_discord,record_heartbeat,pipeline_watchdog,daily_summary}.py "$w/tools/ops/"
install -m 600 tools/common/site.py "$w/tools/common/"
install -m 700 tools/ops/setup-watchdog "$w/"
install -m 600 tools/ops/quadfile-watchdog.{service,timer} "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now quadfile-watchdog.timer
systemctl --user start quadfile-watchdog.service
```

Run the following from a private terminal to configure or rotate delivery.
This sends one test mention. Check the notification on your device.
The command prompts for the Discord webhook URL and the owner's numeric user ID.
Keep `discord.json` and `state.json` on the host outside Git. Files are owner-only.

```bash
ssh -t bolewood-gpu-1 '~/services/quadfile-watchdog/setup-watchdog'
```

Check the timer, journal and current conditions without sending messages.

```bash
ssh bolewood-gpu-1 'systemctl --user list-timers quadfile-watchdog.timer; journalctl --user -u quadfile-watchdog.service -n 10 --no-pager; cd ~/services/quadfile-watchdog && /usr/bin/python3 -B -m tools.ops.pipeline_watchdog check'
```

The host cannot report its own outage. GitHub notification checks remain active.
Discord acceptance cannot guarantee device delivery. The local checks run even
before Discord is configured. Disable with `systemctl --user disable --now quadfile-watchdog.timer`.
