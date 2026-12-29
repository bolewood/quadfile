"""Read-only comparison for an operator reviewing a replacement. Never clears a hold."""
from hashlib import sha256


def check_replacement(hold, document, source, *, rights_confirmed, suppression_clear,
                      url, provenance, body, parts=()):
    """Use fresh evidence for this review only. No network, storage or approval."""
    if rights_confirmed is not True or suppression_clear is not True:
        raise ValueError("rights or suppression unresolved")
    if (hold["reason"] != "different_bytes" or not hold["prior_artifact_id"]
            or document["participation_status"] not in ("published", "verified_partial")
            or any(document[k] is not None for k in ("removed_at", "source_gone_at", "data_quality_flag",
                                                       "sub_institutional"))
            or document["detected_year"] not in (None, hold["cds_year"])
            or hold["cds_year"] == "unknown"
            or (document["school_id"], document["cds_year"]) != (hold["school_id"], hold["cds_year"])
            or not (document["id"] == source["document_id"] == hold["document_id"])
            or source["kind"] != "source" or source["id"] != hold["prior_artifact_id"]
            or not hold["prior_sha256"]
            or not (source["sha256"] == document["source_sha256"] == hold["prior_sha256"])):
        raise ValueError("incumbent changed or unavailable")
    if (url != hold["source_url"] or provenance != hold["source_provenance"]
            or not body or sha256(body).hexdigest() != hold["incoming_sha256"]):
        raise ValueError("candidate missing or changed")
    package = hold["notes"].get("source_package")
    expected = [] if package is None else [p["sha256"] for p in package["parts"]]
    if (package is not None and not expected) or [sha256(b).hexdigest() for b in parts] != expected:
        raise ValueError("original sections missing or changed")
