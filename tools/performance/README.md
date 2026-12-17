# Quadfile performance checks

The user systemd timers on bolewood-gpu-1 run from
`~/services/quadfile-performance`, independently of any checkout. The site
requires no monitoring credentials. The pipeline page lets an operator time
one fixed comparison in their own browser. The host keeps its history private.

| Job | Interval | Check |
| --- | --- | --- |
| database | hourly | Anonymous public REST read of a known row |
| gateway | hourly | Previous full UTC hour of Supabase REST requests, 429 and 5xx counts, p95 origin time |
| daily | 07:10 host time | Prior two rolling days, failures, successful p95, missing scheduled checks |
| http | manual (Checkly runs scheduled) | Home, shortlist shell, Match, Yale, exact three-school comparison response |
| browser | manual (Checkly runs scheduled) | Fresh Chromium profile, three names visible in the table, successful comparison response |

Two consecutive failures or slow checks emit priority 3 in the local journal.
The limits are 3 seconds for HTTP and database, 8 seconds for Chromium including
startup, and 1 second for hourly gateway p95. Gateway error rates over 1% or
no traffic also fail. The daily gateway p95 summarizes hourly p95s. The daily
job alerts on a gap over two intervals. No external recipient is configured.
A stopped host cannot report its own outage.

```sh
systemctl --user list-timers 'quadfile-performance*'
journalctl --user -u 'quadfile-performance@*.service' -p err --since yesterday
cd ~/services/quadfile-performance
cat state/daily.json
python3 - <<'PYTHON'
import sqlite3
db = sqlite3.connect("file:state/checks.db?mode=ro", uri=True)
for row in db.execute("select datetime(ts,'unixepoch'),name,data from checks order by ts desc limit 12"):
    print(*row)
PYTHON
```

SQLite samples expire after 30 days. The browser blocks analytics and uses
a fixed list. No visitor paths, IP addresses or user school lists are recorded.
A failure before api_start_ms points to navigation, assets or hydration.
Origin timing headers on cached responses describe an earlier request, so
only MISS measurements include server timings.

## Maintenance

Run `python3 -B -m unittest tools.performance.test_monitor` from the repo.
To refresh the installation, copy monitor.py and shortlist.cjs to the private
service directory (0700), keep state/ intact, and run `bash timers.sh` from
tools/performance. The runtime uses system Python 3, curl, Node 22 as ./node,
playwright and playwright-core from web/package-lock.json under node_modules,
matching Chromium in browsers/, and tools/api_usage/{logs_api,queries,classify}.py
under the same relative paths. Keep source.json (0600) outside Git. It contains
an ordered JSON array of the project reference, logs read token and public
anon key. Never use a service-role key. User lingering keeps timers active
after logout. To pause all scheduled probes, run
`systemctl --user disable --now quadfile-performance-{database,gateway,daily}.timer`.

## REST volume

Each hourly gateway sample includes a count matrix for nine high-volume
relations and an `other` bucket. The rows distinguish the web app (including
builds and tests), friendly API, remaining service-role traffic and other
requests. These are client hints, not authenticated identities. No URLs,
build identifiers or visitor tags are retained. One aggregate query measures
errors, latency and volume over the same previous UTC hour. Both axes must
reconcile to the total. Daily `requests_by_app` counts each sampled hour once.
Check `hours_observed` before comparing windows, especially after installation.
A missing hour is unknown. Avoid dividing requests by visitor counts to infer
the cost of loading a page.

## Local route cost measurement

Use a fresh isolated checkout per revision, the same public web environment,
and an unused local port. Install web dependencies and use a private temporary
directory. From the repo root in a dedicated terminal run the following.

```sh
umask 077
export QUADFILE_COST_LOG="$(mktemp)"
NODE_OPTIONS="--require=$PWD/tools/performance/route-cost.cjs" \
  npm --prefix web run dev -- --hostname 127.0.0.1 --port 3331 &
server=$!
echo "Server PID $server"
```

Once ready, run `node tools/performance/route-cost.cjs 3331` in that shell.
Stop this dedicated server when done. Use the same harness from the candidate
for both revisions. Keep other clients off this port. With a live public API
this makes real reads. Never use admin credentials. Each line gives an ordered
route's first or repeat REST count and a hash of normalized response text.
Inspect any changed hashes before accepting a saving. A text hash cannot
detect changes to link targets, hidden data or structured markup.

These are Next development server reads, including shared caches populated
by earlier routes. They exclude CDN hits, browser prefetch and static builds.
A repeat render measures reuse within this process. It cannot estimate
traffic per visitor or production ISR hit rates.
