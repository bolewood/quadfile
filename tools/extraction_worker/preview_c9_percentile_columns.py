"""Offline preview: C9 75th percentiles stored as medians.

CDS forms before 2022-23 usually print two score columns, 25th and 75th. Older
cleaner output filled the three C9 fields by position, so the printed 75th sits
in the 50th percentile field. This lists the rows where the filing itself
proves that, for a person to approve. It corrects nothing: no network, no
database, no writes except --output.

A row is eligible only when every one of these holds:

* the document is published, listed, not removed and not on the --held list
* the newest canonical extraction came from the cleaner, its own values hold the
  25th and 50th in rising order, and no 75th is stored anywhere
* the extract's markdown has the row in one table, three cells wide throughout,
  whose first row is headed 25th then 75th and nothing else
* the original has the digest in the document's storage key, and prints the same
  two scores, alone and under the same two headings, with no median on the page

Markdown alone is not proof: an extraction can drop a printed Median column and
leave a table that looks complete. Held documents are skipped before their
values or original are looked at, and the output carries only their ID.

Input is one JSON object per line:
  {"document": <cds_manifest row>, "canonical": <cds_artifacts row>,
   "fallback_values": {...}, "original": "/path/to/original.pdf" or null}

  python3 tools/extraction_worker/preview_c9_percentile_columns.py records.jsonl \
      --held held.json --output scratch/c9-percentile-columns/preview.jsonl
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Optional

# Same lists as web/src/lib/public-documents.ts, except that this asks for
# "published" outright.
LISTED_FLAGS = {"", "low_coverage"}

# First field of each assessment; the 50th and 75th follow it.
ASSESSMENTS = {
    "SAT Composite": 905,
    "SAT Evidence-Based Reading and Writing": 908,
    "SAT Math": 911,
    "ACT Composite": 914,
    "ACT Math": 917,
    "ACT English": 920,
}
_LABELS = {re.sub(r"[^a-z]+", " ", name.lower()).strip(): name for name in ASSESSMENTS}
_EBRW = "SAT Evidence-Based Reading and Writing"

_SCORE = re.compile(r"[1-9]\d{0,3}")
_P25 = re.compile(r"25\s?th percentile(?: score)?", re.I)
_P75 = re.compile(r"75\s?th percentile(?: score)?", re.I)
_PERCENTILE = re.compile(r"\b(?:25|50|75)\s*th\b|\bmedian\b|\bmean\b|\baverage\b", re.I)
_PRINTED_MEDIAN = re.compile(r"\b50\s*th\b|\bmedian\b", re.I)
_LAYOUT_HEADING = re.compile(
    rf"\s*(?:C9\s+)?(?:Assessment\s+)?(?P<p25>{_P25.pattern})\s+(?P<p75>{_P75.pattern})\s*", re.I
)
_LAYOUT_ROW = re.compile(r"\s*(?:C9\s+)?(?P<label>[A-Za-z][A-Za-z\- ]*?)\s{2,}(?P<cells>\S.*?)\s*")
_C9_END = re.compile(r"scores? in each range|score range", re.I)

Row = tuple[str, str]


def assessment(label: str) -> Optional[str]:
    """The assessment a whole label names, or None."""
    text = re.sub(r"^\s*C9\b", "", label)
    return _LABELS.get(re.sub(r"[^a-z]+", " ", text.lower()).strip())


def score(token: Any) -> Optional[str]:
    """A whole printed score. A range, a decimal or a marked number is not one."""
    return token if isinstance(token, str) and _SCORE.fullmatch(token) else None


def _markdown_tables(markdown: str) -> list[list[list[str]]]:
    tables: list[list[list[str]]] = []
    inside = False
    for line in markdown.splitlines():
        line = line.strip()
        if not line.startswith("|"):
            inside = False
            continue
        if not inside:
            tables.append([])
            inside = True
        cells = [cell.strip() for cell in line.removeprefix("|").removesuffix("|").split("|")]
        if not all(re.fullmatch(r":?-+:?", cell) for cell in cells):
            tables[-1].append(cells)
    return tables


def markdown_rows(markdown: str) -> dict[str, Row]:
    """Scores under exactly two headings. Each table stands alone, and an
    assessment with scores in more than one row anywhere is left out."""
    found: dict[str, Row] = {}
    seen: Counter[str] = Counter()
    for table in _markdown_tables(markdown):
        for cells in table:
            name = assessment(cells[0])
            if name and any(re.search(r"\d", cell) for cell in cells[1:]):
                seen[name] += 1
        if not table:
            continue
        head, *rows = table
        if (
            len(head) != 3
            or head[0].lower() not in {"", "c9", "assessment"}
            or not _P25.fullmatch(head[1])
            or not _P75.fullmatch(head[2])
            or any(len(cells) != 3 or _PERCENTILE.search(" ".join(cells)) for cells in rows)
        ):
            continue
        for label, low, high in rows:
            name = assessment(label)
            if name and score(low) and score(high):
                found[name] = (low, high)
    return {name: row for name, row in found.items() if seen[name] == 1}


def original_rows(pages: list[str]) -> tuple[dict[str, tuple[int, str, str]], Optional[str]]:
    """Scores under the original's only two-column heading, by page (from 1).

    ``pages`` is ``pdftotext -layout`` output. The second value says why there
    are none.
    """
    headings = [
        (number, index, match)
        for number, page in enumerate(pages, 1)
        for index, line in enumerate(page.splitlines())
        if (match := _LAYOUT_HEADING.fullmatch(line))
    ]
    if len(headings) != 1:
        return {}, "original has no single 25th and 75th heading"
    number, start, heading = headings[0]
    if _PRINTED_MEDIAN.search(pages[number - 1]):
        return {}, "original prints a median on the page"

    found: dict[str, tuple[int, str, str]] = {}
    seen: Counter[str] = Counter()
    previous = ""
    for line in pages[number - 1].splitlines()[start + 1 :]:
        if not line.strip():
            continue
        if _C9_END.search(line):
            break
        if _PERCENTILE.search(line):
            return {}, "original has another heading in the table"
        match = _LAYOUT_ROW.fullmatch(line)
        if match:
            name = assessment(match["label"])
            # A wrapped label prints its scores beside the second line.
            if name is None:
                name = assessment(f"{previous} {match['label']}")
                name = name if name == _EBRW else None
            tokens = [(t.group(), match.start("cells") + t.start()) for t in re.finditer(r"\S+", match["cells"])]
            if name:
                seen[name] += 1
                if len(tokens) == 2 and all(score(token) for token, _ in tokens) and all(
                    heading.start(group) <= at and at + len(token) <= heading.end(group)
                    for (token, at), group in zip(tokens, ("p25", "p75"))
                ):
                    found[name] = (number, tokens[0][0], tokens[1][0])
        previous = re.sub(r"^\s*C9\b", "", line).strip()
    return {name: row for name, row in found.items() if seen[name] == 1}, None


def pdf_pages(data: bytes) -> list[str]:
    text = subprocess.run(
        ["pdftotext", "-layout", "-", "-"], input=data, capture_output=True, check=True, timeout=60
    ).stdout.decode("utf-8", "replace")
    return text.split("\f")


def _raw(values: dict[str, Any], field: int) -> Any:
    cell = values.get(f"C.{field}")
    if not isinstance(cell, dict):
        return None
    decoded = cell.get("value_decoded")
    return cell.get("value") if decoded in (None, "") else decoded


def _document_block(document: dict[str, Any], canonical: dict[str, Any]) -> Optional[str]:
    if document.get("participation_status") != "published" or document.get("removed_at"):
        return "document is not published"
    if (document.get("data_quality_flag") or "") not in LISTED_FLAGS:
        return "document is not listed"
    if document.get("extraction_status") != "extracted":
        return "document is not extracted"
    if canonical.get("kind") != "canonical" or canonical.get("producer") != "tier4_docling":
        return "extraction is not the cleaner's"
    if canonical.get("document_id") != document.get("document_id") or not canonical.get("id") or (
        canonical["id"] != document.get("latest_canonical_artifact_id")
    ):
        return "extraction is not the document's newest"
    return None


def preview(
    record: dict[str, Any],
    held: set[str],
    read_bytes: Callable[[str], bytes] = lambda path: Path(path).read_bytes(),
    read_pages: Callable[[bytes], list[str]] = pdf_pages,
) -> list[dict[str, Any]]:
    """One result per row with a 25th and 50th stored and no 75th."""
    document = record["document"]
    document_id = document["document_id"]
    # First, so nothing about a held filing is read or repeated.
    if document_id in held:
        return [{"document_id": document_id, "eligible": False, "reason": "document is held"}]

    canonical = record.get("canonical") or {}
    notes = canonical.get("notes") or {}
    values = notes.get("values") or {}
    fallback = record.get("fallback_values") or {}
    merged = {**fallback, **values}
    shifted = {
        name: first
        for name, first in ASSESSMENTS.items()
        if _raw(merged, first) and _raw(merged, first + 1) and f"C.{first + 2}" not in merged
    }
    if not shifted:
        return []

    match = re.search(r"(?:^|/)([a-f0-9]{64})\.pdf$", document.get("source_storage_path") or "")
    digest = match.group(1) if match else None
    recorded = {
        sha
        for sha in (notes.get("source_sha256"), (notes.get("source_artifact") or {}).get("sha256"))
        if sha
    }
    block = _document_block(document, canonical)
    if block is None and digest is None:
        block = "original is not a PDF named by its digest"
    if block is None and recorded - {digest}:
        block = "extraction records another file"
    in_markdown = markdown_rows(notes.get("markdown") or "") if block is None else {}
    printed: dict[str, tuple[int, str, str]] = {}
    unread: Optional[str] = None
    # An original is opened only when something in it could be confirmed.
    if block is None and any(name in in_markdown for name in shifted):
        if not record.get("original"):
            unread = "no usable original"
        else:
            data = read_bytes(record["original"])
            if hashlib.sha256(data).hexdigest() != digest:
                unread = "original has another digest"
            else:
                printed, unread = original_rows(read_pages(data))

    results = []
    for name, first in shifted.items():
        pair = (_raw(values, first), _raw(values, first + 1))
        reason = block
        if reason is None and None in pair:
            reason = "a stored score is not the cleaner's"
        elif reason is None and not all(score(value) for value in pair):
            reason = "a stored score is not a whole number"
        elif reason is None and int(pair[0]) > int(pair[1]):
            reason = "the 25th is above the 75th"
        elif reason is None and name not in in_markdown:
            reason = "extract has no clear two-column row"
        elif reason is None and in_markdown[name] != pair:
            reason = "extract's row differs from the stored scores"
        elif reason is None and unread:
            reason = unread
        elif reason is None and name not in printed:
            reason = "original has no clear two-column row"
        elif reason is None and printed[name][1:] != pair:
            reason = "original's row differs from the stored scores"
        result: dict[str, Any] = {
            "document_id": document_id,
            "school_id": document.get("school_id"),
            "year": document.get("canonical_year"),
            "assessment": name,
            "artifact_id": canonical.get("id"),
            "producer_version": canonical.get("producer_version"),
            "source_sha256": digest,
            # Most older artifacts record no source. The printed scores stand
            # on the original, but production must still match this artifact.
            "artifact_records_source": bool(recorded),
            "stored": {f"C.{first}": pair[0], f"C.{first + 1}": pair[1]},
            "eligible": reason is None,
            "reason": reason,
        }
        if reason is None:
            result["page"] = printed[name][0]
            result["proposed"] = {f"C.{first}": pair[0], f"C.{first + 1}": None, f"C.{first + 2}": pair[1]}
        results.append(result)
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("records", type=Path)
    parser.add_argument("--held", type=Path, required=True, help="JSON list of document IDs never to read; [] for none")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    held = json.loads(args.held.read_text())
    if not isinstance(held, list) or not all(isinstance(item, str) for item in held):
        parser.error("--held must be a JSON list of document IDs")
    blocked = set(held)
    with args.records.open() as lines, ThreadPoolExecutor(8) as pool:
        records = [json.loads(line) for line in lines if line.strip()]
        results = [row for rows in pool.map(lambda record: preview(record, blocked), records) for row in rows]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text("".join(json.dumps(row, sort_keys=True) + "\n" for row in results))
    eligible = [row for row in results if row["eligible"]]
    print(f"eligible: {len(eligible)} rows in {len({row['document_id'] for row in eligible})} documents")
    for reason, count in Counter(row["reason"] for row in results if not row["eligible"]).most_common():
        print(f"not eligible: {count} {reason}")


if __name__ == "__main__":
    main()
