# Contributing to Quadfile

Thanks for thinking about contributing. This project is designed around community help from day one, and there are a few specific ways you can make a real difference.

## Ways to contribute

### 1. Add a school we don't yet track

If Quadfile doesn't know about a school's CDS, it's almost always because the school's website doesn't match our default URL patterns. The fix is usually one entry in [`tools/finder/schools.yaml`](tools/finder/schools.yaml).

Minimum entry:

```yaml
- id: your-school-slug
  name: Your School Name
  domain: yourschool.edu
  ipeds_id: '123456'
  discovery_seed_url: https://yourschool.edu/institutional-research/common-data-set
  scrape_policy: active
```

Use the existing entries (Carnegie Mellon, Columbia, Harvard, and so on) as reference for edge cases, such as schools that publish separate CDS files per sub-institution.

Run both offline guards from the repository root with Python 3.12 and PyYAML installed in your virtual environment (`python3 -m pip install PyYAML==6.0.3`).

```bash
python3 tools/finder/identity_guard.py
python3 tools/finder/school_redirect_guard.py
```

The guard checks every curated `name`, `domain`, and `ipeds_id` claim against the checked-in official NCES identity snapshot. If an institution has moved to a new public slug, preserve the old slug in `retired_aliases` so existing links continue to redirect; do not reuse it for another school.
Keep [`web/src/data/school-redirects.json`](web/src/data/school-redirects.json)
in sync with those reviewed aliases. The redirect guard fails when the manifest
is missing an alias, contains an extra alias, or points at a conflicting school.

Open a PR with the new entry and a short note saying how you found the URL. Discovery and acquisition remain subject to review and the school's policy. Adding a URL grants no processing or publication rights.

Hard schools usually need one of two other files instead of (or as well as) a `schools.yaml` entry:

- [`tools/finder/school_overrides.yaml`](tools/finder/school_overrides.yaml) holds per-school `browse_url`, year-tagged `direct_archive_urls` (Box/Drive/SharePoint listings, and Archive.org snapshots for PDFs a school has taken down), and `hosting_override` blocks. Pin Wayback captures as complete `id_` URLs (toolbar URLs return HTML, and some captures truncate at 1 MB without `%%EOF`).
- [`tools/finder/waf_blocked_urls.yaml`](tools/finder/waf_blocked_urls.yaml) lists listings behind a WAF or JavaScript wall that the scheduled headless-browser archive job crawls.

### 2. Fix your own school's data

Open an issue with the school ID, filing year, question or field ID, affected population, actual reporting period and proposed correction. Give a public source link and the physical page or worksheet and cells when allowed. Keep respondent details and restricted material out of issues, logs and fixtures.

For a repeatable test, use an invented example or a cleared [ground-truth fixture](tools/extraction-validator/ground_truth/). Distinguish transcription errors from interpretation errors and corrections to the original document.

### 3. Check a historical observation

Start with the [architecture](docs/ARCHITECTURE.md) and [worked example](docs/portable-editions.md). Identify a real consumer. For a rate, test the numerator and denominator independently, including a blank, zero and unavailable period. Keep contradictory disclosures available for review. A correction needs a source reference, a record of the decision, a check across affected consumers and a way back.

From a fresh checkout with Node 22 and npm, run the history tests without a database or supplier account.

```bash
cd web
npm ci --ignore-scripts --no-audit --no-fund
npm test -- src/lib/cds-history.test.ts
cd ..
```

These tests exercise the committed observations against simulated manifest changes. They cannot verify the original questionnaire. The [retrospective](docs/quadfile-2.md) includes a standard-library recount.

### 4. Improve a reader or adapter

Use invented fixtures. Preserve order, labels, table alignment, marks, blanks, source locations and partial status. A reader can render an unfamiliar question without assigning a field ID. For a legacy regression, identify the remaining caller and show a before-and-after test. The original community cleaner registry is historical design material. A registry entry does not run code or publish a result.

## Development basics

- Python 3.12 (pinned in [`.python-version`](.python-version); CI uses 3.12), Node 22 (what CI and Vercel run), and Deno 2.x for Supabase Edge Functions.
- Python tooling takes its requirements from each tool's directory. For anything that runs extraction, build the venv from the lock file instead of installing packages by hand:

  ```bash
  cd tools/extraction_worker
  python3.12 -m venv .venv && .venv/bin/pip install -r requirements.lock
  ```

  The worker checks the interpreter and every pinned package at startup and exits on any mismatch (`dependency_check.py`), because different Docling or torch builds write different field values for the same PDF. Pass `--allow-dependency-drift` only for throwaway experiments.
