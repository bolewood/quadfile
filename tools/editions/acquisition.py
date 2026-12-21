"""Protected acquisition side only. No exchange access. Read the existing archive once per cycle."""
import hashlib
import json
import os
import re
import subprocess
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

from tools.ops.pipeline_watchdog import NoRedirect, PROJECT_ORIGIN, read


def store(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
        tmp.write(data)
        tmp.flush()
        os.chmod(tmp.name, 0o640)
        staging = path.with_suffix(".next")
        staging.unlink(missing_ok=True)
        staging.hardlink_to(tmp.name)
        staging.replace(path)


def original(key):
    # Never send the database credential to storage or follow a supplied URL.
    request = urllib.request.Request(f"{PROJECT_ORIGIN}/storage/v1/object/public/sources/{key}",
                                     headers={"User-Agent": "quadfile-pipeline/acquisition"})
    with urllib.request.build_opener(NoRedirect).open(request, timeout=25) as response:
        data = response.read(64 * 1024 * 1024 + 1)
    if not 0 < len(data) <= 64 * 1024 * 1024:
        raise ValueError("source length")
    return data


class Review(Exception):
    """A known eligibility or permissions hold, never an operational exception."""


def candidate(event, policy, get):
    doc, sha = event["document_id"], event["source_sha256"]
    if str(UUID(doc)) != doc or not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("invalid archive identity")
    if event["event_type"] not in ("inserted", "refreshed"):
        raise ValueError("unknown event")
    if sha in policy["digests"]:
        return
    fields = ("school_id,school_name,cds_year,detected_year,source_provenance,source_sha256,"
              "source_url,participation_status,sub_institutional,removed_at,source_gone_at,data_quality_flag")
    row, = get("cds_documents", f"select={fields}&id=eq.{doc}")
    if not re.fullmatch("[0-9a-f]{64}", row["source_sha256"]):
        raise ValueError("invalid document digest")
    if row["source_sha256"] != sha:
        return  # superseded event
    school, year = row["school_id"], row["cds_year"]
    url = urlsplit(row["source_url"] or "")
    if (event["school_id"] != school or event["cds_year"] != year or not url.hostname
            or not re.fullmatch(r"[a-z0-9-]+", school) or not re.fullmatch(r"20[0-9]{2}-[0-9]{2}|unknown", year)):
        raise ValueError("invalid filing identity")
    if (year == "unknown" or row["participation_status"] != "published" or row["source_provenance"] != "school_direct"
            or url.scheme != "https" or url.netloc not in policy["origins"].get(school, [])
            or row["detected_year"] not in (None, year)
            or any(row[k] for k in ("sub_institutional", "removed_at", "source_gone_at", "data_quality_flag"))
            or doc in policy["holds"] or sha in policy["holds"]):
        raise Review
    prior = policy["revisions"].get(doc, {}).get(sha)
    if (event["event_type"] != "inserted" or doc in policy["ids"]
            or [school, year] in policy["filings"]):
        if not prior:
            raise Review
    artifact, = get("cds_artifacts", f"select=storage_path,sha256&document_id=eq.{doc}"
                    "&kind=eq.source&order=created_at.desc,id.desc&limit=1")
    stem = f"{school}/{year}/{sha}."
    key = stem + "pdf"
    if artifact["sha256"] != sha:
        raise ValueError("artifact mismatch")
    if artifact["storage_path"] != key:
        if artifact["storage_path"] in {stem + ext for ext in ("xlsx", "xls", "xlsm", "docx", "html")}:
            raise Review
        raise ValueError("unverified source path")
    return dict(row, document_id=doc, event_id=event["id"], canonical_year=year, source_format="pdf",
                artifact_sha256=sha, storage_path=key,
                previous_result_sha256=prior, substantive_change=bool(prior))


def export(root, policy, get=read, fetch=original):
    stamp = datetime.now(timezone.utc).isoformat()
    events = get("cds_publish_events", "select=id,school_id,document_id,cds_year,event_type,source_sha256"
                 f"&source_provenance=eq.school_direct&occurred_at=gte.{policy['since']}&order=id&limit=101")
    if not isinstance(events, list) or len(events) > 100:
        raise ValueError("refresh archive baseline")
    documents, held, reviews = [], [], []
    for event in events:
        if type(event["id"]) is not int or event["id"] <= 0:
            raise ValueError("invalid event ID")
        try:
            row = candidate(event, policy, get)
            if row is None:
                continue
            sha = row["source_sha256"]
            path = root / "sources" / sha
            if not path.exists():
                data = fetch(row["storage_path"])
                if hashlib.sha256(data).hexdigest() != sha or not data.startswith(b"%PDF-"):
                    raise ValueError("archive mismatch")
                info = subprocess.check_output(["/usr/bin/pdfinfo", "-"], input=data,
                                               stderr=subprocess.DEVNULL, timeout=10, env={"LC_ALL": "C"})
                if re.search(rb"(?m)^Encrypted:\s+yes\b", info):
                    raise Review
                if not re.search(rb"(?m)^Encrypted:\s+no$", info):
                    raise ValueError("check document permissions")
                store(path, data)
            documents.append(dict(row, private_processing=True))
        except Review:
            reviews.append(event["id"])
            held.append(event["id"])
        except (ValueError, subprocess.SubprocessError, OSError):
            held.append(event["id"])
    # Keep held inclusive for installed older polls. Only explicit reviews
    # may be subtracted from that set by an updated poll.
    feed = dict(checked_at=stamp, documents=documents, held=held, reviews=reviews)
    store(root / "current.json", json.dumps(feed).encode())


if __name__ == "__main__":
    export(Path("/run/quadfile-acquisition"), json.loads(Path("/etc/quadfile-acquisition.json").read_bytes()))
