# Quadfile 2.0 — what survives a change of reader?

Engineering retrospective, 18 December 2026. [Architecture](ARCHITECTURE.md) · [Portable interface](portable-editions.md) · [Proposed release](../CHANGELOG.md#quadfile-20)

A college prints two small-class bands and the total number of sections. Its largest band has an unfamiliar boundary. Can we still tell a family what share of sections have fewer than 20 students?

Yes. Michigan helped us see why. Only the two small bands and the matching total enter that fraction. Requiring a perfect match to every column discarded useful evidence. Conversely, a beautifully aligned table with an ambiguous denominator cannot establish a rate. **Ask what would prove the particular claim.** That rule changed the unit of review from an entire filing to an observation.

## How we got here

| 2026 | Decision and consequence |
|---|---|
| April 11–15 | From the [first commit](https://github.com/bolewood/quadfile/commit/8a4ac064db677f4ea6cebae65477935d48ed4351) through the [original product brief](prd/001-collegedata-fyi-v1.md), the problem was keeping independently published documents findable and comparable. [Experiments](https://github.com/bolewood/quadfile/commit/96eafe4b920d7e1d1f8dd3fdbd952a152b1cee7e) and [form fields](https://github.com/bolewood/quadfile/commit/6d99cd60eca9e32dce5d9f2475f736391cfab993) led to [tiered extraction](https://github.com/bolewood/quadfile/commit/17031edb351a2675668e8d7292249c3791eb4145). A [checkbox regression](https://github.com/bolewood/quadfile/commit/ae938fe76a2fe1a0468e3bdf8fbbb208c269818f) showed how a plausible value can be wrong. [Year authority](https://github.com/bolewood/quadfile/commit/7c86e37813bd55a529c7f454e3b3ffb40c896ca5) tackled conflicting filing labels. |
| April 16–28 | [Docling](https://github.com/bolewood/quadfile/commit/37293aba96e5b3f8bed2b18da47d112267465dfd) gave flattened PDFs a readable structure. [Spreadsheets and scans](https://github.com/bolewood/quadfile/commit/fcce3ddc9023cc93c5147acb25d2cf85d7501329) needed different paths. The [cleaner plan](prd/005-full-schema-extraction.md) targeted a common field inventory. We explored [inference for residual errors](prd/006-llm-fallback.md), tested [table extraction alternatives](plans/docling-improvement-spike-findings.md) and [adopted native tables](https://github.com/bolewood/quadfile/commit/04a038136172b4b02c831d31f84fc6558384f6bb). [Template history](https://github.com/bolewood/quadfile/commit/ba59b41a603881e7a056a54648bd4592ec7fa5fe) made year-specific interpretation explicit. |
| May–August | [Accessible tables](https://github.com/bolewood/quadfile/commit/2fb73a21fb969e9148b3df443b6caa0af82ef4c6) and [developer access](https://github.com/bolewood/quadfile/commit/5a8824b575d4bb001d1fa1dd2db3d29777e95fbc) made field meanings part of a consumer contract. The [first version file](https://github.com/bolewood/quadfile/commit/cb783979d840000d9365c95cb6be24e30eb56cb6) arrived in August. |
| November | A [template overlay](https://github.com/bolewood/quadfile/commit/c1137e0411b7fc30f83756261a8d7abf73f81c49) ([#268](https://github.com/bolewood/quadfile/pull/268)) could be tested before [serving it](https://github.com/bolewood/quadfile/commit/640190e9191595e380c54b53feacf7c0dde37c0f) ([#270](https://github.com/bolewood/quadfile/pull/270)). [Another template](https://github.com/bolewood/quadfile/commit/41e40030142798f64e5db1dccbd177285f167ddd) reinforced the cost of tracking questionnaires field by field. The [Quadfile rename](https://github.com/bolewood/quadfile/commit/9e9829777df1116f2fd04a0e3b367f207b72f66a) explains older project names in the record. |
| December 3–10 | [Word conversion](https://github.com/bolewood/quadfile/commit/015bb5de6058ba7019dd15e5328e4a0348a3341e), [visual spreadsheet handling](https://github.com/bolewood/quadfile/commit/8cc483082668a68f60abb4fe03a20defd638a191), [trend refresh](https://github.com/bolewood/quadfile/commit/174589c0b8af72ed01e888151c4c4be3e8412913) and [compact developer responses](https://github.com/bolewood/quadfile/commit/5e6b25712dac5f1b3d9cf0bbfc8ad36607fed51e) illustrate both the breadth of input and how far a mistaken value could travel. |
| December 17–18 | Reviewed histories grew from one college to independent topic and year approvals. [Shared annual, trend and Discovery inputs](https://github.com/bolewood/quadfile/commit/45292f1f1c015283699e33dc3e6e61d6507f8e69), [wait-list exports](https://github.com/bolewood/quadfile/commit/ab7ca16a8690af807c9c8c3e59a385b6a5ebff22) and [binding approvals to original bytes](https://github.com/bolewood/quadfile/commit/f30e9034f9ec7ad2d5b873603176faec389df012) reduced the number of places that could disagree. [ADR 0011](decisions/0011-portable-annual-editions.md) separates reading a whole questionnaire from standardizing selected answers. |

The original approach was economical for a predictable form. A named field or worksheet cell could carry its value straight into a typed column. Docling supplied text and tables where no form fields survived. The archive, validators and stable identifiers made longitudinal checks possible. But a shifted column could still pass a numeric range check. Reconstructing the institutional page from mapped fields also lost questions for which we had never defined a column.

A portable edition keeps ordered questions, marks, tables, blanks, notes and references together. An independent supplier can transcribe a page without deciding whether a family should compare the answer. Quadfile owns that decision. A new producer can be evaluated against the same original. A revised interpretation can reuse the transcription. Neither requires a supplier call during a page view.

## What changed for readers

* **Class size.** [Arizona's correction](https://github.com/bolewood/quadfile/commit/0a6e5fc07ba4eea8bce0a36cc20455f929777438) gives (348 + 647) / 3,217 = 30.9% for fall 2025. The denominator counts sections. A missing total would require a demonstrably complete partition before summing.
* **Admissions.** In [Purdue's 2024–25 workbook](https://github.com/bolewood/quadfile/commit/45292f1f1c015283699e33dc3e6e61d6507f8e69), CDS-C cell C42 includes applicants in C17:C20. The admission rows C22:C25 give 22,551 + 16,721. Residency gives 9,091 + 25,935 + 4,246. Both yield **39,272 calculated admissions** against 78,745 applicants. Unrelated counts had also landed in blank demographic cells. [Regression tests](../web/src/lib/cds-history.test.ts) protect the blanks and the calculation.
* **A defensible gap.** In 2021–22 Loyola Chicago printed 31,597 applicants while the components gave 37,824. Preserve the discrepancy and withhold the rate. [Guard annual recomputation too](https://github.com/bolewood/quadfile/commit/250737d4c713ab2d4c1859fa6e22604d0ddf70ba). For [Bates Early Decision](https://github.com/bolewood/quadfile/commit/622e9bb8d9b025ac87834a7c11c44244fab9d0e3), the hold also had to reach [the index, models and trends](https://github.com/bolewood/quadfile/commit/f2b47342842890cd2e17cd96d48131138e62bb27).
* **Time.** [Baruch](https://github.com/bolewood/quadfile/commit/7bc40132a3522499b49237976cf764cb1c092864) disclosed different fall populations. [Wait-list dates](https://github.com/bolewood/quadfile/commit/de751d46a0d98b06ede69134c15640e7989546f0) and [independently dated reports](https://github.com/bolewood/quadfile/commit/d51daf77cebfbe1da36ffa13544969cf2d482fea) show why a filing label cannot settle every question. Keep both source identities, use each answer's period and prevent duplicate comparisons. [Unsupported Early Decision pairs](https://github.com/bolewood/quadfile/commit/f989227554e4c59bc307f53e98bc090b5f2b32d3) were withdrawn.

## Count the right thing

These are Git snapshots of the reviewed collection. A filing is a document entry under a school. A topic can retain useful evidence without a rate. These counts exclude other products such as federal data and earlier trend feeds. A current manifest, source change or publication hold can affect live visibility.

| Milestone | School keys | Filings | Topic records | Non-null rates |
|---|---:|---:|---:|---:|
| [Lehigh](https://github.com/bolewood/quadfile/commit/08208dcca41514a516bd696b05a4ea430ec55c48) | 1 | 12 | 48 | 46 |
| [Four schools](https://github.com/bolewood/quadfile/commit/25ec05ce20e9b9aed8c0f4277dadb443ac4718ec) | 4 | 75 | 300 | 204 |
| [First expansion](https://github.com/bolewood/quadfile/commit/9695bc9c44fe5fdb9ece85e70810fb5f00ac7cf2) | 70 | 320 | 1,280 | 711 |
| [Native references](https://github.com/bolewood/quadfile/commit/1571c9595033f1baa042bec63f334db5fca84a4a) | 665 | 5,040 | 11,911 | 11,342 |
| [Further source review](https://github.com/bolewood/quadfile/commit/eb20798413125104f17bdf617cb4ab43ea8b85c6) | 666 | 5,107 | 12,138 | 11,569 |
| [December 18 main](https://github.com/bolewood/quadfile/commit/8bbbadbef62348e5dd14c2c1debd46276757637b) | 669 | 5,275 | 12,432 | 11,859 |

Of 573 records without a share, 240 record no wait-list policy and 152 no Early Decision. A zero rate would mislead. Of the rates, 1,586 carry native locations. Depth counts distinct filing labels with a rate per school. It measures neither uninterrupted years nor distinct reporting periods.

| Topic | Records | Rates | Schools with rate | At least ten labels | Most labels |
|---|---:|---:|---:|---:|---:|
| C1 admissions | 4,348 | 4,335 | 622 | 184 | 27 |
| C2 wait list | 1,809 | 1,537 | 245 | 63 | 25 |
| C21 Early Decision | 1,341 | 1,068 | 160 | 43 | 24 |
| I3 class size | 4,934 | 4,919 | 656 | 212 | 26 |

Run in a clone with history. Substitute an earlier revision to compare. Zero is a valid share.

```bash
python3 - <<'PY'
import collections, json, subprocess
path = 'web/src/data/cds-history.json'
schools = json.loads(subprocess.check_output(['git', 'show', '8bbbadb:' + path]))
docs = [(s, d) for s, filings in schools.items() for d in filings.values()]
rows = [(s, d['year'], t) for s, d in docs for t in d['topics']]
rates = [(s, y, t) for s, y, t in rows if t['share'] is not None]
print(len(schools), len(docs), len(rows), len(rates))
print(sum(t.get('locations') is not None for _, _, t in rates))
print(collections.Counter(t.get('reason') for _, _, t in rows if t['share'] is None).most_common(2))
for code in ('C1', 'C2', 'C21', 'I3'):
    depth = collections.defaultdict(set)
    selected = [(s, y) for s, y, t in rates if t['topic'] == code]
    for school, year in selected:
        depth[school].add(year)
    counts = list(map(len, depth.values()))
    print(code, sum(t['topic'] == code for _, _, t in rows), len(selected),
          len(depth), sum(n >= 10 for n in counts), max(counts, default=0))
PY
```

### Private capability and deployed scope

A private checksum and structural rendering exercise counted 6,628 catalog entries. Excluding 81 ineligible and 89 unresolved entries left **6,458 editions across 749 institutions**, including 238 partials. The mix was 5,690 PDF, 544 XLSX, 162 XLS, 34 HTML and 28 DOCX. All 742,706 question records could be represented in order. The earlier 5,401 run had a narrower selection. The difference was outside that run's scope. Rendering a record proves neither transcription accuracy nor permission to reproduce it. Private inputs are unavailable in a clone. Subtracting public history filings from private editions would mix inventories and units.

A missing aid section need not block a complete admissions answer. A partial response still needs its own evidence. The [Bates presentation pilot](https://github.com/bolewood/quadfile/commit/a9311c297ca3a9ee5e934eda71ea353c0d012899) is limited in scope. A general public annual reader and full institutional downloads remain subject to delivery and rights review.

The protected production line diverged from main at [their common ancestor](https://github.com/bolewood/quadfile/commit/9f3e725f5c1d6543097ff5df4f4ebfb1684ca379). Its customer releases cover [synthetic exchange](https://github.com/bolewood/quadfile/commit/bf51778347ddfe2a7e6b844bdc1146e2b6943a36), [recovery after temporary source expiry](https://github.com/bolewood/quadfile/commit/559e0690d2587a2fb20b589b1a98fc2fdabf99c0) ([#774](https://github.com/bolewood/quadfile/pull/774)), [one filing](https://github.com/bolewood/quadfile/commit/4309839f46c495b8b56002c775445cecd8558a6d), [bounded intake](https://github.com/bolewood/quadfile/commit/a3f0d66ddaf021647c3b03a9017b39dd562e748a) and [standing intake](https://github.com/bolewood/quadfile/commit/fdf6d568b7e3430c5b5c1c21ad09421a21f2bdb0) ([#778](https://github.com/bolewood/quadfile/pull/778)). Operational commissioning covered one institutional PDF followed by five more. The first enabled scheduled check saw six accepted deliveries and sent zero new filings. This demonstrates continuity. It does not establish unattended accuracy on six fresh arrivals, live native-format coverage or automatic editorial approval.

## Docling retirement

Maintain this ledger when a caller disappears. Record the comparison range, replacement evidence and rollback path. This inventory measures **main** between [baseline](https://github.com/bolewood/quadfile/commit/ad81a835621086f976a25c0f4514d376c1ea2b85) and [snapshot](https://github.com/bolewood/quadfile/commit/8bbbadbef62348e5dd14c2c1debd46276757637b). The [commissioned client snapshot](https://github.com/bolewood/quadfile/commit/fdf6d568b7e3430c5b5c1c21ad09421a21f2bdb0) includes the repair and benchmark removals. Quadfile 2.0 incorporates the other seven deletions from main. Reconciliation itself retires no additional module. Confirm deployment separately.

| Removal | Modules under `tools/` by directory | Deleted lines | Responsibility |
|---|---|---:|---|
| [Inference](https://github.com/bolewood/quadfile/commit/60c921e6dd85d6d5c301ef87a2a1c2c3a604f948) | `extraction_worker/` — `llm_client.py`, `llm_fallback_worker.py`, `subsection_slicer.py`, `tier4_llm_fallback.py` | 2,283 | Standalone repair path |
| [Benchmark](https://github.com/bolewood/quadfile/commit/60c921e6dd85d6d5c301ef87a2a1c2c3a604f948) | `extraction_worker/llm_fallback_bench.py` | 443 | Experiment |
| [Year dispatch](https://github.com/bolewood/quadfile/commit/c371ccc6c84e74e8056b8b65db82dcc1bb907ee8) | `extraction_worker/prd014_m5_drain.py` | 366 | One-time requeue |
| [Watch repair](https://github.com/bolewood/quadfile/commit/f30e9034f9ec7ad2d5b873603176faec389df012) | `extraction_worker/watch_resolver_drain.py` | 112 | One-time requeue |
| [Aid repair](https://github.com/bolewood/quadfile/commit/db3901442a18429542cdbd7cfafeeb07129ed846) | `merit_backend/prd018_h2a_redrain.py` | 207 | One-time requeue |
| [Feasibility](https://github.com/bolewood/quadfile/commit/f31084edaddb1df8fd769479e1d8b1df723f4d32) | `browser_backend/` — `prd016b_ivywise_crosscheck.py`, `prd016b_phase0_audit.py` and `merit_backend/prd018_section_h_audit.py` | 1,218 | Completed audits |
| [Baseline](https://github.com/bolewood/quadfile/commit/decae95a03f91b486653d4be137aa0bb058d3e6f) | `browser_backend/prd012_answerability.py` | 399 | Completed audit |

Twelve non-test modules account for 5,028 deleted lines. The worker wrapper, approval reader and browser projector together grew by 19 net lines. That leaves **2,264 net runtime lines removed**, **2,949 including one-time operations**, or **5,009 including audits and benchmark**. These are physical Python lines in three directories. They exclude tests, new work elsewhere and any claim about repository-wide savings.

```bash
git diff --numstat ad81a83 8bbbadb -- tools/extraction_worker tools/merit_backend tools/browser_backend |
  awk '$3 ~ /[.]py$/ && $3 !~ /\/test_|_test[.]py$/ {print; a+=$1; d+=$2} END {print a,d,d-a}'
```

Expect 35 added and 5,044 deleted. The [legacy fallback history](tier4-llm-fallback.md) explains the surviving data format. Those totals measure the earlier repair retirement only.

**Conversion retirement.** This revision removes new Docling work from
automatic and manual extraction, Office rendering fallbacks, image warm-up
and experimental validators. Historical Markdown, native cells, converter
identity and the review ledger remain evidence. The [worker guide](../tools/extraction_worker/)
distinguishes explicit re-cleaning from new conversion. The scheduled host
changes only after separate protected promotion. Monitor unresolved arrivals
by format, age and source identity alongside accepted editions. Keep the
acquisition and publication checks independent.

| Remaining dependency | Evidence needed to remove it |
|---|---|
| [Worker and host dispatch](../tools/extraction_worker/) including form, spreadsheet, HTML and independent overlay OCR paths | Prove ordinary acquisition to verified receipt, revision linkage, restart, suppression and quality on real arrivals for each supported path. Account for scans and exceptions. Stop new jobs by proven format, drain outstanding work and keep rollback possible without duplicate processing. |
| [Annual queries](../web/src/lib/queries.ts), [spreadsheets](../web/src/lib/spreadsheet-source.ts) and historical repair reads | Preserve verified prior facts with original digest, page or native location, period, calculation basis and decision. Replay annual pages, stable IDs, API, MCP and exports without the old artifact. Test holds, missing values and revisions. Keep a historical reader until its last supported value can be recovered independently. |
| [Trends](../tools/trends/trend-builder.ts), [browser projection](../tools/browser_backend/project_browser_data.py) and [Discovery](../tools/discovery_v2/export_cds_cache.sql) | Rebuild from approved facts and independently preserved evidence. Compare by population and actual period, investigate changed values, exercise cache refresh and restore the prior projection under current restrictions. |

Keep the original and previous permitted editions, correction evidence and versioned decisions. Regenerate derived products. A documented editorial withdrawal can explain a difference. A missing mapping alone cannot. [Contributor checks](../CONTRIBUTING.md) cover the public subset.

## Release history

The [first recorded version](https://github.com/bolewood/quadfile/commit/cb783979d840000d9365c95cb6be24e30eb56cb6) was 0.1.0.0. The last version before Quadfile 2.0 was [0.6.24.0](https://github.com/bolewood/quadfile/commit/9850e5db7390cef60272784d7337bcfbf897365a). The [v1 plan](plans/v1-plan.md) records design intent. No historical 1.0.0 release was found. Use the [untagged pre-pilot snapshot](https://github.com/bolewood/quadfile/commit/729a0ee7f6656a203723583293e807b47f6330b1) for comparisons.

## Credit

The [Common Data Set Initiative](https://commondataset.org/) made comparison practical. Institutional research offices supply the disclosures and their qualifications. [Docling](https://github.com/docling-project/docling) made difficult pages accessible to the first readers. [Open College Data](https://www.opencollegedata.com/methodology) helped inspire our historical exploration and economical extraction investigation. Thanks to the [contributors and maintainers](https://github.com/bolewood/quadfile/graphs/contributors) who built the archive, found errors and kept the evidence available. See [project acknowledgements](../README.md) for the open-source and public data foundations.
