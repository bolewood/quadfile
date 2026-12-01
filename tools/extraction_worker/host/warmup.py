"""Build-time only: run Tier 4 conversions so Docling and EasyOCR download
every model the worker uses into the image.

Usage: python -I warmup.py <repo copy> <sample.pdf>

The repo copy needs tools/extraction_worker and schemas/*.json.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]) / "tools" / "extraction_worker"))

import tier4_extractor  # noqa: E402

for force_ocr in (False, True):
    out = tier4_extractor.extract(Path(sys.argv[2]), force_ocr=force_ocr)
    notes = out.get("notes", out) if isinstance(out, dict) else {}
    values = notes.get("values") if isinstance(notes, dict) else None
    print(f"warmup force_ocr={force_ocr} fields={len(values or {})}", flush=True)
