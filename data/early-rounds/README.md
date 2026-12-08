# Early-round announcements (PRD 042)

Curated, sourced early-round figures for 66 selective colleges: 63 in the
December tracker, plus Villanova, Colorado College and Trinity College, which
the Quadfile Early Index ranks. One file, `schools.json`, validated against
`schema/early-rounds.schema.json` in CI.

Each record holds:

- **Plan**: `route_kind` (`early-decision` for binding ED, ED I/II and ED + EA;
  `early-action` for EA, REA and SCEA-only schools), `early_plan_code`,
  `early_plan_label`, and `plan_change_2026_27` for this cycle's new plans.
- **`dec_2025`** (Layer 2, Class of 2030): what the school announced last
  December, with status, counts, the rate (labeled *Calculated by Quadfile* or
  *School-reported*), a footnote saying what the numbers include, and the
  primary source link and type.
- **`dec_2026`** (Layer 3, Class of 2031): this December's status (`Released`,
  `Partial`, `Pending`, `Not announced`), scheduled date, figures once
  released, source, and `last_checked`.
- **`watcher`**: the newsroom and student-paper URLs the daily watcher reads.
- **`index_audit`**: Early Index notes: whether the non-ED pool blends an
  Early Action round, a public audit note, and a `holdout_reason` that keeps a
  school out of the ranked table until its source file is checked.

## Rules

- **Primary sources only.** The school's newsroom or admissions office first,
  then its student newspaper. Never a consultant or aggregator site; the
  validator rejects their domains.
- **Counts as published.** `calculated_rate` must equal `admitted /
  applications`; a school's own rounded rate goes in `published_rate`.
- **A person confirms every December figure** before it goes in this file.
  The watcher only proposes candidates.
- **Canonical school ids only**, never an alias slug.

## Daily workflow (December 8 to 23)

```sh
cd /path/to/quadfile
python3 tools/early_rounds/watch.py                      # writes scratch/early-watcher/candidates-YYYY-MM-DD.json
python3 tools/early_rounds/watch.py --school johns-hopkins --school uf   # release days
```

Read the candidates, open the primary post, then edit `schools.json`
(`dec_2026` figures, footnote, source, `last_checked`, and `last_verified` at
the top). Then:

```sh
python3 tools/early_rounds/validate.py --sync   # validates and copies to web/src/data/early-rounds.json
python3 -m pytest tools/early_rounds -q
```

Commit both JSON files. Merging to `main` redeploys the site, and the
early-round pages and `/early-index` pick up the change on deploy. The web
copy exists because Next builds from `web/` and cannot import files above
it; the validator fails if the two drift.

## Provenance

Seeded on 2026-12-08 from the Early Round Tracker workbook with
`tools/early_rounds/seed_from_workbook.py` (one-time; the JSON is the source
of truth now). Watcher URLs were checked that day with one throttled pass.
A few school sites answer automated requests with a bot wall (HTTP 403); those
URLs are kept because they are the school's own newsroom, and the watcher
lists them under `fetch_errors` so a person checks them by hand.

License: CC BY 4.0, like the rest of Quadfile's derived data.
