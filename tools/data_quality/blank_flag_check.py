"""Is a CDS file a blank form?

``blank_template`` hides a document, so only positive evidence earns it: the
file adds nothing to an official blank form. No word, number, tick or cell.
Everything else is a report we may have failed to read. The extraction worker,
tools/data_quality/audit_manifest.py and the corpus audit all ask here.
"""

from __future__ import annotations

import io
import logging
import re
from collections import Counter
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable

TEMPLATES_DIR = Path(__file__).resolve().parents[2] / "schemas" / "templates"

# A PDF this long with this little readable text has a broken or missing text
# layer, so what it holds cannot be compared.
UNREADABLE_MIN_PAGES = 3
UNREADABLE_WORDS_PER_PAGE = 120
# And at any length, a PDF with almost no text is a scan or a picture: a blank
# form carries hundreds of words a page.
TEXTLESS_WORDS_PER_PAGE = 40
# Fewer words or cells than this is not enough of a form to call one blank.
BLANK_MIN_ITEMS = 50

# The official workbook's lookup tab numbers its own rows.
SKIPPED_SHEETS = ("Answer Sheet",)
# An untouched PDF checkbox or choice.
EMPTY_ANSWERS = ("", "/Off", "Off", "None")

NUMBER = re.compile(r"(?<![\w.,/-])\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?(?![\w/-])")


def numbers_in_text(text: str) -> set[str]:
    """Distinct numbers of three or more digits, years left out."""
    found = (match.replace(",", "") for match in NUMBER.findall(text))
    return {n for n in found if len(n) >= 3 and not re.fullmatch(r"(19|20)\d\d", n)}


def read_pdf(data: bytes) -> dict[str, Any]:
    from pypdf import PdfReader

    # Quiet for this read only: the extraction worker calls this, and its own
    # log filters count some of these warnings.
    logger = logging.getLogger("pypdf")
    level = logger.level
    logger.setLevel(logging.CRITICAL)
    try:
        reader = PdfReader(io.BytesIO(data))
        text = "\n".join(page.extract_text() or "" for page in reader.pages)
        # A fillable form keeps its answers in the fields, not in the page text.
        values = (str(field.get("/V", "")) for field in (reader.get_fields() or {}).values())
        answers = [value for value in values if value not in EMPTY_ANSWERS]
        return {
            "items": Counter(text.split()) + Counter(f"answer:{value}" for value in answers),
            "numbers": numbers_in_text(text) | numbers_in_text(" ".join(answers)),
            "pages": len(reader.pages),
            "words": len(text.split()),
        }
    finally:
        logger.setLevel(level)


def read_xlsx(data: bytes) -> dict[str, Any]:
    from openpyxl import load_workbook

    book = load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    items: Counter = Counter()
    numbers: list[str] = []
    try:
        for sheet in book.worksheets:
            if sheet.title in SKIPPED_SHEETS:
                continue
            for r, row in enumerate(sheet.iter_rows(values_only=True)):
                for c, value in enumerate(row):
                    if value is None or str(value).strip() == "":
                        continue
                    # Where a cell is matters: a count of 12 typed into an
                    # answer cell is not the 12 a form prints elsewhere.
                    items[(sheet.title, r, c, str(value).strip())] += 1
                    if isinstance(value, (int, float)) and not isinstance(value, bool):
                        numbers.append(str(int(value)))
                    elif NUMBER.fullmatch(str(value).strip()):
                        numbers.append(str(value).strip())
    finally:
        book.close()
    return {"items": items, "numbers": numbers_in_text(" ; ".join(numbers)), "pages": None, "words": None}


def read_file(data: bytes) -> dict[str, Any] | None:
    """None for a format this check cannot read (.xls, .docx, HTML)."""
    if data[:5] == b"%PDF-":
        return read_pdf(data)
    if data[:2] == b"PK":
        import zipfile

        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if "xl/workbook.xml" in archive.namelist():
                return read_xlsx(data)
    return None


@lru_cache(maxsize=1)
def blank_forms() -> tuple[dict[str, Any], ...]:
    """Every official blank form, measured."""
    measured = [read_file(path.read_bytes()) for path in sorted(TEMPLATES_DIR.glob("cds_*_template.*"))]
    forms = tuple(form for form in measured if form is not None)
    if not forms:
        raise RuntimeError(f"no blank templates in {TEMPLATES_DIR}")
    return forms


def adds_nothing(items: Counter, forms: Iterable[Counter]) -> bool:
    """Every word or cell of the file is in one blank form, no more often."""
    return sum(items.values()) >= BLANK_MIN_ITEMS and any(not (items - form) for form in forms)


def judge(measured: dict[str, Any], forms: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """``verdict``: consistent (a blank form, the only one that supports
    ``blank_template``), contradicts (it holds something a blank form does not)
    or unreadable (cannot tell)."""
    forms = list(forms)
    score = len(measured["numbers"] - set().union(*(form["numbers"] for form in forms)))
    pages, words = measured["pages"], measured["words"]
    if pages is not None and words < TEXTLESS_WORDS_PER_PAGE * max(pages, 1):
        verdict = "unreadable"
    # Before the comparison: a broken text layer can leave only the form's own
    # labels, which adds nothing to a blank form.
    elif pages and pages >= UNREADABLE_MIN_PAGES and words / pages < UNREADABLE_WORDS_PER_PAGE:
        verdict = "unreadable"
    elif adds_nothing(measured["items"], (form["items"] for form in forms)):
        verdict = "consistent"
    else:
        verdict = "contradicts"
    return {"verdict": verdict, "numbers": score, "pages": pages}


def judge_bytes(data: bytes) -> dict[str, Any]:
    """Judge one file. A bad file is reported, not raised; a check that cannot
    run at all (no templates) raises."""
    try:
        measured = read_file(data)
    except Exception as exc:  # noqa: BLE001 - a corrupt file is a result
        return {"verdict": "unreadable", "numbers": None, "pages": None, "error": type(exc).__name__}
    if measured is None:
        return {"verdict": "unsupported", "numbers": None, "pages": None}
    return judge(measured, blank_forms())
