# Discovery v2 dataset (PRD 049)

Builds the static JSON that `/browse` Discovery ranks in the browser:
`web/public/data/discovery/v1/{schools-core.<hash>.json, schools-extended.<hash>.json, manifest.json}`
plus the Python/TypeScript parity fixture `web/src/lib/__fixtures__/discovery-parity.json`
and an audit report at `scratch/discovery_v2/audit-report.md`.

## Inputs (not committed)

```
scratch/ipeds/
  2022-23-final/           GR2022, GR2022_PELL_SSL, DRVGR2022, FLAGS2022, release.json
  2023-24-final/           same tables for 2023
  2024-25-provisional/     same tables for 2024, plus HD2024, IC2024, ADM2024,
                           EF2024A, DRVEF2024, SFA2324, COST1_2024, S2024_IS, EAP2024
  2024-25-datacenter/      EF2024D.zip
  C2024_A.zip              completions (first + second majors)
  scorecard-institution.zip
scratch/discovery_v2/cds-cache.json   CDS admissions (incl. sat_submit_rate) / merit / campus fields
```

## Export the CDS cache

`export_cds_cache.sql` writes `cds-cache.json` from production with one
read-only query. It needs the database password, so run it from a machine that
has `~/Projects/quadfile/.env`. The direct database host is IPv6 only; use the
session pooler, and pass the password in the environment, not in a URL.

```
cd <repo root>
mkdir -p scratch/discovery_v2
(set -a; . ~/Projects/quadfile/.env; set +a
 PGPASSWORD="$SUPABASE_DB_PASSWORD" PGHOST=aws-1-us-west-2.pooler.supabase.com \
 PGPORT=5432 PGDATABASE=postgres PGUSER="postgres.$SUPABASE_PROJECT_REF" \
 /opt/homebrew/opt/libpq/bin/psql -X -q -At -v ON_ERROR_STOP=1 \
   -f tools/discovery_v2/export_cds_cache.sql -o scratch/discovery_v2/cds-cache.json)
```

Every key is always present, and an unreported `sat_submit_rate` is `null`.
The build stops if a `browser` row lacks that key. Do not add it by hand: a
made-up `null` publishes SAT ranges for filings that report a 0% share.

The script that made the 2026-12-10 snapshot was not committed, so this query
was rebuilt from the builder and checked against the shipped bundle on
2026-12-12. A class-size share with only one of the
2-9 and 10-19 bands reported counts that band, where the snapshot left it
blank. Some merit and class-size values differ from that snapshot: read
the audit report and the bundle diff before committing a rebuild.

## Run

```
cd <repo root>
python3.12 -m venv scratch/discovery_v2/venv
scratch/discovery_v2/venv/bin/pip install pyyaml pytest
scratch/discovery_v2/venv/bin/python tools/discovery_v2/build_discovery_dataset.py \
  --ipeds-dir scratch/ipeds --cds-cache scratch/discovery_v2/cds-cache.json
scratch/discovery_v2/venv/bin/python -m pytest tools/discovery_v2 -q
cd web && npx vitest run src/lib/__tests__
```

The build stops (non-zero exit, nothing written) on any reconciliation
mismatch against DRVGR, an SPD-15 race-column change, a ranking-publisher key,
or a rate, gap or percentile leaking for a cohort under 30. Output is
deterministic: rerunning on the same inputs gives the same file hashes.

`ranker.py` mirrors `web/src/lib/discovery-ranker.ts`; change both together and
regenerate the fixture by rerunning the build.