- Architecture overview: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- Schema reference: [year-specific CDS schemas](schemas/). Keep existing IDs stable. Check the template year before comparing fields.
- Frontend: see [`web/README.md`](web/README.md).
- **Visual system** (read before touching any UI): [`web/DESIGN_SYSTEM.md`](web/DESIGN_SYSTEM.md). Canonical tokens in [`web/src/app/tokens.css`](web/src/app/tokens.css); live reference page at [`/design-system/`](https://www.quadfile.org/design-system/); handoff source archive in [`docs/design/`](docs/design/).

## Pull request conventions

- Conventional commit prefixes: `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, scoped by area (e.g., `feat(finder):`, `fix(extraction):`).
- One logical change per PR where possible.
- Reference the relevant PRD or ADR in the PR body when applicable.
- If you're changing an extractor, run the regression scorers in [`tools/extraction-validator/`](tools/extraction-validator/) and include the delta.
- User-visible changes bump [`VERSION`](VERSION) (four parts, `MAJOR.MINOR.PATCH.MICRO`) and add a [`CHANGELOG.md`](CHANGELOG.md) entry; recent PR titles carry a `vX.Y.Z.W` prefix. Docs-only and data-only PRs usually skip the bump. If you are not sure, say so in the PR and the maintainer will sort it out.

### Migrations and Edge Functions

- **Migrations reach production only from `main`.** Never run `supabase db push` from a feature branch, even for your own migration: it leaves production ahead of `main` and breaks `supabase db reset` for everyone else. Open the PR with the migration file; a maintainer applies it from a fresh `main` checkout after merge. Test a new migration against a seeded local database (`supabase db reset` on an empty one can fail, because some older migrations assume production data).
- **Edge Functions deploy from `main` too.** The `Deploy Edge Functions` workflow deploys every function in `supabase/functions/` when function code or `supabase/config.toml` changes on `main`. Do not run `supabase functions deploy` from a branch.

### CI checks

Pull requests run [`.github/workflows/ci.yml`](.github/workflows/ci.yml). The checks most likely to catch a contributor:

- **Migration filename hygiene**: `YYYYMMDDHHMMSS_snake_case.sql`, unique timestamps, sorted.
- **Identity and redirect guards**: `tools/finder/identity_guard.py` and `tools/finder/school_redirect_guard.py` (see "Add a school" above).
- **Alias-link guard**: a Vitest test (`web/src/lib/no-alias-school-links.test.ts`) fails if any web source links to `/schools/<alias-slug>` for a renamed school. Link to the canonical slug.
- **No remote fonts**: a Vitest test (`web/src/lib/no-remote-fonts.test.ts`) fails on `next/font/google` or Google Fonts URLs. Add faces as local files.
- **GitHub Actions heredoc lint**: `python tools/ops/lint_gha_heredocs.py` rejects heredoc patterns that break inside workflow `run:` blocks.
- Python unit tests, Deno tests for the Edge Functions, the MCP stdio test, and the web typecheck, Vitest, build, and Playwright smoke tests (`cd web && npm ci && npm run typecheck && npm test`).

## Project governance

The project is currently maintained by [Anthony S.](https://bolewood.com) at Bolewood Group, LLC, which funds infrastructure (Supabase, Vercel, domains). That's a single-maintainer bus factor today, and we're open about it.

**We actively want co-maintainers.** If you've contributed an evidence check, a reader, a substantial documentation improvement, or a new comparison — or if you just care about this data being good and want to take shared ownership of a surface (discovery pipeline, Tier 4 cleaner, schema, frontend, docs) — open an issue or reach out directly. Co-maintainer conversations are welcome at any contribution level; there's no minimum tenure gate.

Architectural decisions are recorded as ADRs in [`docs/decisions/`](docs/decisions/). Substantive proposals should start as an ADR draft in a PR so the discussion is durable and the reasoning is preserved. Smaller changes can go through a regular issue or PR with a clear description.

### Succession and continuity

The project is designed so that the corpus cannot be stranded if Bolewood Group is ever unable to continue funding infrastructure:

- The [code license](LICENSE) permits forks. The [data terms](DATA_LICENSE.md) cover a different scope. Do not assume permission to copy an institutional document or a complete transcription.
- A fork can inspect the public history data and implement the [customer interface](docs/portable-editions.md) independently. A full rebuild also needs eligible original bytes, permitted transcriptions or an independent producer, decisions and supporting evidence, source metadata, and data services. A checkout does not include the production archive, restricted inputs or the external supplier.

A dedicated succession ADR will be written if the project grows to a scale where it's warranted, or if a second maintainer or sponsoring organization steps in. Until then, the fork-friendly posture above is the practical guarantee.

## If you represent a school and need a document removed

The archive preserves publicly-published CDS documents on the presumption that they are public-accountability records. If your school's IR office needs a document removed (accidental publish, FERPA-adjacent content, version dispute, etc.), the protocol is documented in [ADR 0008](docs/decisions/0008-takedown-process.md).

Briefly: email `contact@bolewood.com` (also shown on the [privacy page](https://www.quadfile.org/privacy)) from a `.edu` address matching your school's domain and specify `school_id`, `cds_year`, and reason. Catalog removal is immediate; bytes removal is available on request. Every takedown is logged in [`docs/takedowns.md`](docs/takedowns.md) as a public transparency measure (no requester PII).

## Questions

Open a GitHub issue with the question label, or email `contact@bolewood.com`. Substantive technical questions and methodology discussions are always welcome.

## License

By contributing, you agree that your contributions will be licensed under the MIT License. See [`LICENSE`](LICENSE). Contributions to extracted data, field documentation or methodology notes are licensed under CC BY 4.0, as described in [`DATA_LICENSE.md`](DATA_LICENSE.md). Contributions under `data/discovery/` and `data/scholarships/` follow those directories' own licenses and contribution agreements.

One exception: the curated discovery content under [`data/discovery/`](data/discovery/) is licensed [CC BY-SA 4.0](data/discovery/LICENSE), and outside contributions to that directory are not accepted without a signed contribution agreement. Read [`data/discovery/README.md`](data/discovery/README.md) before opening a PR that touches it. Code contributions everywhere else in the repo are unaffected.
