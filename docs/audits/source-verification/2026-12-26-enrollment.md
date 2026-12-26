# C1 enrollment review, 26 December 2026

[Issue #753](https://github.com/bolewood/quadfile/issues/753). **Proposals only. Stop before publication or a whole-school apply.** The cleaner fix cannot repair stored readings.

| Filing | Evidence and proposed disposition |
| --- | --- |
| BYU, fall 2025, C1 p. 8 | Replace the year in C.118 with **6,743 calculated** (2,890 + 3,853 + 0). B1 gives 6,744 (77 vs 76 part-time men). Preserve C.121 and C.124 (2,536 and 4,087). Remove the unrelated C.127 and C.130. The trend already agrees. |
| Chico State, fall 2021, C1 p. 7 | Pending resolution of the enrollment conflict to **1,926 calculated** (835 + 26 + 1,039 + 26). C1 directly answers this question. B1 has 838 full-time men and B1/B2 give 1,929. Retain that distinction. |
| Western Michigan, fall 2021, C1 p. 6 | Pending resolution of the enrollment conflict to **2,112 reported**. The printed C1 total agrees with 1,032 + 11 + 1,052 + 17 and B1. |
| Dayton, fall 2020 | No replacement. A year is unsupported and full-time counts alone cannot establish enrollment. Pending separate clearance, hold enrollment and yield. Never substitute a different section or cohort. |

For both 2021 filings, 2021 came from unrelated year references. Remove C.121/124/127, restore the full-time men count in C.110 and use both loads for C.107/108. Preserve section B, applicants, admissions and all unrelated decisions.

## Reproduce one proposal

Use the unmodified reviewed history at `c37968c2` with the candidate tools. Independently verify current eligibility, holds, original and edition bytes, checksums, page and row references. Supply one trusted manifest JSON object with school_id, document_id, canonical_year, source_storage_path, source_sha256, participation_status, removed_at and data_quality_flag.

```sh
node --import ./tools/trends/register-ts.mjs tools/trends/review-enrollment.ts manifest.json
```

The [ledger](../../../tools/trends/review-enrollment.ts) pins each complete prior filing including both hashes. It compares metadata, **not** the underlying bytes. It prints a pending filing to stdout. A changed prior decision, withdrawal, conflicting check or changed identity requires fresh review. No command here updates history. After explicit editorial approval only, review the individual filing diff against `web/src/data/cds-history.json`. Rerun from the same pinned prior for reproduction.

For Dayton, require a cleared source and current canonical identity before recording an [enrollment hold](../../../tools/trends/README.md#source-checks-verified_valuesjsonl) in both check files. Use `stored_wrong`, `enrolled`, `incomplete_enrollment` and null file value. This change stages the rule only. Stop on a competing decision. Verify suppression through stale reads and regeneration, including the derived rate. Never backfill a blank with zero.

## Release stop

Compare stored, unchanged dry run and proposed dry run one school at a time on identical frozen inputs. Use the trend builder's `--dry-run --schools <slug>`. Index by source, metric and fall. Compare all columns except refresh time, including reasons, suppression and document identity. Reject duplicate keys.

Public control on 26 December at `c37968c2`, before corrections:

| School | Public | Passing dry run | Reason-only drift |
| --- | ---: | ---: | --- |
| BYU | 89 | 89 | 0 |
| Chico State | 80 | 80 | 0 |
| Western Michigan | 81 | 91 | 30 (2018–23) |
| Dayton | 81 | 81 | 25 (2019–23) |

No existing public numeric change or deletion. Five C1 rows per affected fall changed from `no_ipeds_projection_broken_accept_resolver` to `ipeds_accept_resolver`. Ten additional Western Michigan rows for 2024–25 (two falls) lack a public baseline. Of 408 generated rows, 341 pass and 67 are suppressed. Public data cannot confirm stored holds.

Require exact unchanged replay. In the three proposals only the two 2021 enrollment counts and their yields should change in trends. Separately reconcile every private hold and all baseline drift with the authorized maintainer before any apply. Stop on any unexplained difference, fallback disagreement or failed source guard. Keep the prior files and rows for rollback. Check annual table, CSV/XLSX, history workbook, hub, API, MCP and applicable projections for consistent totals, qualifications and holds. Keep the 2024 Browse floor and original transcriptions intact. No bulk re-clean or refresh.
