#!/usr/bin/env python3
"""Upload curated campus photos to the campus-photos Storage bucket.

Reads approved.json from curate_photos.py. Objects are content-addressed
(quads/<school_id>.<hash8>.webp / .jpg), so a re-run uploads only what is
missing and never overwrites a published object.

Default is --dry-run: print the plan and write the manifest to the scratch
dir (campus-quads.dryrun.json); nothing touches Supabase or the repo. --apply
uploads with the service-role key and writes data/campus-quads.json.

    python3 tools/quads/upload_quads.py                 # dry run
    python3 tools/quads/upload_quads.py --apply --env .env
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Optional

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.common.site import runtime_api_origin
from tools.quads.manifest import BUCKET, build_manifest, validate_manifest

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "scratch" / "campus-quad-archive"  # gitignored
MANIFEST_PATH = REPO_ROOT / "data" / "campus-quads.json"
# The web app cannot import files outside web/ (Turbopack root), so it reads
# this byte-identical copy; web/src/lib/featured-quads.test.ts checks they match.
WEB_MANIFEST_PATH = REPO_ROOT / "web" / "src" / "data" / "campus-quads.json"
USER_AGENT = "quadfile-pipeline/campus-quads-upload"
# Sent as a header on a raw binary POST, Supabase Storage stores this value
# verbatim and serves it on the public URL (storage-api uploader.ts and
# renderer.ts). Only multipart uploads take bare seconds and prefix
# "max-age=". The "private, no-cache" seen on a HEAD came from the 400
# not-found reply for an object that did not exist yet, not from this value.
CACHE_CONTROL = "public, max-age=31536000, immutable"
CONTENT_TYPES = {".webp": "image/webp", ".jpg": "image/jpeg"}


def plan_uploads(approved: list[dict]) -> list[tuple[str, str, str]]:
    """(local file, object path, content type) for every object, sorted."""
    plan = []
    for row in approved:
        for local, obj in ((row["local_webp"], row["webp_path"]), (row["local_jpg"], row["jpg_path"])):
            plan.append((local, obj, CONTENT_TYPES[Path(obj).suffix]))
    return sorted(plan, key=lambda p: p[1])


def public_url(origin: str, obj: str) -> str:
    return f"{origin}/storage/v1/object/public/{BUCKET}/{obj}"


def object_exists(session, origin: str, obj: str) -> bool:
    resp = session.head(public_url(origin, obj), timeout=30, headers={"User-Agent": USER_AGENT})
    return resp.status_code == 200


def upload_object(session, origin: str, key: str, local: str, obj: str, content_type: str) -> None:
    with open(local, "rb") as fh:
        resp = session.post(
            f"{origin}/storage/v1/object/{BUCKET}/{obj}",
            data=fh.read(),
            timeout=60,
            headers={
                "Authorization": f"Bearer {key}",
                "apikey": key,
                "Content-Type": content_type,
                "Cache-Control": CACHE_CONTROL,
                "x-upsert": "false",
                "User-Agent": USER_AGENT,
            },
        )
    # 409/400 "Duplicate" means a concurrent run already wrote this hash.
    if resp.status_code not in (200, 201) and "Duplicate" not in resp.text:
        raise RuntimeError(f"upload {obj}: HTTP {resp.status_code} {resp.text[:200]}")


def merge_manifest(existing: Optional[dict], approved: list[dict]) -> dict:
    """New rows replace rows for the same school; other schools are kept."""
    rows = {p["school_id"]: p for p in (existing or {}).get("photos", [])}
    for row in approved:
        rows[row["school_id"]] = row
    return build_manifest(list(rows.values()))


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--approved", type=Path, help="default: <out>/approved.json")
    group = ap.add_mutually_exclusive_group()
    group.add_argument("--dry-run", action="store_true", default=True)
    group.add_argument("--apply", action="store_true")
    ap.add_argument("--env", type=Path, default=REPO_ROOT / ".env")
    args = ap.parse_args(argv)

    approved = json.loads((args.approved or args.out / "approved.json").read_text())
    plan = plan_uploads(approved)
    existing = json.loads(MANIFEST_PATH.read_text()) if MANIFEST_PATH.exists() else None
    manifest = merge_manifest(existing, approved)
    errors = validate_manifest(manifest)
    if errors:
        raise SystemExit("manifest invalid:\n  " + "\n  ".join(errors))
    total = sum(Path(local).stat().st_size for local, _, _ in plan)
    print(f"{len(approved)} schools, {len(plan)} objects, {total / 1024:.0f} KiB -> bucket {BUCKET}")
    for local, obj, ctype in plan:
        print(f"  {obj}  ({ctype}, {Path(local).stat().st_size / 1024:.0f} KiB)  Cache-Control: {CACHE_CONTROL}")

    if not args.apply:
        dry = args.out / "campus-quads.dryrun.json"
        dry.write_text(json.dumps(manifest, indent=2, sort_keys=True, ensure_ascii=False) + "\n")
        print(f"DRY RUN: nothing uploaded; manifest preview -> {dry}")
        return 0

    import requests

    if args.env.exists():
        from dotenv import load_dotenv

        load_dotenv(args.env)
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not key:
        raise SystemExit("SUPABASE_SERVICE_ROLE_KEY must be set (env or --env)")
    origin = runtime_api_origin()
    session = requests.Session()
    uploaded = skipped = 0
    for local, obj, ctype in plan:
        if object_exists(session, origin, obj):
            skipped += 1
            continue
        upload_object(session, origin, key, local, obj, ctype)
        uploaded += 1
    text = json.dumps(manifest, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    MANIFEST_PATH.write_text(text)
    WEB_MANIFEST_PATH.write_text(text)
    print(f"uploaded {uploaded}, already present {skipped}; wrote {MANIFEST_PATH} and {WEB_MANIFEST_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
