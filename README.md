# Quadfile

**A library of college facts you can trace to the source.** [Find a school](https://www.quadfile.org), [check coverage](https://www.quadfile.org/coverage) or [use the API](https://www.quadfile.org/api).

Quadfile preserves institutional Common Data Sets (CDS) and turns selected answers into comparable observations. It labels federal figures separately. A family can follow a change in admissions over time, inspect the counts behind a rate and see when the college left a question unanswered.

## Quadfile 2.0

**2.0 names an architecture.** A portable edition preserves the questionnaire as the college answered it. Quadfile decides which answers support a comparison, calculates from inspectable operands and reviews what can be published. For example, [Arizona's 2025–26 report](https://www.quadfile.org/schools/university-of-arizona/2025-26) gives 348 sections of 2–9 students and 647 of 10–19. Together those are 995 of 3,217 sections, or **30.9% under 20**. Each section counts once, regardless of enrollment.

The [history collection](web/src/data/cds-history.json) at the December 18 milestone contains **11,859 rates across 669 schools**. [Recount the snapshot and read the engineering history](docs/quadfile-2.md). Live visibility depends on current source and publication checks. [Pipeline health](https://www.quadfile.org/pipeline-observation) is separate from historical coverage.

* [How the library works](docs/ARCHITECTURE.md) covers approved histories, the annual reader and historical extraction dependencies.
* [Try the portable interface](docs/portable-editions.md) with a fictional school and no account. This checkout includes the customer client, independent validation schemas and synthetic fixtures. Private intake does not automatically publish a filing.
* [Contribute](CONTRIBUTING.md) or read the [release notes](CHANGELOG.md#quadfile-20). Existing API, download and package versions retain their meanings.

## Why preserve the originals?

Schools publish independently, revise files in place and sometimes remove old reports. An archived original lets a reader check a claim even after the source URL changes. Two reports with the same title may contain different answers. Two questions on the same page may describe different years.

## What's here

- **[Quadfile](https://www.quadfile.org)** — a public frontend for browsing, searching, and downloading archived CDS documents, plus an institution directory of every active Title-IV school whether or not we have a CDS for it
- **Source archive** with PDFs, spreadsheets, Word documents and HTML, subject to availability and publication controls.
- **Reviewed CDS histories** for admissions, wait lists, Early Decision and class size, alongside existing year-specific structured extracts and normalized exports.
- **An institution directory and coverage transparency layer** ([PRD 015](docs/prd/015-institution-directory-and-cds-coverage.md)) — every active, undergraduate-serving Title-IV institution gets a searchable identity page and an honest CDS coverage status (`CDS available` / `Older CDS available` / `No public CDS found` / `Not checked yet`). Curated identities are checked against an official NCES snapshot before they can be written, and retired school URLs permanently redirect to the canonical identity. The public coverage table at [`/coverage`](https://www.quadfile.org/coverage) makes the gap visible.
- **[College Scorecard](tools/scorecard/README.md)** provides federal cost, debt and earnings figures. To date a value, look up its `release_id` and `column_name` in `scorecard_field_provenance`. Different columns can describe different groups of students and years.
- **A source-labeled NCES/IPEDS federal baseline** ([PRD 021](docs/prd/021-ipeds-coverage-layer.md)) — curated enrollment, admissions, cost, aid, and outcome-adjacent facts for in-scope institutions, especially schools where no public CDS is archived. Provisional/final release status, source table/variable, imputation status, and definition-alignment notes stay visible.
- **Fit-data products on top of the raw CDS** — academic positioning ([PRD 016](docs/prd/016-academic-positioning-card.md)), admission strategy ([PRD 016B](docs/prd/016B-admission-strategy-card.md)), match-list building ([PRD 017](docs/prd/017-match-list-builder.md)), and merit profile data ([PRD 018](docs/prd/018-open-college-fit-data.md))
- **Change intelligence alpha** ([PRD 019](docs/prd/019-cds-change-intelligence.md)) — deterministic year-over-year events for material deltas, newly missing/reported fields, producer or quality changes, and an operator review workflow before anything becomes public or reportable
- **A public API** at `https://api.quadfile.org` that tracks discovery status, last-verified dates, participation status, per-document provenance, per-institution coverage state, browser-ready admissions/profile rows, source-labeled IPEDS baseline facts, Scorecard joins, FSA institutional nonpayment (`fsa_nonpayment_current`), and merit-aid profiles
- **Per-school stat pages** ([PRD 031](docs/prd/031-school-stat-pages.md)): plain-English acceptance-rate, early-decision, and GPA pages at `/schools/{id}/acceptance-rate`, `/early-decision`, and `/gpa`, with a per-school RSS feed of new CDS publications at `/schools/{id}/feed.xml` ([PRD 029](docs/prd/029-discovery-freshness-and-publish-alerts.md)) and school pages themed with each school's brand colors
- **Recipes**: worked analyses with live charts at [`/recipes`](https://www.quadfile.org/recipes): College Pricing Power, Alignment Gap, Endowment Draw Rate, Waitlist Odds, and a test-optional tracker. Written-up methods live in [`docs/recipes/`](docs/recipes/)
- **Guided discovery** ([PRD 026](docs/prd/026-guided-college-discovery.md)): `/discover`, a soft-launched card-sort and six-school-rounds flow that runs in the browser (noindex, unlinked from navigation)
- **Public operations pages**: [`/usage`](https://www.quadfile.org/usage) shows how often the archive is downloaded and used (PRDs 032, 033) and [`/pipeline-observation`](https://www.quadfile.org/pipeline-observation) is a live board of the discovery, extraction, and refresh jobs (PRD 030)
- **Versioned source evidence** so a revised original can be reviewed without erasing the basis of an earlier decision.

## Quick look

**Browse the site:** [Quadfile](https://www.quadfile.org) — search for a school, view archived CDS years, download archived source files or a per-school-year XLSX/CSV spreadsheet of the extracted values, or browse extracted field values.

**Query the API:**

Simple no-auth endpoints for agents, CLIs, and notebooks:

```bash
curl 'https://www.quadfile.org/api/schools/search?q=mit'
curl 'https://www.quadfile.org/api/schools/mit/facts?categories=admissions,cost,outcomes'
curl 'https://www.quadfile.org/api/compare?schools=mit,yale,university-of-chicago'
curl 'https://www.quadfile.org/openapi.json'
```

Raw PostgREST remains available for power users:

```bash
ANON_KEY="<copy the public anon key from https://www.quadfile.org/api>"

# List all live schools in the manifest
curl 'https://api.quadfile.org/rest/v1/cds_manifest?removed_at=is.null&select=school_id,school_name,canonical_year&order=school_name' \
  -H "apikey: $ANON_KEY" \
  -H "Authorization: Bearer $ANON_KEY"

# Find a specific school's documents
curl 'https://api.quadfile.org/rest/v1/cds_manifest?school_id=eq.yale&removed_at=is.null&order=canonical_year.desc' \
  -H "apikey: $ANON_KEY" \
  -H "Authorization: Bearer $ANON_KEY"

# Inspect legacy canonical artifacts. For reviewed history use the school facts endpoint above.
curl 'https://api.quadfile.org/rest/v1/cds_artifacts?document_id=eq.<uuid>&kind=eq.canonical' \
  -H "apikey: $ANON_KEY" \
  -H "Authorization: Bearer $ANON_KEY"

# Historical IPEDS facts: use ipeds_id, field_key, and a data_year range for fast reads
curl 'https://api.quadfile.org/rest/v1/ipeds_facts?ipeds_id=eq.110635&field_key=in.(retention_rate_full_time,graduation_rate_6yr)&data_year=gte.2019&data_year=lte.2024&select=ipeds_id,data_year,field_key,value_numeric,source_table,source_variable&order=data_year.asc' \
  -H "apikey: $ANON_KEY" \
  -H "Authorization: Bearer $ANON_KEY"
```

## For agents

- **Hosted MCP:** `https://www.quadfile.org/api/mcp` (Streamable HTTP, no auth). A stdio server is published as `@quadfile/mcp-server` (command `quadfile-mcp`) ([`packages/mcp-server`](packages/mcp-server/)) for local clients such as Claude Desktop and Claude Code.
- **CLI:** `@quadfile/cli` ([`packages/cli`](packages/cli/)) installs the `quadfile` command, a thin wrapper over the JSON API.
- **Machine-readable docs:** [`/llms.txt`](https://www.quadfile.org/llms.txt), [`/openapi.json`](https://www.quadfile.org/openapi.json), and the human-readable [`/api`](https://www.quadfile.org/api) reference. Per-school facts are also at `/api/facts/{school_id}`.
- **Open-data files:** `/snapshots/latest/manifest.json` lists `schools.jsonl`, `school_facts.jsonl`, `sources.jsonl`, and `field_dictionary.json`. They are regenerated from live data, so a dated URL is not a frozen copy yet.
- **Rate limits and etiquette:** school search, facts, sources, and compare allow 300 requests per minute per IP; over that you get `429`. Send an `X-Quadfile-Client` header naming your tool, follow `308` redirects (alias school slugs redirect to the canonical slug), and use the snapshots for bulk work. Usage is counted without storing IPs; see [`docs/api-usage-attribution.md`](docs/api-usage-attribution.md).

## How it works

1. Supabase Edge Functions run on cron, discover new or changed CDS documents at each school's Institutional Research URL, and record them in Postgres. Source bytes are archived in Storage on first discovery so we still have them if the school later removes the original. Schools that publish one CDS year as separate A-J section PDFs are assembled into one logical extraction source while preserving each original section file as provenance.
2. Eligible new filings can enter a bounded, private transcription exchange. Quadfile retains the original, verifies delivery and checks notices. The existing extraction worker still produces canonical artifacts for legacy consumers.
3. Editors assess evidence, period and population. Approved observations feed histories and selected annual, trend and Discovery fields. Existing [schema IDs](schemas/) still serve established consumers. [ADR 0011](docs/decisions/0011-portable-annual-editions.md) governs new work.
4. The [IPEDS loader](tools/ipeds/README.md) reads federal workbooks and survey tables. It checks for revised files within a release. The public `school_facts_unified` view draws on `ipeds_current_facts`, which selects each field separately. Check the data year before combining counts. For historical comparisons, query `ipeds_facts` by school, field and year.
5. An operator-run FSA pipeline loads the public institutional nonpayment workbook into `fsa_releases` and `fsa_nonpayment_facts`, stamps `school_id` at load, and serves `fsa_nonpayment_current`. School pages cite FSA on the number. This is not the official cohort default rate and is not a fourth named homepage source.
6. PostgREST exposes the manifest, field substrate, browser rows, institution coverage, IPEDS facts, Scorecard joins, FSA nonpayment, and merit profiles as a public read-only API at `api.quadfile.org`. The `browser-search` Edge Function powers the queryable browser and match list; `school_merit_profile` joins Section H CDS facts with federal affordability/outcome fields.
7. PRD 019 projects selected year-over-year changes from comparable primary CDS rows into `cds_field_change_events`. Generated candidates are service-role/operator data by default; the school-page "What changed" card only reads events marked `public_visible=true` after verification.
8. Original links, normalized facts, annual HTML and complete transcription downloads have separate publication decisions. See the [takedown policy](docs/decisions/0008-takedown-process.md).

Full architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Ecosystem and related projects

Institutional research offices publish the underlying questionnaires. We thank them, the [contributors](https://github.com/bolewood/quadfile/graphs/contributors) and the projects below. [Open College Data](https://www.opencollegedata.com/methodology) helped inspire the historical exploration and investigation of economical extraction.

- [Common Data Set Initiative](https://commondataset.org/) — the canonical CDS templates and field definitions this project follows.
- [College Scorecard API](https://collegescorecard.ed.gov/data/api/) — federal outcomes, net-price, debt, completion, and earnings data; joined into `cds_scorecard`.
- [IPEDS](https://nces.ed.gov/ipeds/) — federal postsecondary reporting system, source of UNITID identity metadata, and source for the PRD 021 federal baseline fact layer.
- [Federal Student Aid Data Center](https://studentaid.gov/data-center/student/portfolio) — public institutional nonpayment workbook (`nonpayment-rates.xlsx`); not the official cohort default rate.
- The extraction tools also depend on [pypdf](https://github.com/py-pdf/pypdf), [openpyxl](https://openpyxl.readthedocs.io/) and [Beautiful Soup](https://www.crummy.com/software/BeautifulSoup/).
- [Docling](https://github.com/docling-project/docling) — open-source document conversion toolkit that produced historical PDF and scan transcriptions. [EasyOCR](https://github.com/JaidedAI/EasyOCR) read scanned pages and [LibreOffice](https://www.libreoffice.org/) rendered Office files for the former pipeline.
- [UrbanInstitute/ipeds-scraper](https://github.com/UrbanInstitute/ipeds-scraper) — downloader for IPEDS complete data files.
- [UrbanInstitute/education-data-package-r](https://github.com/UrbanInstitute/education-data-package-r) — R package for accessing education data including IPEDS and College Scorecard data.
- [karllhughes/colleges](https://github.com/karllhughes/colleges) — open API of U.S. colleges and universities.
- [kielni/ipeds-sql](https://github.com/kielni/ipeds-sql) — IPEDS data loaded into a SQL-friendly shape.

## Docs and decisions

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — portable editions, reviewed observations and the existing pipeline map (schema, corpus, discovery, mirror, extraction, scorecard, institution directory + coverage, IPEDS federal baseline, FSA institutional nonpayment, change intelligence, consumer API, frontend, scholarship directory), plus the cross-cutting ops and public surfaces (API usage, pipeline observation, RSS, brand colors, snapshots, Sentry, revalidation)
- [`web/VOICE.md`](web/VOICE.md) and [`web/DESIGN_SYSTEM.md`](web/DESIGN_SYSTEM.md): public copy rules and the visual system; read before changing the UI
- [`docs/frontend.md`](docs/frontend.md): route inventory, caching, and component map for the Next.js app
- [`docs/community-feedback.md`](docs/community-feedback.md): how `/feedback` works and how stories are approved before publication
- [`docs/runbooks/npm-and-mcp-registry-release.md`](docs/runbooks/npm-and-mcp-registry-release.md): releasing `@quadfile/cli` and `@quadfile/mcp-server` to npm and updating the MCP Registry entry
- [`docs/queryable-browser-backend.md`](docs/queryable-browser-backend.md): the field substrate and browser-search design
- [`docs/prd/`](docs/prd/): product requirement docs, numbered 001 onward; each carries a status line
- [`docs/ops-discord.md`](docs/ops-discord.md) — Bolewood Discord `#alerts` / `#deploys` routing and the `DISCORD_ALERTS_WEBHOOK_URL` / `DISCORD_DEPLOYS_WEBHOOK_URL` GitHub secrets
- [`docs/data-extraction-pipeline.md`](docs/data-extraction-pipeline.md) — operational diagram of the discovery/archive/extraction/projection flow, including cadence, storage, and known issues
- [`docs/extraction-quality.md`](docs/extraction-quality.md) — accuracy by tier as of May 2026, the June to November 2026 repair log, and reproducible scoring commands
- [`docs/api-usage-attribution.md`](docs/api-usage-attribution.md) — low-PII friendly API usage attribution for MCP, CLI, and cooperative external integrations
- [`docs/recipes/`](docs/recipes/) — worked examples with real data: interactive visualizations, XLSX starters, and API queries. Start with [College Pricing Power](docs/recipes/acceptance-vs-yield.md)
- [`docs/plans/prd-019-spike-and-qa.md`](docs/plans/prd-019-spike-and-qa.md) — PRD 019 spike and QA summary, including the first calibration-run numbers and review gates
- [`docs/plans/audit-2026-08-06-final/`](docs/plans/audit-2026-08-06-final/README.md) — reproducible 24-check data-integrity audit, evidence manifest, findings, limitations, and recommended rerun cadence
- [`docs/plans/`](docs/plans/) — internal plans and findings, including the original [V1 plan](docs/plans/v1-plan.md)
- [`docs/prd/002-frontend.md`](docs/prd/002-frontend.md) — frontend PRD (reviewed via /autoplan: CEO + Design + Eng review)
- [`docs/prd/003-ai-driven-data-quality.md`](docs/prd/003-ai-driven-data-quality.md) — AI-driven data-quality spike PRD (M1 only, approved via /autoplan)
- [`docs/archive-pipeline.md`](docs/archive-pipeline.md) — deep dive on the discovery/archive queue
- [`tools/discovery/`](tools/discovery/): offline tooling for the guided-discovery content layer ([`data/discovery/`](data/discovery/README.md))
- [`tools/finder/README.md`](tools/finder/README.md) — school-corpus runbook, including the NCES identity audit and snapshot refresh workflow
- [`tools/scorecard/README.md`](tools/scorecard/README.md) — College Scorecard pipeline runbook (`/rest/v1/cds_scorecard` returns CDS docs joined with federal earnings, debt, net price by income, completion)
- [`tools/ipeds/README.md`](tools/ipeds/README.md) — NCES/IPEDS release loader and scheduled release-probe runbook
- [`tools/fsa/README.md`](tools/fsa/README.md) — FSA institutional nonpayment loader (`fsa_nonpayment_current`)
- [`docs/research/cds-vs-college-scorecard.md`](docs/research/cds-vs-college-scorecard.md) — CDS vs College Scorecard schema comparison
- [`docs/decisions/`](docs/decisions/) — Architectural Decision Records, including the [annual decision](docs/decisions/0011-portable-annual-editions.md)
- [`docs/known-issues/`](docs/known-issues/) — per-school extraction quality notes
- [`docs/postmortems/`](docs/postmortems/) — what went wrong when the pipeline failed silently, and what changed

## Contributing

This project is designed around community contribution from day one. Two especially valuable ways to help right now:

**Add a school to the discovery scraper.** If Quadfile doesn't know about a school's CDS, it's usually because the school's website doesn't match our default URL patterns. PR a new entry to `schools.yaml` with a known-good URL or search pattern.

**Check a comparison.** Trace its source, population and dates. A small example showing why a published value is misleading is useful even without a code change. See [how to contribute evidence safely](CONTRIBUTING.md).

## Authors

Created and maintained by Anthony S. at [Bolewood Group, LLC](https://bolewood.com/). Contributions welcome — see the Contributing section above.

## License

- **Code:** MIT. See [`LICENSE`](LICENSE). Copyright © 2026 Anthony S. and Bolewood Group, LLC.
- **Data we author:** the structured Common Data Set extracts, field documentation
  and derived-metric definitions are licensed [CC BY 4.0](DATA_LICENSE.md) from
  the effective date in that file. Earlier releases stay reusable under MIT. Credit line and scope are in
  [`DATA_LICENSE.md`](DATA_LICENSE.md) ([ADR 0009](docs/decisions/0009-derived-dataset-cc-by.md)).
- **Curated discovery content** under [`data/discovery/`](data/discovery/)
  (experience-card library, interest ontology, explanation templates, discovery policy
  definitions): [CC BY-SA 4.0](data/discovery/LICENSE). Attribution and share-alike
  required. Contributions to that directory require a contribution agreement; see
  [`data/discovery/README.md`](data/discovery/README.md).
- **Named scholarship records** under [`data/scholarships/`](data/scholarships/):
  [CC BY-SA 4.0](data/scholarships/LICENSE) on the same terms; see
  [`data/scholarships/README.md`](data/scholarships/README.md) for the credit line.
- **Community project write-ups** in [`web/src/data/community/`](web/src/data/community/README.md):
  CC BY-SA 4.0.
- **Usage statistics** (`/usage.json`): CC0 1.0.

Not ours to license: the schools' Common Data Set documents (they belong to the
schools), CDS Initiative template text in [`schemas/`](schemas/), and federal
IPEDS, College Scorecard and FSA data.

## Using the data?

Tell us what you're building, researching, or using in your work.
A link and a sentence are plenty: https://www.quadfile.org/feedback.
You can also [open an issue](https://github.com/bolewood/quadfile/issues)
or [star this repository](https://github.com/bolewood/quadfile).
No account or response is required to use the data.
