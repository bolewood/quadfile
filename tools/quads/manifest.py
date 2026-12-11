"""Campus quad photo manifest: record schema, validation and daily ordering.

The manifest (data/campus-quads.json) is the attribution record for every
photo in the campus-photos bucket. It stores Storage object paths, never full
URLs, so no API host is baked into tracked data.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import re
from typing import Any, Optional

from tools.quads.licenses import license_url_for

SCHEMA_VERSION = 1
BUCKET = "campus-photos"
LICENSE_LABEL_RE = re.compile(r"^(Public Domain|CC0 1\.0|CC BY(-SA)? (2\.0|2\.5|3\.0|4\.0)( [A-Z]{2,})?)$")

REQUIRED: dict[str, Any] = {
    "school_id": str,
    "ipeds_id": int,
    "school_name": str,
    "place_name": str,
    "location": str,
    "alt": str,
    "author": str,
    "license": str,
    "license_url": str,  # deed link; empty only for Public Domain
    "commons_file": str,
    "commons_url": str,
    "orig_width": int,
    "orig_height": int,
    "quality_score": int,
    "homepage_eligible": bool,
    "sha256": str,
    "webp_path": str,
    "jpg_path": str,
}


def object_paths(school_id: str, sha256: str) -> tuple[str, str]:
    stem = f"quads/{school_id}.{sha256[:8]}"
    return f"{stem}.webp", f"{stem}.jpg"


def validate_record(rec: dict) -> list[str]:
    errors = []
    for key, typ in REQUIRED.items():
        if key not in rec:
            errors.append(f"{rec.get('school_id', '?')}: missing {key}")
        elif not isinstance(rec[key], typ) or (typ is int and isinstance(rec[key], bool)):
            errors.append(f"{rec.get('school_id', '?')}: {key} should be {typ.__name__}")
    if errors:
        return errors
    sid = rec["school_id"]
    if not re.fullmatch(r"[a-z0-9-]+", sid):
        errors.append(f"{sid}: bad school_id")
    if not LICENSE_LABEL_RE.match(rec["license"]):
        errors.append(f"{sid}: license {rec['license']!r} not allowlisted")
    elif rec["license_url"] != license_url_for(rec["license"]):
        errors.append(f"{sid}: license_url does not match {rec['license']!r}")
    if not 1 <= rec["quality_score"] <= 5:
        errors.append(f"{sid}: quality_score out of range")
    if rec["homepage_eligible"] and rec["quality_score"] < 4:
        errors.append(f"{sid}: homepage_eligible needs quality_score >= 4")
    if not re.fullmatch(r"[0-9a-f]{64}", rec["sha256"]):
        errors.append(f"{sid}: sha256 malformed")
    webp, jpg = object_paths(sid, rec["sha256"])
    if rec["webp_path"] != webp or rec["jpg_path"] != jpg:
        errors.append(f"{sid}: object paths do not match sha256")
    if not rec["commons_url"].startswith("https://commons.wikimedia.org/wiki/File:"):
        errors.append(f"{sid}: commons_url not a Commons file page")
    for key in ("alt", "author", "place_name", "location"):
        if not rec[key].strip():
            errors.append(f"{sid}: empty {key}")
    return errors


def validate_manifest(manifest: dict) -> list[str]:
    errors = []
    if manifest.get("schema_version") != SCHEMA_VERSION:
        errors.append("schema_version mismatch")
    if manifest.get("bucket") != BUCKET:
        errors.append("bucket mismatch")
    photos = manifest.get("photos")
    if not isinstance(photos, list):
        return errors + ["photos must be a list"]
    ids = [p.get("school_id") for p in photos]
    if ids != sorted(ids):
        errors.append("photos not sorted by school_id")
    if len(set(ids)) != len(ids):
        errors.append("duplicate school_id")
    for p in photos:
        errors += validate_record(p)
    return errors


def build_manifest(records: list[dict]) -> dict:
    photos = sorted(({k: r[k] for k in REQUIRED} for r in records), key=lambda r: r["school_id"])
    return {"schema_version": SCHEMA_VERSION, "bucket": BUCKET, "photos": photos}


def daily_order(manifest: dict, day: Optional[dt.date] = None, *, homepage_only: bool = True) -> list[str]:
    """Deterministic per-day ordering of school_ids (same day -> same order,
    any process, any machine). Each day reshuffles by hashing date + id."""
    day = day or dt.date.today()
    photos = [p for p in manifest["photos"] if p["homepage_eligible"] or not homepage_only]
    key = day.isoformat()
    return [p["school_id"] for p in sorted(
        photos, key=lambda p: (hashlib.sha256(f"{key}:{p['school_id']}".encode()).hexdigest(), p["school_id"]))]
