# ADR 0011 · Read annual questionnaires directly from portable editions

**Accepted 17 December 2026**

This decision supersedes the annual reading and future transcription choices in [ADR 0002](0002-publish-raw-over-clean.md) and [ADR 0006](0006-tiered-extraction-strategy.md). It refines [year authority](0007-year-authority-moves-to-extraction.md). Existing [withdrawal](0008-takedown-process.md) and [data licensing](0009-derived-dataset-cc-by.md) decisions remain in force.

## Decision

Quadfile does not need to understand every answer in order to let someone read it. Use the checked portable edition as the primary machine-readable institutional document. Render the annual HTML directly from its ordered sections and questions. Preserve headings, wording, qualifications, periods, evidence references and all four answer shapes (values, nested items, options with original marks, and tables with row and column headings). Preserve blanks and zero separately. Never interpret an empty selection as No. Repeated and empty question codes are valid. A missing section in a partial edition is different from a blank response.

The institution's original remains authoritative evidence. Keep original and delivery bytes immutable, separately checksummed and replaceable by a new revision subject to retention and withdrawals. Identify the filing by institution, document, edition and digests. Attach corrections, notes and calculations separately. Bind a question to the portable digest and its ordered JSON pointer. For a revision, require new correspondence before reusing a decision or link. Never silently jump to another occurrence by code.

A report label identifies a filing. Each question establishes its own population and reporting period. Calendar years in headers, paths or adjacent responses cannot establish those facts by themselves. Preserve disagreement without assigning a definitive comparison. Use only the operands and evidence required for the specific result. Preserve reported versus calculated basis and independently inspectable inputs. Keep facts with trustworthy evidence even after retiring their extraction software.

## Delivery

* Quadfile owns discovery, acquisition, eligibility, evidence, interpretation, validation, editorial decisions and publication. The supplier transcribes asynchronously. No runtime supplier calls, proprietary code or private delivery envelopes belong in a public build.
* Engineering supplies the checked edition, availability, evidence, exact anchors, source-bound notes and publication decisions. Almanac owns the one reading experience, navigation and presentation. Private experiments are disposable. Do not build a second public reader.
* Keep school and annual URLs, server-rendered reading, existing section anchors and stable developer contracts. Use digest-qualified question targets. If the requested target is unavailable, keep the edition identifiable without silently substituting another record.
* An institutional JSON download preserves the edition object. Its CSV can expose ordered JSON pointers and typed literals, and its workbook can preserve question order and table shape. Include partial status, omissions, revision and source identity with downloads. Keep these separate from normalized cds.csv, cds.xlsx, history downloads, API and MCP. Never change the meaning of an existing endpoint or field ID.
* Normalize only for a named product, comparison, calculation, established consumer contract or meaningful research question. Share approved observations across consumers. Do not make exhaustive mapping, legacy parity or bounding boxes prerequisites. Capture evidence and decisions for retained historical facts. Avoid an extraction fallback or a permanent second copy of the facts.

## Publication and transition

Treat original links, facts, full HTML and each download format as distinct publication decisions. Require current identity, manifest eligibility, applicable permissions and effective document and field restrictions before serving. Protect respondents and hidden content. Preserve adverse reviews. A technical pass or a license for the derived dataset grants no redistribution right. Hold an unapproved representation out of routes, search, caches and artifacts. A redacted derivative must say what it omits. Invalidate affected representations on revision or withdrawal.

Keep routine Docling scheduling until a live replacement exchange demonstrates intake, replay, failure handling and withdrawal. Then stop new legacy extraction independently of historical reader retirement. Before removing each reader, verify callers, replay approved outputs, check public contracts and preserve rollback and the correction ledger. This decision changes neither publication permissions nor operational scheduling.
