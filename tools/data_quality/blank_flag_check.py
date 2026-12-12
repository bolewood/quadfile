"""Does a ``blank_template`` flag contradict the file it is on?

The extraction worker flags a document ``blank_template`` when it reads no
fields, so a filled file we could not parse looks the same as an empty form and
drops out of the school's reports. This scores the file itself: how many
distinct numbers it holds that no official CDS template does.

Evidence and thresholds: docs/latest-valid-report.md.
"""

from __future__ import annotations

import io
import logging
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable

TEMPLATES_DIR = Path(__file__).resolve().parents[2] / "schemas" / "templates"

# At this many numbers no template has, the file has been filled in.
FILLED_NUMBERS = 10
# A PDF this long with this little readable text has a broken or missing text
# layer: the numbers cannot be counted, so the flag cannot be checked.
UNREADABLE_MIN_PAGES = 3
UNREADABLE_WORDS_PER_PAGE = 120
# And at any length, a PDF with almost no text is a scan or a picture: a blank
# form carries hundreds of words a page.
TEXTLESS_WORDS_PER_PAGE = 40

# The official workbook's lookup tab numbers its own rows.
SKIPPED_SHEETS = ("Answer Sheet",)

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
        answers = " ".join(str(field.get("/V", "")) for field in (reader.get_fields() or {}).values())
        return {
            "numbers": numbers_in_text(text) | numbers_in_text(answers),
            "pages": len(reader.pages),
            "words": len(text.split()),
        }
    finally:
        logger.setLevel(level)


def read_xlsx(data: bytes) -> dict[str, Any]:
    from openpyxl import load_workbook

    book = load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    cells: list[str] = []
    for sheet in book.worksheets:
        if sheet.title in SKIPPED_SHEETS:
            continue
        for row in sheet.iter_rows(values_only=True):
            for value in row:
                if isinstance(value, bool) or value is None:
                    continue
                if isinstance(value, (int, float)):
                    cells.append(str(int(value)))
                elif NUMBER.fullmatch(str(value).strip()):
                    cells.append(str(value).strip())
    return {"numbers": numbers_in_text(" ; ".join(cells)), "pages": None, "words": None}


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
def template_numbers() -> frozenset[str]:
    """Numbers printed on any official blank form."""
    files = sorted(TEMPLATES_DIR.glob("cds_*_template.*"))
    if not files:
        raise RuntimeError(f"no blank templates in {TEMPLATES_DIR}")
    found: set[str] = set()
    for path in files:
        found |= read_file(path.read_bytes())["numbers"]
    return frozenset(found)


def judge(measured: dict[str, Any], boilerplate: Iterable[str]) -> dict[str, Any]:
    """``verdict``: contradicts (the file is filled in), unreadable (cannot
    tell) or consistent (it holds no more than a blank form)."""
    score = len(measured["numbers"] - set(boilerplate))
    pages, words = measured["pages"], measured["words"]
    if score >= FILLED_NUMBERS:
        verdict = "contradicts"
    elif pages is not None and (
        words < TEXTLESS_WORDS_PER_PAGE * max(pages, 1)
        or (pages >= UNREADABLE_MIN_PAGES and words / pages < UNREADABLE_WORDS_PER_PAGE)
    ):
        verdict = "unreadable"
    else:
        verdict = "consistent"
    return {"verdict": verdict, "numbers": score, "pages": pages}


def judge_bytes(data: bytes) -> dict[str, Any]:
    """Judge one file. Never raises for a bad file: it reports it."""
    try:
        measured = read_file(data)
    except Exception as exc:  # noqa: BLE001 - a corrupt file is a result
        return {"verdict": "unreadable", "numbers": None, "pages": None, "error": type(exc).__name__}
    if measured is None:
        return {"verdict": "unsupported", "numbers": None, "pages": None}
    return judge(measured, template_numbers())
