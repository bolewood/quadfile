# extraction_worker

The worker reads supported structured formats and preserves historical evidence.
New Docling conversion is retired in this revision. Check the **deployed** ref
before inferring what a running worker does. See the [retirement ledger](../../docs/quadfile-2.md#docling-retirement).

Python worker that turns archived source files into structured canonical
extracts. Polls pending rows newest-first, routes to a tier-specific extractor
based on byte-derived `source_format`, and writes the result back as a
`cds_artifacts` row with `kind='canonical'`.

This is the M2 half of the pipeline. M1 (discovery) archives the source bytes; M2 (here) turns them into structured data keyed by canonical CDS question number.

## What's in the directory

| File | Purpose |
|---|---|
| `worker.py` | Polls pending rows, checks source identity, routes supported bytes, reports review needs and refreshes projections after successful writes. |
| `tier4_extractor.py` | Historical conversion reader for explicit re-cleaning only. |
| `tier4_cleaner.py` | Schema-targeting post-processor for Docling output. Parses markdown tables, maps row labels to canonical question numbers, handles the common table shapes across the corpus (B1 gender columns, B2 race/ethnicity, C10 class rank, etc.). Bulk of the Tier 4 logic lives here. |
| `preview_c9_percentile_columns.py` | Offline preview of C9 rows where a filing printed only the 25th and 75th percentiles and the extract stored the 75th as the median. Recommends a row only when the digest-matched original shows it. Needs an explicit `--held` list and writes only its own report. Applying a row is a separate, approved data change. |
| `pdf_text.py` | Per-page PDF text with a pdfium fallback when pypdf cannot read a page, so a PDF with a good text layer is not sniffed as scanned. |
| `source_metadata.py` | Captures embedded source-file metadata (PDF `/CreationDate`, `/ModDate`, `/Producer`; XLSX `dcterms`) that the worker persists to `cds_documents`. |
| `dependency_check.py` | Startup guard: exits unless the venv matches `requirements.lock` (override with `--allow-dependency-drift`). |
| `host/` | Pinned worker image, bounded runner and timer. |
| `db_guards.py` | Database guards for every run that processes documents: a health check before each document (`--db-memory-floor-mb`) and the single-bulk-reader lease (`public.worker_leases`). See "Database guards". |
| `html_to_markdown.py` | Tier 6: normalizes archived HTML into the pipe-delimited markdown the Tier 4 cleaner consumes. |
| `revalidate_notify.py` | After a run, POSTs changed `school_id`s to `/api/revalidate` so only those school pages regenerate (see below). |
| `backfill_quality_flags.py` | Adds missing data-quality flags (`low_coverage`, single-section) to already-extracted Tier 1/Tier 2 documents. `blank_template` hides a document, so only the worker sets it, when the extraction reads no fields and the archived file adds nothing to an official blank form (`tools/data_quality/blank_flag_check.py`); it never replaces `low_coverage` or `wrong_file`. Every other zero-field file is `low_coverage`, which the corpus audit lists for review. |
| `b1_derive_totals.py` | Derives CDS B1 "All" gender totals from FT + PT components when the source leaves them blank. |
| `requirements.txt` / `requirements.lock` | Python 3.12 dependencies and universal lock. |

## Reproducible extraction

Use a fresh environment with the checked-in lock. Compare values and evidence
when changing a parser. Keep the producer version attached to its output.
The [old renderer measurements](https://github.com/bolewood/quadfile/blob/3de2bc872daa870c0335809f03f3d1dd5382bf12/tools/extraction_worker/README.md#installed-fonts-change-the-output)
explain why a historical conversion cannot be recreated simply by reading
the same PDF on a different machine.

## Database guards

Every run that processes documents, on any machine, uses two guards from
`db_guards.py`:

- **Health check.** Before each document the worker reads the database
  host's available memory from the project's metrics endpoint. Below
  `--db-memory-floor-mb` it waits, checking every 45 seconds and renewing the
  lease meanwhile; if the host stays low for `--db-memory-wait-minutes` (or
  until the run's `--deadline-minutes`) it stops gracefully. The rest of the
  documents keep their status for the next run, the summary says
  `early_stop_cause: db_memory_low`, and the ledger records the stop as
  `deadline`. `--db-memory-floor-mb 0` turns the check off; runs of five
  documents or fewer skip it.
- **One bulk reader at a time.** The run takes the `bulk_reader` lease in
  `public.worker_leases` at start, renews it during waits and right before
  each document, and releases it at the end (also on SIGTERM). A run that
  finds the lease held exits 0 without work and writes a summary with
  `bulk_reader_lease: held_by_other`. A crashed run's lease expires after
  `--lease-ttl-minutes` (default 30). The holder is `<trigger>:gha-<run id>`,
  `<trigger>:host-<QUADFILE_WORKER_HOST_LABEL>` or `<trigger>:local`, never a
  hostname. `--no-bulk-reader-lease` skips it. Other scripts that bulk-read
  `cds_artifacts` should take the same lease.

What happens when a guard itself fails:

- Metrics unreadable when a document starts: the run continues (said once in
  the log). Unreadable after a low reading: it keeps waiting.
- Lease functions not deployed (before the migration is applied): the run
  continues with `bulk_reader_lease: unavailable`.
- Lease call failing for another reason (timeout, 5xx): retried twice, then
  the run exits 2 without work (`bulk_reader_lease: error`). Renewals that
  fail past the lease's expiry stop the run (`lease_lost`).

## Running on an owned machine

The scheduled drain and operator batches (re-drains, re-clean passes) run on
bolewood-gpu-1 with Docker (#574). The GitHub schedule only checks for
bot challenges. A manual GitHub extraction shares the host's database lease.
Nothing stays running between batches: a systemd timer starts one
batch, the batch runs in `docker run --rm`, and the worker exits.

Files, all in `host/`:

- `Dockerfile`: pinned Python, Poppler, Tesseract and locked dependencies.
  The image has no layout models. Mount the checkout read-only. Keep images local.
- `quadfile_worker.py`: locks the batch, updates the clean checkout to
  `QUADFILE_DEPLOY_REF` (the scheduled host selects `production`), builds missing
  images and records start and finish heartbeats. Changes to the lock,
  Dockerfile or Python version change the image tag. Preserve a rollback
  image under a separate tag before upgrade since old hash tags are removed.
  The wrapper that fetches an update finishes that run with its old code.
  Keep the empty `warmup.py` path for that first update.
- `quadfile-worker.service` and `quadfile-worker.timer`: one batch every 4
  hours at 17 past (00:17, 04:17, ... UTC). A batch stops itself within 100
  minutes, so batches never meet. `Persistent=true` runs a missed
  batch after boot. On stop or timeout the wrapper gets SIGTERM and
  runs `docker stop` (the container runs under the Docker daemon, outside the
  unit): the worker releases its lease, and the finish heartbeat says error.
  A signal before the worker starts lets the current step (git, a build)
  finish and starts no worker.

Layout on the machine:

| Path | Owner, mode | Holds |
|---|---|---|
| `/srv/quadfile/repo` | `quadfile`, 755 | A clean checkout detached at the selected deployment revision |
| `/srv/quadfile/out` | `quadfile`, 750 (group `quadfile` reads) | One folder per batch (`<UTC time>-schedule` or `-operator`) with `summary.json`, `worker.log` and `heartbeat.json`, kept 30 days |
| `/srv/quadfile/etc` | `quadfile`, 700 | `worker.env`, mode 600 |

Use the existing isolated service account and approved operator route.
The original setup instructions below describe a dedicated Docker host.
Production uses a rootless runtime. Do not change access or group membership
to run a batch.

`worker.env` holds `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (required),
and `QUADFILE_REVALIDATE_URL` and `REVALIDATE_SECRET` (optional: school pages
are refreshed after a run when both are set). One `NAME=value` per line,
without quotes: Docker passes quotes on as part of the value, so the wrapper
refuses them, as it refuses spaces, control characters and empty required
values. The file must belong to the user running the wrapper and have mode
600. Errors name variables, never values. The worker reads the database pair
from the file, mounted read-only; only the two revalidation values are put in
the container's environment.
The owner places this file; no script or agent handles the key.

What a batch runs:

- **Scheduled**: `worker.py --limit 25 --deadline-minutes 100
  --reconcile-pending --trigger schedule`, plus `--seed-projection-metadata`
  on the 08:17 UTC batch only (it rewrites about 8,700 metadata rows; once a
  day is enough, and a day whose 08:17 batch is missed does not seed). That is
  more than the runner's 5, so the health check (runs over five documents)
  applies.
- **Operator**: the arguments given after `--`, with `--trigger operator`.
  The wrapper sets `--env`, `--trigger` and `--summary-json` itself and
  refuses `--run-url` and `--no-bulk-reader-lease` (and abbreviations of all
  five).

Containers run as the wrapper's user (`docker run --user`), not as root,
with 12 GB of memory and 12 CPUs, and keep the network
(Supabase, Storage, the revalidation endpoint). The lease holder is
`<trigger>:host-<label>`; the label comes from `QUADFILE_WORKER_HOST_LABEL` in
the service environment (default `owned`). Keep machine names out of it.

```bash
# On <host>, as the operator, after the setup below
sudo -u quadfile /srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py build
sudo -u quadfile /srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py run -- --limit 5
sudo -u quadfile /srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py run -- \
  --requeue-document-ids <uuid>,<uuid> --force-reextract
systemctl list-timers quadfile-worker.timer
journalctl -u quadfile-worker.service --since today
```

Exit codes: the worker's own; 2 when the wrapper refuses (dirty checkout,
env file, arguments, a non-default root under sudo, failed build); for the
timer, 0 when another batch holds the machine's lock (1 for an operator
batch). The heartbeat turns red when the worker exits non-zero, so the
existing lamp and notifier report a failed batch. A guard hold (a document
whose new extraction would lose fields, a headline row or a table, so the
served one is kept) counts toward the ledger's failed attempts under
`low_coverage`. The worker exits 0 when holds are its only failures. Both
host and manual GitHub heartbeats include holds in `failed` and report the
subset in `held_count`. Subtract that subset to count other failures only
when the heartbeat contains it. Older heartbeats lack the breakdown.
A run that extracted nothing
while files wait shows late (amber), whether its documents were held or it hit
its cap. The lamp goes down after 11 hours with no scheduled ok run (measured
from when the last ok batch finished): one missed batch followed by a long
one stays up, and about two missed batches turn it down.

### Operator batches through sudo

Operators are not in `docker`. They run the wrapper as `quadfile` through one
sudoers rule that allows `build` and `run -- <worker arguments>` and nothing
else (no `--root`, no `--host-label`, no `scheduled`):

```
# /etc/sudoers.d/quadfile-worker-<operator> (mode 440)
<operator> ALL=(quadfile) NOPASSWD: /srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py build, /srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py run -- *
```

What keeps that from reaching more than a batch:

- sudo resets the environment, so `QUADFILE_ROOT` and
  `QUADFILE_WORKER_HOST_LABEL` do not pass; the rule has no `SETENV`. The
  wrapper does not rely on that alone: git and docker always get HOME set to
  the root, a fixed PATH and no `GIT_*` or `DOCKER_*` variables, and run from
  the root, so a caller's `~/.gitconfig`, `~/.docker` or `DOCKER_HOST` is
  never read.
- Under sudo the wrapper refuses any root but `/srv/quadfile`, so the
  checkout, the image built from it, the env file and the mounts are the ones
  the service uses.
- The worker arguments go to `worker.py` inside the container, after the
  image name: they cannot add Docker options or mounts (tested with `-v`,
  `--privileged`, `--mount`, `--network`, `--entrypoint` and `--env-file`).
  Options the wrapper sets are refused.
- The script and the checkout belong to `quadfile` (755): an operator cannot
  change them. Review the deployed branch before running an operator batch.

### Original Docker setup (historical)

Needs Docker Engine (Ubuntu: `docker.io`), `git` and `python3`. As a user with
sudo:

```bash
sudo useradd --system --user-group --home-dir /srv/quadfile --no-create-home \
  --shell /usr/sbin/nologin quadfile
sudo usermod -aG docker quadfile
sudo install -d -o quadfile -g quadfile -m 755 /srv/quadfile /srv/quadfile/repo
sudo install -d -o quadfile -g quadfile -m 750 /srv/quadfile/out
sudo install -d -o quadfile -g quadfile -m 700 /srv/quadfile/etc
sudo -u quadfile git clone --quiet https://github.com/bolewood/quadfile.git /srv/quadfile/repo
```

Place `worker.env` without printing it. On the machine that has the values,
write a file with only the four variables above (mode 600), copy it to your
home directory on the machine, install it, and remove both copies:

```bash
chmod 600 ./worker.env
scp -p ./worker.env <host>:quadfile-worker.env
ssh -t <host> 'sudo install -o quadfile -g quadfile -m 600 ~/quadfile-worker.env /srv/quadfile/etc/worker.env \
  && shred -u ~/quadfile-worker.env'
shred -u ./worker.env 2>/dev/null || rm -P ./worker.env   # rm -P on macOS
```

Install the units (enable the timer only after a watched first batch):

```bash
sudo install -m 644 /srv/quadfile/repo/tools/extraction_worker/host/quadfile-worker.service \
  /srv/quadfile/repo/tools/extraction_worker/host/quadfile-worker.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo -u quadfile /srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py build
sudo -u quadfile /srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py run -- --limit 5
sudo systemctl enable --now quadfile-worker.timer
```

The unit files are copies: after a change to them, install them again and
run `systemctl daemon-reload`.

Give each operator the sudoers rule above and read access to `out/`, then
take them out of `docker` (it takes effect at their next login). Check the
rule with `visudo` before it goes in place:

```bash
OP=<operator>   # a login name: letters, digits, hyphens
W=/srv/quadfile/repo/tools/extraction_worker/host/quadfile_worker.py
T=$(mktemp)     # yours, mode 600: no one else can swap it before install
printf '%s ALL=(quadfile) NOPASSWD: %s build, %s run -- *\n' "$OP" "$W" "$W" > "$T"
sudo visudo -cf "$T" \
  && sudo install -o root -g root -m 440 "$T" "/etc/sudoers.d/quadfile-worker-$OP"
rm -f "$T"
sudo visudo -c
sudo usermod -aG quadfile "$OP"
sudo gpasswd -d "$OP" docker
```

One file per operator (`quadfile-worker-<operator>`), so adding one does not
replace another.

## Usage

```bash
cd tools/extraction_worker

# One-time setup (Python 3.12, see /.python-version)
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.lock

# Run one pass over the queue
python worker.py

# Work one school at a time (useful for debugging a specific case)
python worker.py --school yale --limit 1

# Run a bounded drain and write the same summary JSON used by ops Actions
python worker.py --limit 25 \
    --seed-projection-metadata \
    --summary-json ../../scratch/extraction-summary.json

# Isolate extraction from browser serving-table writes
python worker.py --skip-projection-refresh --limit 10

# Graceful CI/operator budget: stop before the hard timeout and still write
# summary/projection progress.
python worker.py --limit 25 --deadline-minutes 25 --summary-json ../../scratch/extraction-summary.json

# Repair rows stuck in extraction_pending when a prior run was cancelled after
# writing the current canonical artifact.
python worker.py --reconcile-pending --limit 100 --summary-json ../../scratch/reconcile-summary.json

# A re-extraction of the same file is held (the previous artifact stays) when
# it ends 10 or more fields lower (a month field and a day field that became
# one date field count as two), loses headline admissions rows, or loses
# most of one table (5 or more numbers and over half of what the table had,
# counting only numbers found nowhere else in the same section). Any tier's
# result that would become the served extraction with under half the fields of
# the one served now (when that has 50 or more) is held too. The worker
# reports the hold and retains the prior evidence. After checking the lost values against
# the PDF, write the new result with the matching switch:
python worker.py --requeue-document-ids <uuid> --document-ids <uuid> --force-reextract --accept-field-loss
python worker.py --requeue-document-ids <uuid> --document-ids <uuid> --force-reextract --accept-headline-loss
python worker.py --requeue-document-ids <uuid> --document-ids <uuid> --force-reextract --accept-table-loss

# Re-clean: run the current cleaner on the conversion a document's newest
# Tier 4 artifact of the same file stored, without converting the PDF again.
# The cleaning takes about a second instead of about thirty, and there is no
# conversion drift, because nothing is converted. Use it after a cleaner
# change, for named documents only.
# - The PDF is still downloaded, for its text layer and for the bounded OCR
#   pass on the documents that need it.
# - The new artifact records which artifact converted the PDF in
#   notes.conversion, and keeps that run's notes.docling_config.
# - The field-count, table and collapse guards apply as usual. The headline
#   guard only fires when the conversion lost the C1 numbers, which a re-clean
#   cannot do, so a cleaner change that drops a C1 value is caught by the
#   other guards or by the scoreboard, not by that one.
# - Documents are kept at least 8 seconds apart (--reclean-interval): each one
#   still reads and writes a large artifact row.
# - A document with no stored conversion of its current file, or whose stored
#   conversion used other settings (a different Docling config name or OCR
#   mode), is skipped. Review the source and edition identity separately.
#   Neither --force-reextract nor --include-failed can run a conversion.
python worker.py --requeue-document-ids <uuid>,<uuid> --force-reextract --reclean \
    --summary-json ../../scratch/extraction-drain/local/reclean.summary.json

# Fresh-year drain: process the newest archived CDS rows before old backlog
python worker.py --min-year-start 2025 --include-failed --limit 25

# Ledger and run-origin flags (used by the ops workflow; operators rarely
# need them): --trigger {schedule,dispatch,operator}, --run-url <actions url>,
# --replay-ledger-json <file> to replay a failed run's extraction-run ledger
# without reprocessing documents, --schema <path> (debug override: forces one schema for every
# document and disables year-aware dispatch), and --dry-run.

# Content-based year detection only, no extraction writes
python worker.py --detect-year-only                 # report
python worker.py --detect-year-only --write         # backfill detected_year
```

Read `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the repo root environment.

## GitHub Actions ops workflow

`.github/workflows/ops-extraction-worker.yml` runs extraction only on manual
dispatch. Its daily job still checks for bot-challenged documents. Manual
inputs are `limit`, `school`, `document_ids`, `requeue_document_ids`,
`include_failed`, `seed_projection_metadata`, `low_field_threshold`,
`min_year_start`, and `deadline_minutes` (default 100).
`source_format` is a `worker.py` flag, not a workflow input.
GitHub-hosted runs reject `limit` values over 100; full corpus drains should run
on an operator laptop or a self-hosted runner.

The default claim order is deliberately recency-first: the worker sorts by
content-derived `detected_year` when available, then archive-time `cds_year`,
then `discovered_at`. That means a fresh 2025-26 Yale file is handled before an
old historical backlog row. Use `--min-year-start` for intentional fresh-year
drains and leave it unset for normal backlog work.

Required GitHub Secrets:

| Secret | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL for worker reads/writes. |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role credential for archive, artifact, and projection writes. |

Optional (web cache refresh):

| Name | Kind | Purpose |
|---|---|---|
| `REVALIDATE_SECRET` | Secret | Shared secret for `POST /api/revalidate` (same value as the Vercel production env var). |
| `COLLEGEDATA_REVALIDATE_URL` | Variable (or secret) | `https://www.quadfile.org/api/revalidate`. |

When both are set, the worker POSTs the `school_id`s whose data changed
(re-extracted + projected, or reconciled) in batches of 100 after the run, so
only those school pages regenerate. School pages otherwise wait for the daily
sweep (`tools/ops/revalidate_pages.py`) or the 7-day ISR window. Best effort: short timeout, errors are logged
(`revalidate_notify_error`) and never change the exit code; no-op if either
value is unset. See `revalidate_notify.py`.

Manual revalidation:

```sh
curl -sS -X POST https://www.quadfile.org/api/revalidate \
  -H "Authorization: Bearer $REVALIDATE_SECRET" -H "Content-Type: application/json" \
  -d '{"school_ids": ["yale", "mit"]}'
# everything (lazy: pages rebuild on next visit; use sparingly)
curl -sS -X POST https://www.quadfile.org/api/revalidate \
  -H "Authorization: Bearer $REVALIDATE_SECRET" -H "Content-Type: application/json" \
  -d '{"all": true}'
```

Responses: `200 {revalidated, schools, tags, paths, rejected}`, `400` bad body
(max 100 ids, lowercase slugs), `401` bad token, `503` secret not configured.

Each workflow run uploads an `extraction-worker-summary` artifact containing
`summary.json` and `worker.log`. The JSON is designed for quick triage:

| Field | Meaning |
|---|---|
| `processed_count` | Number of rows claimed for the run. |
| `failure_count`, `held_count` | Failed attempts including holds, and the subset held by guards. |
| `unsupported_count`, `unsupported_docs` | Opened files requiring review. Excluded from both extracted and failed. |
| `mean_fields` | Mean populated canonical field count across successful artifacts. |
| `low_field_docs` | Documents below `--low-field-threshold`, with school/source details. |
| `extraction_counts` | Result buckets from the extraction pass. |
| `projection_counts` | Browser projection writes, skipped rows, and projection errors. |
| `reconcile_counts` | Rows repaired by `--reconcile-pending` without heavy extraction. |
| `documents` | Per-document action, producer, schema, field count, and error details. |

A review-only pass leaves the pending count visible. A zero exit code
means the run finished, even when no eligible data could be produced.
An unresolved queue can still show as late. Check the summary and the
oldest pending source before assuming an outage. No new run-ledger item
is written for an unsupported file. Hard failures still exit non-zero. Failure classification uses the action name before any
parenthesized detail, so actions such as `html_no_tables (0 fields)` cannot be
misreported as success. The workflow keeps its summary, notification, and
artifact steps on `if: always()`, which makes the run visibly red without losing
the evidence needed to diagnose it.

The workflow always passes `--reconcile-pending` unless `--force-reextract` is
used locally. This keeps cancelled or timeout-interrupted rows from accumulating
in the pending queue when their current-source artifact already exists.

## CI workflow

`.github/workflows/ci.yml` is intentionally minimal. It runs Python unit tests
for the extraction worker/browser projection, Deno tests for Supabase functions,
and the Next.js typecheck/build. It does not perform live extraction, service
role writes, projection rebuilds, or document conversions.

## Historical repairs

The PRD 006 writer and benchmark have been retired. Keep compatible repair artifacts with their original base. See [the read contract](../../docs/tier4-llm-fallback.md).

## Tier routing

The stored format can describe an older revision. Inspect the selected
bytes before routing. An unmapped form or a visual workbook that would
previously have required conversion goes to review. The scheduled pass
prioritizes readable and unclassified inputs. When over capacity it rotates
one slot through the remaining rows so stale labels can be reconsidered.
When new unsupported bytes on a pending row have a stale or missing format,
the worker can correct that label only against the same source digest and
pending status. The document cap and deadline still apply. A review can involve another
source read on a later pass. There is no retry database.

| source_format | Tier | Status | Extractor |
|---|---|---|---|
| `xlsx` | 1 | Shipped 2026-04-20; hardened 2026-05-03 | [`tools/tier1_extractor/extract.py`](../tier1_extractor/) — template or embedded answer-column cell-position map + openpyxl. ~100% accuracy when school uses the standard template or preserves workbook-native question/answer columns. |
| `pdf_fillable` | 2 | Shipped | `tools/tier2_extractor/extract.py` — `pypdf.get_fields()` + schema join. ~100% accuracy when applicable. |
| `pdf_flat`, `pdf_scanned` | 4, 5 | Review | Existing matching conversions may be re-cleaned explicitly. No automatic OCR fallback. |
| `docx`, `xls` | — | Review | No rendering to a temporary PDF. |
| `html` | 6 | Shipped 2026-04-20 | `html_to_markdown.py` (BeautifulSoup + lxml) normalizes archived HTML into the pipe-delimited markdown shape the Tier 4 cleaner already consumes. No bespoke parser — reuses `_parse_markdown_tables` + `_normalize_label` + `SchemaIndex.filter`. MIT 2024-25 reference: 152 fields populated. Archived bytes are served with `text/plain` content-type from the public sources bucket to prevent XSS. Producer: `tier6_html`. See [PRD 008](../../docs/prd/008-html-extraction.md). |

Unsupported conversion routes stay visible for review. Never submit pending
rows as a batch to the [edition client](../editions/README.md). That path checks
acquisition events and processing authority independently. A partial edition
may support individual observations. A receipt alone cannot complete a
canonical extraction or authorize publication.

## Year-aware schema dispatch

PRD 014 M3 made schema selection year-aware for deterministic extraction paths.
The worker loads all canonical `schemas/cds_schema_*.json` files at startup,
then chooses the schema for each document from `detected_year || cds_year`.
If no matching canonical schema exists, the worker falls back and records
`notes.schema_fallback_used: true`, `notes.schema_fallback_reason`, and
`notes.schema_version` on the artifact. A year newer than every schema falls
back to the newest one. Anything else (an undated file, a year before 2023-24)
falls back to 2025-26, which is pinned (`BASELINE_FALLBACK_SCHEMA_VERSION`):
those files cannot be on a newer form, and their stored results are keyed by
the 2025-26 numbering.
The canonical years are 2023-24, 2024-25, 2025-26 and 2026-27 (the
non-structural `schemas/cds_schema_*.json` files); 2019-20
through 2022-23 still use structural schemas/overlays only and therefore fall
back for deterministic extraction.

Tier 1 uses a schema-matched template cell map when one exists. The 2025-26
and 2026-27 templates use hidden AA/AC lookup columns (410 cells moved between
the two years, so the maps are not interchangeable); the 2024-25 template uses the reduced
section-tab layout. The archived 2023-24 XLSX is a visual form layout and
currently does not produce a Tier 1 cell map. If a map produces fewer than 25
populated values, Tier 1 scans the workbook itself for embedded Question Number /
Answer columns and uses that map only when it recovers more fields. Tier 2 joins
AcroForm values against the selected schema. Tier 4, Tier 5, and Tier 6 pass a
year-matched `SchemaIndex` into the cleaner for schema filters and value
metadata.

2026-27 keeps the 2025-26 question numbers and adds twelve fields. Tier 1 and
Tier 2 read all twelve through the template's own cell map and form names when
the file is on the 2026-27 form. A school can also file 2026-27 data on the
2025-26 form; `resolve_schema_for_form` detects a spreadsheet or fillable PDF
that carries none of the names 2026-27 added and reads it with the 2025-26
schema (`schema_fallback_reason: form_is_2025-26`). The
Tier 4 cleaner treats 2026-27 as the 2025-26 numbering (`_NUMBERED_LIKE_2025_26`)
and does not read the twelve new fields yet.

Known limitation: Tier 4's hand-coded phrase/field maps are still maintained
against the 2025-26 reference frame. M3 makes `SchemaIndex.filter()` and schema
metadata year-aware, but the full phrase-matcher conversion is deferred to
PRD 014 M6.

## Year detection (ADR 0007)

`worker.py` uses `detect_year_from_pdf_bytes()` on the PDFs it opens and writes the result to `cds_documents.detected_year`. This is the authoritative year per [ADR 0007](../../docs/decisions/0007-year-authority-moves-to-extraction.md) — the content-derived year wins over the URL-derived guess that the resolver makes. Strict prefix-anchored regex ladder, `y2 = y1 + 1` span validation, collect-all-unique across pages 1-10. Adjacent `Common Data Set YYYY-YYYY` / `CDS YYYY-YY` titles match, and so do section-package layouts that print `Common Data Set`, a `Section …` heading, then the year on the following lines. A bare year in the body still does not count. One correction: the 2025-2026 PDF form prints `Common Data Set 2024-2025` in its page header, so when the single title year is X and every `as of October 15, YYYY` date on those pages names the fall after X began, the year is X+1 (`year_after_stale_title`). Recall ~80% on PDFs; the rest remain `detected_year IS NULL` and consumers fall back to `cds_year` via `cds_manifest.canonical_year`.

To backfill `detected_year` after a detector change (read-only first):

```
python tools/extraction_worker/worker.py --detect-year-only --school university-of-kansas
python tools/extraction_worker/worker.py --detect-year-only --school university-of-kansas --write
```

`--write` updates `cds_documents.detected_year` only. It does not re-extract.

## See also

- [`tools/tier2_extractor/`](../tier2_extractor/) — the Tier 2 extractor this worker calls
- [`tools/tier_probe/`](../tier_probe/) — backfills `source_format` so the router can route
- [`docs/decisions/0006-tiered-extraction-strategy.md`](../../docs/decisions/0006-tiered-extraction-strategy.md) — the tier ladder rationale
- [`docs/decisions/0007-year-authority-moves-to-extraction.md`](../../docs/decisions/0007-year-authority-moves-to-extraction.md) — why year lives here, not in the resolver

## Template overlay (PRD 038 M3; off by default)

`overlay_entry.py` runs the PRD 038 template overlay as its own entry point and writes a `kind='cleaned'`,
`producer='tier2_template_overlay'` artifact. It is never imported by `worker.py` at module load.

**Contract: one serial writer.** There is no database uniqueness on overlay artifacts. Before extracting, the tool skips a
document when an overlay with the same (document, producer version, field-map version, source sha, Lane 2 requested)
exists; two concurrent writers can both insert, which is harmless because the newest eligible overlay wins in every
selector. This is a best-effort skip, not general idempotency.

- `python tools/extraction_worker/overlay_entry.py --env .env --document-ids <id>,<id> --no-lane2`: dry run (the default):
  extract and print a summary, write nothing. Add `--write` to insert the artifact. Neither mode writes a heartbeat or
  ledger row, refreshes the projection or notifies the web. Lane 2 (numeric OCR) costs roughly 2 minutes per vector-path
  document; `--no-lane2` skips it.
- `--rehold [--hold-threshold 0.10|off] [--hold-classes numeric,choice,checkbox_box] [--write]`: no extraction; recompute
  `held` from the stored comparison facts and append a new artifact. The Tier 4 disagreement hold is OFF unless a threshold is
  given (`--hold-threshold 0.05`, or `OVERLAY_HOLD_THRESHOLD` in the environment or `--env FILE`); structural holds always apply.
- `--pdf-dir DIR --out-dir DIR`: local mode over `<sha256>.pdf` files, no database.
- `OVERLAY_WORKER_ENABLED=1` makes the routine worker loop call the overlay on supported outcomes (default off; never
  under `--dry-run`).
- Serving (PRD 038 A15): the default served set is `numeric,choice,checkbox_box,ocr_numeric` (OCR from vector pages only) in the Python projection,
  the web and the SQL view; `OVERLAY_SERVE_CLASSES` overrides it in Python and the web and `none` serves nothing. See
  `tools/browser_backend/overlay_serving.py` and PRD 038 A13/A14. The raw artifact rows are publicly readable through
  the `cds_artifacts` API; no selected-result consumer serves overlay values unless that variable names classes.
