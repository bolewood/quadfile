"""Private acquisition snapshot shared by the isolated poll and its watchdog."""
from datetime import datetime


def checked_reviews(feed, now):
    stamp = datetime.fromisoformat(feed["checked_at"])
    if stamp.tzinfo is None or not 0 <= now - stamp.timestamp() <= 1800:
        raise ValueError("stale acquisition check")
    if set(feed) not in ({"checked_at", "documents", "held"}, {"checked_at", "documents", "held", "reviews"}):
        raise ValueError("unknown acquisition snapshot")
    docs, held = feed["documents"], feed["held"]
    # Old exporters included operational failures in held. Only a positive
    # classification can turn an entry into a non-failing review.
    reviews = feed.get("reviews", [])
    for ids in (held, reviews):
        if (not isinstance(ids, list) or any(type(i) is not int or i <= 0 for i in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError("invalid acquisition IDs")
    if (not isinstance(docs, list) or len(docs) + len(held) > 100
            or not set(reviews).issubset(held)):
        raise ValueError("invalid acquisition snapshot")
    if any(not isinstance(row, dict) or not row.get("document_id") for row in docs):
        raise ValueError("invalid acquisition document")
    if "reviews" in feed:
        eligible = [row["event_id"] for row in docs]
        if (any(type(i) is not int or i <= 0 for i in eligible)
                or len(set(eligible + held)) != len(eligible + held)):
            raise ValueError("invalid eligible event")
    return sorted(reviews)
