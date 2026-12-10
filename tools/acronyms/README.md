# acronyms: search-only school acronyms and short names

Lets school search find `nd` (Notre Dame), `bc` (Boston College), `uiuc`,
`vt`, `tamu`, `cmu`, and shared acronyms such as `osu` (Ohio State, Oregon
State, Oklahoma State) and `usc` (Southern California, then South Carolina).
Issue #680.

Three sources, all keyed by IPEDS UNITID:

1. **IPEDS HD2024 `IALIAS`**: the alias list each school reports to NCES.
   Public domain U.S. federal data.
2. **The school's own `.edu` domain** (`nd.edu` → `nd`), only when exactly
   one in-scope school uses that domain root. System and multi-campus roots
   (`psu.edu` covers 21 Penn State campuses) are skipped.
3. **[`data/search_acronyms.yaml`](../../data/search_acronyms.yaml)**: a short
   curated list of additions and denials.

The output, [`data/college-acronyms.json`](../../data/college-acronyms.json),
feeds two places:

- `public.institution_search_alias`, through `load_acronyms.py`. The coverage
  refresh unions it into `institution_cds_coverage.aliases`, which the
  `search_institutions` RPC reads (header search, homepage, Cmd+K, MCP
  `search_schools`).
- The `/browse` Discovery dataset, through
  `tools/discovery_v2/build_discovery_dataset.py` (Quick-Add and MCP
  `did_you_mean`).

These aliases never touch `institution_slug_crosswalk`. Crosswalk aliases
(from `data/search_nicknames.yaml`) also serve 308 redirects and merge
documents, so an alias there must name exactly one school. A search alias
may name several.

## Rules

Each IALIAS value is split on `|`, `,`, `;` and `/`. A candidate token
(an IALIAS fragment or a `.edu` root) is dropped when it:

- starts with "the " (a comma split a legal name);
- is over 30 characters or 4 words;
- is a generic word (`western`, `state`, `college`, ...);
- is denied in the YAML;
- already matches the school's slug or one of its aliases, or is a prefix of
  its slug, name or an alias (search already ranks it there);
- equals another school's slug or crosswalk alias (Rose-Hulman's IALIAS
  `RPI`).

Tokens of 3 characters or fewer are never emitted automatically. They go to a
review queue until the YAML adds them for a specific school, because `ut.edu`
belongs to the University of Tampa and IALIAS gives `BC` to Broward College.

## Regenerate

```bash
cd /path/to/quadfile
# Optional: re-read the in-scope school list (one read-only anon fetch).
python3 tools/acronyms/build_acronyms.py --refresh-snapshot --hd-zip /path/to/HD2024.zip
# Or rebuild from the committed snapshot:
python3 tools/acronyms/build_acronyms.py --hd-zip /path/to/HD2024.zip
python3 tools/discovery_v2/build_discovery_dataset.py --aliases-only
python3 -m pytest tools/acronyms tools/discovery_v2 -q
```

`HD2024.zip` is the NCES complete data file for the 2024 institutional
characteristics header (default path `tools/finder/.ipeds-cache/HD2024.zip`).
The build writes the dataset, prints a reach report (emitted and dropped
tokens per rule, shared `.edu` roots, short tokens waiting for review, and the
fixture pass count) and saves it with `candidate-queue.json` under
`scratch/acronyms-run/`. It exits 1 if a fixture query fails. `--check` exits
1 if the committed dataset is stale.

`--aliases-only` rewrites only the `aliases` field of the committed Discovery
files, for when the full IPEDS and CDS build inputs are not on hand. A full
build merges the same aliases the same way.

## Load

```bash
# Offline validation (default, never writes).
python3 tools/acronyms/load_acronyms.py
# Compare with the database (read-only).
python3 tools/acronyms/load_acronyms.py --db-url "$DATABASE_URL"
# Replace every row and rebuild coverage, in one transaction.
python3 tools/acronyms/load_acronyms.py --db-url "$DATABASE_URL" --apply --refresh
```

`--apply` needs migration `20261210120000_institution_search_alias.sql`,
applied from `main` after the pull request merges.

Connection, first match wins: `--db-url`, then the libpq `PG*` variables when
`PGHOST` is set, then `QUADFILE_DATABASE_URL`, then `DATABASE_URL`. Export the
pooler as `PGHOST` and friends; a `DATABASE_URL` sourced from `.env` then
cannot win. The loader refuses an empty dataset (`--allow-empty` to override)
and an `--apply` that would remove more than 20% of the table's rows
(`--allow-shrink`).

Before regenerating, refresh the snapshot with `--refresh-snapshot` so new
schools and slug changes are seen.

## Fixture

[`data/search-acronym-fixture.json`](../../data/search-acronym-fixture.json)
lists real queries with the school that must come first, and for shared
acronyms the schools that must be in the top 3. Two tests read it:

- `test_acronyms.py`, against `search_rank.py`, a Python copy of the
  `search_institutions` ranking (checked against the real RPC on a local
  database when the migration was written: 80 queries, no differences).
- `web/src/lib/__tests__/search-acronyms-fixture.test.ts`, against
  `searchCatalog` over the Discovery files.

If the RPC ranking changes, change `search_rank.py` in the same pull request.

## License

IPEDS data and domain names are public facts; NCES IPEDS is public domain.
The curated YAML and the compiled dataset are Quadfile structured data under
CC BY 4.0 ([`DATA_LICENSE.md`](../../DATA_LICENSE.md)). School names and
trademarks belong to the schools.
