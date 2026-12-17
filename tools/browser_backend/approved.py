"""Read the same reviewed observations as the school and annual pages."""
import json
from functools import lru_cache
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / "web/src/data/cds-history.json"


@lru_cache(maxsize=1)
def library():
    return json.loads(DATA.read_bytes())


def filing(doc):
    if not doc.get("document_id") or doc.get("participation_status") != "published":
        return None
    if doc.get("removed_at") or doc.get("data_quality_flag") not in (None, "low_coverage"):
        return None
    item = library().get(doc["school_id"], {}).get(doc["document_id"])
    if (item and item["year"] == doc["canonical_year"] and item["pdf"] == doc["source_sha256"]
            and item["artifact"] == doc["latest_canonical_artifact_id"]):
        return item
    return None


def cells(item):
    fields = {t["topic"] + "." + k: v for t in item["topics"] for k, v in t["fields"].items()}
    for key, ref in item.get("annualCells", {}).items():
        yield key, fields[ref] if ref else None
    for i, n in enumerate(item.get("subsections", []), 309):
        yield f"I.{i}", {"value": n, "status": "Reported"} if n is not None else None
