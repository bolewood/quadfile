# Portable editions for contributors

A producer transcribes an authorized source. Quadfile acquires the original, decides eligibility, checks the result and makes editorial decisions. AttestFile is the external producer used for commissioning. A fork can supply its own producer. Start with the data shape below. No network or account is needed.

## Validate a result offline

The [Quadfile v1 examples and schemas](../tests/fixtures/editions-v1/) are independently authored for this project. Orchard Example is fictional. Its HTML reports eight offers, zero acceptances and a blank admission count. The result retains the blank and the printed period. Start from the repository root with Python 3.12 in a virtual environment.

```bash
python3 -m pip install 'jsonschema>=4.18'
python3 -m unittest tools.editions.test_exchange.ExchangeTest tools.editions.test_acquisition
```

To test a compatible producer, give it the example source, base request, document ID and revision. Supply its output file in place of `result.example.json` below. The customer checks both JSON Schema 2020-12 constraints and relationships such as matching identity, section coverage, page versus native references and table widths.

```python
from pathlib import Path
from jsonschema import Draft202012Validator
from tools.editions.exchange import check_result, decode, digest

root = Path("tests/fixtures/editions-v1")
def validator(kind):
    schema = decode((root / f"{kind}.schema.json").read_bytes())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema).validate

request = decode((root / "request.example.json").read_bytes())
validator("request")(request)
assert digest((root / "source.example.html").read_bytes()) == request["source_sha256"]
result = decode((root / "result.example.json").read_bytes())
check_result(result, request, "00000000-0000-4000-8000-000000000001", 1, validator("result"))
assert result["status"] == "partial"
answers = result["edition"]["sections"][0]["questions"][0]["answers"]
assert answers[1]["value"] == 0 and answers[2]["value"] is None
```

The last assertions check this particular example. A source reviewer must still check accuracy. Identify the zero by document ID, revision, digests and JSON Pointer `/edition/sections/0/questions/0/answers/1/value`. A pointer belongs to one version. Repeated labels and codes are valid.

Preserve the ordered sections A–J, titles, questions, printed periods, qualifications and answer order. Each answer carries a label and one of four shapes.

| Shape | Illustrative JSON | Reading rule |
|---|---|---|
| Value | `{"label":"Count","value":0}` | Keep strings, numbers and null distinct. |
| Choice | `{"label":"Policy","options":[{"label":"Yes","mark":"X"},{"label":"No","mark":null}]}` | Keep the actual marks. An unmarked option alone cannot establish a negative. |
| Table | `{"label":null,"stub":"Group","columns":["Men","Women"],"rows":[{"label":"Total","values":[null,6]}]}` | Each row has one cell per column. Retain empty cells in place. |
| Group | `{"label":"Fall","items":[{"label":"Total","value":6}]}` | Recurse with parent context intact. |

PDF questions carry one-based physical `pages`. Other formats use `locations` pairs. For XLSX and XLS, use the worksheet name and A1 cell or range. HTML uses `html` and text blocks (`B2`) or table rows (`T1R2`). DOCX uses `word/document.xml` and paragraphs (`P1`), controls (`S1`) or table rows. Number from one in reading order. Ranges include both ends. Inspect the original for layout, formula or mark ambiguities. Escape all source content and prevent spreadsheet formula execution.

## Exchange v1

The [customer client](../tools/editions/exchange.py) has a directory adapter for local exchange. The [tests](../tools/editions/test_exchange.py) show both sides of a delivery without live access. The request schema covers a base submission or bare withdrawal. `Filing.issue` checks the `supersedes` extension separately and validates scoped withdrawals. `Filing.poll` verifies the delivery, suppression and receipt. A schema alone cannot establish eligibility or validate these transitions.

The public validators describe interoperability. Production checks exact pinned schema bytes and commissioning inputs supplied separately. Keep those files private. Never replace a production pin with a test schema. No private fixture, credential, supplier implementation or archive is needed for the instructions above.

One writer per side. Use a stable lowercase UUID per filing and an increasing decimal revision from 1 through 999999999 without leading zeros. Below, `K` means `<uuid>/<revision>.json`. Use UTF-8 JSON, unique keys and finite numbers. Hash exact bytes with SHA-256 in lowercase hex. Create objects conditionally. Equal bytes at the same key are an idempotent retry. Stop on a mismatch. Preserve the actual serialized bytes through retries.

| Order | Key | Writer and checks |
|---|---|---|
| 1 | `v1/sources/<digest>` | Customer retains original bytes and acquisition provenance independently. Send only a cleared source. |
| 2 | `v1/requests/K` | Customer writes submit body as above after source upload. A replacement adds `supersedes` with `sha256` of the previous accepted result and a short `reason`. Hold ambiguous predecessors. |
| 3 | `v1/results/K` | Producer writes the result. Match identity and source, revision, section coverage, references and row widths. |
| 4 | `v1/deliveries/K` | Producer commits delivery. Until this exists, wait. Match `document_id`, `revision`, `schema_version` ("1"), `request_sha256`, `source_sha256`, `result_sha256`, `state` (result status), `missing_sections` (default empty), and applicable replacement or withdrawal fields. |
| 5 | `v1/receipts/K` | Customer acknowledges once with `manifest_sha256` over delivery bytes and `disposition` of `accepted`, `exception` or `suppressed`. Keep document content out of receipts. |
| Always | `v1/notices/K` | Check before use and after restore. Even a late notice for an earlier revision stops use of the filing and triggers withdrawal. |

* `delivered` has all ten sections. `partial` lists the exact ordered complement in `missing_sections`. Both require an edition. Neither guarantees complete answers. A `rejected` result carries a reason (`invalid_request`, `unreadable` or `source_mismatch`). Investigate before retrying.
* Suppress earlier revisions immediately on replacement or withdrawal. Send `{"action":"withdraw"}` at a higher revision for emergency withdrawal (null source digest in delivery), or include `source_sha256`, `scope` and zoned ISO 8601 `effective_at` together. A `withdrawn` result stays suppressed. Preserve the highest revision through restart. Reinstatement requires fresh authority and a higher revision.
* Recheck current state before each use. An accepted edition can survive temporary transfer-source expiry using the retained original, request, verified result, delivery and receipt. If authorized to restore the source, retry identical bytes at the same digest. Never issue a new paid request to recover a transfer copy.

## From receipt to product

A receipt establishes delivery. Review each proposed fact against its original, population and period. Preserve the operands of editorial calculations separately from reported values. Apply adverse decisions and field restrictions even to otherwise complete results. Keep contact details, restricted sources, raw deliveries and credentials out of public issues, examples and builds.

[ADR 0011](decisions/0011-portable-annual-editions.md) describes proposed complete-edition HTML, JSON, ordered CSV and workbook representations. Each needs its own publication decision. Maintain the existing normalized exports, API field meanings and URLs independently. No submission or download rights follow from this example.
