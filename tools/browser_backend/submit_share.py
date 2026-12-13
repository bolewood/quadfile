"""The scale of a C9 submit share (C.901 SAT, C.902 ACT), issue #736.

A cell holding "1" can mean 1% or 100%: a school prints "1%" and the cleaner
drops the sign, or a form field stores a fraction. The count submitting
(C.903/C.904) over the first-year class says which. When it cannot, the
producer does: AcroForm and XLSX files store both scales, so their bare 1 is
withheld; text readers get a printed percent, so theirs is 1%. The TypeScript copy is
``readSubmitPercent`` in web/src/lib/submit-share.ts; both run
fixtures/submit_share_cases.json.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any, Optional

# These store a percent cell as a fraction or as a percent, so a 1 can be 100%.
# Exact names: tier2_template_overlay reads printed text.
BOTH_SCALE_PRODUCERS = frozenset({"tier1_xlsx", "tier2_acroform"})

_NUMBER = re.compile(r"\d+(\.\d+)?|\.\d+")


def _number(raw: Any) -> Optional[str]:
    if raw is None or isinstance(raw, bool):
        return None
    text = re.sub(r"[,%$\s]", "", str(raw))
    return text if _NUMBER.fullmatch(text) else None


def submit_share(raw: Any, count: Any, enrolled: Any, producer: Optional[str]) -> Optional[Decimal]:
    """The share as a fraction of one, or None when it cannot be told.

    ``raw`` is the stored cell, ``count`` the number submitting, ``enrolled``
    the first-year class, ``producer`` what read the cell. A bare 1 that the
    counts do not settle is 1% from a text reader (or no recorded producer) and
    None from a producer that stores both scales.
    """
    text = _number(raw)
    if text is None:
        return None
    value = float(text)
    if "%" in str(raw) or value > 1:
        return Decimal(text) / 100 if value <= 100 else None
    if value == 0:
        return Decimal(text)

    submitted = _number(count)
    enrolled_text = _number(enrolled)
    # A count that is not a whole number is not a headcount.
    if submitted is not None and float(submitted).is_integer() and enrolled_text and float(enrolled_text) > 0:
        share = float(submitted) / float(enrolled_text)
        fraction = abs(share - value) <= max(0.03, 0.15 * value)
        percent = abs(share - value / 100) <= max(0.006, 0.3 * value / 100)
        if fraction != percent:
            return Decimal(text) if fraction else Decimal(text) / 100

    if value != 1:
        return Decimal(text)
    return None if producer in BOTH_SCALE_PRODUCERS else Decimal(text) / 100
