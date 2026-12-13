"""The scale of a C9 submit share (C.901 SAT, C.902 ACT), issue #736.

A share with no "%" beside a count above the class (by more than 5%, for
rounding) is withheld: the cells contradict each other and nothing shows which
is wrong. A printed "%" keeps its value, the count being the suspect cell. A
cell holding "1" with no sign can mean 1% or 100%: a school prints "1%" and the cleaner drops the sign, or a
form field stores a fraction. The count submitting (C.903/C.904) over the
first-year class says which. When it cannot, the
producer does: XLSX percent cells are fractions, so their bare 1 is 100%; text
readers get a printed percent, so theirs is 1%; anything else, AcroForm (which
stores both scales) and unknown producers included, is withheld. The
TypeScript copy is ``readSubmitPercent`` in web/src/lib/submit-share.ts; both
run fixtures/submit_share_cases.json.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any, Optional

# Exact names. These read the page's printed text, where "1" was "1%".
TEXT_PRODUCERS = frozenset({"tier4_docling", "tier4_llm_fallback", "tier2_template_overlay", "tier6_html"})
FRACTION_CELL_PRODUCERS = frozenset({"tier1_xlsx"})  # Excel stores 100% as 1

_NUMBER = re.compile(r"[0-9]+(\.[0-9]*)?|\.[0-9]+")  # "7." is 7
# "7% First-Time," is 7%: a leading percent, with no other number after it.
_LEADING_PERCENT = re.compile(r"\s*([0-9]+(?:\.[0-9]*)?|\.[0-9]+)\s*%[^0-9%]*")


def _number(raw: Any, drop: str) -> Optional[str]:
    """``raw`` as digits once ``drop`` is removed: "%" for a share, "," for a headcount."""
    if raw is None or isinstance(raw, bool):
        return None
    # Spaces inside stay, so "7% 9%" is not read as 79.
    text = str(raw).replace(drop, "").strip()
    return text if _NUMBER.fullmatch(text) else None


def submit_share(raw: Any, count: Any, enrolled: Any, producer: Optional[str]) -> Optional[Decimal]:
    """The share as a fraction of one, or None when it cannot be told.

    ``raw`` is the stored cell, ``count`` the number submitting, ``enrolled``
    the first-year class, ``producer`` what read the cell. A bare 1 that the
    counts do not settle is 100% from XLSX, 1% from a text reader, and None
    from any other producer. Without a "%", a count more than 5% over the class
    is None.
    """
    submitted_text = _number(count, ",")
    enrolled_text = _number(enrolled, ",")
    # A headcount is a whole number above 0; an unfilled form field stores 0,
    # and a fraction of a student is a misread cell.
    submitted = float(submitted_text) if submitted_text else 0.0
    size = float(enrolled_text) if enrolled_text else 0.0
    counted = submitted > 0 and submitted.is_integer() and size > 0
    text = _number(raw, "%")
    if text is None:
        leading = _LEADING_PERCENT.fullmatch(str(raw)) if raw is not None else None
        if leading is None:
            return None
        text = leading.group(1)
    value = float(text)
    if value > 100:
        return None
    if "%" in str(raw):
        return Decimal(text) / 100
    if counted and size.is_integer() and submitted * 100 > size * 105:
        return None
    if value > 1:
        return Decimal(text) / 100
    if value == 0:
        return Decimal(text)

    if counted:
        share = submitted / size
        fraction = abs(share - value) <= max(0.03, 0.15 * value)
        percent = abs(share - value / 100) <= max(0.006, 0.3 * value / 100)
        if fraction != percent:
            return Decimal(text) if fraction else Decimal(text) / 100

    if value != 1:
        return Decimal(text)
    if producer in FRACTION_CELL_PRODUCERS:
        return Decimal(text)
    return Decimal(text) / 100 if producer in TEXT_PRODUCERS else None
