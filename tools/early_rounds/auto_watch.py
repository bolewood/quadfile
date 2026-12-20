"""Zero-shell early-rounds announcement watcher and PR publisher (PRD 042).

Replaces unattended shell agents with a deterministic Python pipeline:
  1. Poll tracked RSS/HTML sources via ``tools.early_rounds.watch`` plus bounded
     OpenRouter web search (``plugins: [{"id": "web"}]``) on priority schools.
  2. Freshly fetch each candidate URL via ``http_fetch``, extract structured
     ``dec_2026`` JSON updates via OpenRouter (no shell tools), sanitize fields
     deterministically, and validate against ``tools.early_rounds.validate``.
  3. On non-dry runs with verified updates, maintain a single open
     ``early-rounds/update-*`` PR via ephemeral ``GIT_ASKPASS`` and GitHub REST,
     run ``tools.early_rounds.fact_check`` from ``origin/main``, post its comment
     to the PR, and send a Discord webhook alert (manual merge only).

Standard library + local ``tools.early_rounds`` modules only. Never prints secret
tokens.

    python3 tools/early_rounds/auto_watch.py --dry-run --school duke
"""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable, Mapping, Optional, Sequence
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.early_rounds import fact_check, validate, watch  # noqa: E402

DEFAULT_EXTRACT_MODEL = "google/gemini-3.8-flash"
DEFAULT_REPO_SLUG = "bolewood/quadfile"
DEFAULT_MAX_CALLS = 35
DEFAULT_MAX_USD = 0.60
DEFAULT_MAX_EXTRACTIONS = 15
WEB_SEARCH_BATCH_SIZE = 4
WEB_SEARCH_MAX_BATCHES = 12
WEB_SEARCH_MAX_RESULTS = 8
SCHEDULE_LOOKAHEAD_DAYS = 4
USER_AGENT = "QuadfileEarlyWatcher/2.0 (+https://www.quadfile.org/early-index)"

DEC_2026_KEYS = (
    "status",
    "scheduled_or_released",
    "released_date",
    "plan_round",
    "applications",
    "admitted",
    "calculated_rate",
    "published_rate",
    "footnote",
    "source_name",
    "source_type",
    "source_url",
    "last_checked",
)
VALID_STATUSES = frozenset({"Released", "Partial", "Pending", "Not announced"})
VALID_SOURCE_TYPES = frozenset({"Newsroom", "Admissions office", "Student paper"})

MAJOR_SCHOOL_IDS = frozenset({
    "harvard", "yale", "princeton", "mit", "stanford", "columbia", "upenn",
    "brown", "cornell", "dartmouth", "duke", "northwestern", "uchicago",
    "johns-hopkins", "rice", "vanderbilt", "university-of-notre-dame",
    "washington-university-in-st-louis", "emory", "georgetown", "uva",
    "umich", "unc", "usc", "tufts", "boston-college", "boston-university",
    "nyu", "wake-forest", "northeastern", "tulane-university",
    "williams-college", "amherst", "bowdoin", "middlebury-college",
    "wellesley-college", "wesleyan-university", "pomona-college",
    "swarthmore", "barnard", "davidson-college", "colgate-university",
    "university-of-richmond",
})

MONTH_MAP = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}
SCHEDULE_DATE_RE = re.compile(
    r"\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|"
    r"Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
    r"\.?\s+(\d{1,2})(?:,\s*(\d{4}))?\b",
    re.I,
)
RATE_FRACTION_RE = re.compile(r"^\d+(\.\d+)?$")


class WatcherOpenRouterClient(fact_check.OpenRouterClient):
    """Extends OpenRouterClient with web-grounded discovery and extraction calls."""

    def chat_online(
        self,
        model: str,
        messages: list[dict[str, str]],
        label: str,
        *,
        max_results: int = WEB_SEARCH_MAX_RESULTS,
        max_tokens: int = 3000,
    ) -> dict[str, Any]:
        payload = {
            "model": model,
            "messages": messages,
            "plugins": [{"id": "web", "max_results": max_results}],
            "temperature": 0,
            "max_tokens": max_tokens,
            "reasoning": {"effort": "low"},
            "usage": {"include": True},
        }
        return self._finish_chat(self._post(fact_check.CHAT_COMPLETIONS_URL, payload, label, model), label, model)

    def chat_json(
        self,
        model: str,
        messages: list[dict[str, str]],
        label: str,
        *,
        max_tokens: int = 2500,
    ) -> dict[str, Any]:
        payload = {
            "model": model,
            "messages": messages,
            "temperature": 0,
            "max_tokens": max_tokens,
            "reasoning": {"effort": "low"},
            "response_format": {"type": "json_object"},
            "usage": {"include": True},
        }
        return self._finish_chat(self._post(fact_check.CHAT_COMPLETIONS_URL, payload, label, model), label, model)

    @staticmethod
    def _finish_chat(data: dict[str, Any], label: str, model: str) -> dict[str, Any]:
        choices = data.get("choices")
        first = choices[0] if isinstance(choices, list) and choices else {}
        content = ((first or {}).get("message") or {}).get("content")
        if not isinstance(content, str) or not content.strip():
            reason = (first or {}).get("finish_reason", "unknown")
            raise fact_check.OpenRouterError(
                f"OpenRouter chat on {label}: empty message content (finish_reason={reason})",
                status=200,
            )
        cost = (data.get("usage") or {}).get("cost")
        return {
            "text": content,
            "model": data.get("model") or model,
            "usd": float(cost) if isinstance(cost, (int, float)) else None,
        }


def parse_json_object(text: str) -> Optional[dict[str, Any]]:
    """Defensively extract the outermost JSON object from LLM text."""
    cleaned = re.sub(r"```(?:json)?", "", text or "", flags=re.I)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        parsed = json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def parse_schedule_date(text: Optional[str], *, default_year: int = 2026) -> Optional[dt.date]:
    if not text:
        return None
    match = SCHEDULE_DATE_RE.search(text)
    if not match:
        return None
    month = MONTH_MAP.get(match.group(1).lower().rstrip("."))
    if not month:
        return None
    day = int(match.group(2))
    year = int(match.group(3)) if match.group(3) else default_year
    try:
        return dt.date(year, month, day)
    except ValueError:
        return None


def needs_watch(school: Mapping[str, Any]) -> bool:
    """True while a school still needs early-round figures (Pending, Partial, or Released without full counts/rate)."""
    dec26 = school.get("dec_2026") or {}
    status = dec26.get("status")
    if status in ("Pending", "Partial"):
        return True
    if status == "Released":
        has_full_counts = dec26.get("applications") is not None and dec26.get("admitted") is not None
        has_rate = dec26.get("published_rate") is not None
        return not (has_full_counts or has_rate)
    return False


def priority_schools(
    schools: Sequence[dict[str, Any]],
    fetch_error_ids: set[str],
    today: dt.date,
) -> list[dict[str, Any]]:
    """Select schools still needing figures that are due soon, errored in RSS watch, or major peers."""
    horizon = today + dt.timedelta(days=SCHEDULE_LOOKAHEAD_DAYS)
    due_soon: list[dict[str, Any]] = []
    other_priority: list[dict[str, Any]] = []

    for school in schools:
        if not needs_watch(school):
            continue
        dec26 = school.get("dec_2026") or {}
        sid = school["school_id"]
        sched_date = parse_schedule_date(dec26.get("scheduled_or_released"), default_year=today.year)
        if sched_date is not None and sched_date <= horizon:
            due_soon.append(school)
        elif sid in fetch_error_ids or sid in MAJOR_SCHOOL_IDS:
            other_priority.append(school)

    return due_soon + other_priority


def filter_candidates(
    raw_candidates: Sequence[dict[str, str]],
    schools_by_id: Mapping[str, dict[str, Any]],
) -> list[dict[str, str]]:
    """Enforce https://, primary-source domains, known schools, and deduplication."""
    seen: set[tuple[str, str]] = set()
    kept: list[dict[str, str]] = []
    for item in raw_candidates:
        sid = (item.get("school_id") or "").strip()
        url = (item.get("url") or "").strip()
        school = schools_by_id.get(sid)
        if not school or not url.startswith("https://"):
            continue
        parsed = urlparse(url)
        if not parsed.hostname or validate.banned_domain(url) is not None:
            continue
        existing = {
            (school.get("dec_2025") or {}).get("source_url"),
            (school.get("dec_2026") or {}).get("source_url"),
        }
        if url in existing:
            continue
        key = (sid, url)
        if key in seen:
            continue
        seen.add(key)
        kept.append({
            "school_id": sid,
            "url": url,
            "kind": (item.get("kind") or "candidate").strip(),
            "note": (item.get("note") or "").strip(),
        })
    return kept


def _clean_text(val: Any) -> Optional[str]:
    if not isinstance(val, str):
        return None
    cleaned = val.replace("—", "; ").replace("--", "; ").strip()
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned or None


def _clean_int(val: Any) -> Optional[int]:
    if isinstance(val, bool):
        return None
    if isinstance(val, int) and val >= 1:
        return val
    return None


def _clean_rate(val: Any) -> Optional[float]:
    if isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        fval = float(val)
        return round(fval, 6) if 0.0 < fval <= 1.0 else None
    return None


def _infer_source_type(school: dict[str, Any], url: str, proposed_type: Any) -> str:
    if isinstance(proposed_type, str) and proposed_type in VALID_SOURCE_TYPES:
        return proposed_type
    host = (urlparse(url).hostname or "").lower()
    paper_host = (urlparse((school.get("watcher") or {}).get("student_paper_url") or "").hostname or "").lower()
    if paper_host and (host == paper_host or host.lstrip("www.") == paper_host.lstrip("www.")):
        return "Student paper"
    if "news" in host:
        return "Newsroom"
    return "Admissions office"


def _note_numbers(record: Mapping[str, Any]) -> set[Decimal]:
    # Estimates can live only in the note. Ignore grouping, trailing zeros and word order.
    numbers = re.findall(r"\d+(?:[ ,]\d{3}\b)*(?:\.\d+)?", record.get("footnote") or "")
    return {Decimal(n.replace(",", "").replace(" ", "")) for n in numbers}


def _material_change(current: Mapping[str, Any], proposed: Mapping[str, Any]) -> bool:
    """Propose new evidence or a better citation, never just new copy."""
    fields = ("status", "plan_round", "released_date", "applications", "admitted", "published_rate")
    if any(current.get(k) != proposed.get(k) for k in fields):
        return True
    # Until release, the schedule itself carries information (including time and "by").
    if (not proposed.get("released_date")
            and current.get("scheduled_or_released") != proposed.get("scheduled_or_released")):
        return True

    official = ("Admissions office", "Newsroom")
    if current.get("source_type") in official and proposed.get("source_type") not in official:
        return False
    if (current.get("source_type") == "Student paper" and proposed.get("source_type") in official
            and proposed.get("source_url") != current.get("source_url")):
        return True
    known = _note_numbers(current) | {current.get("applications"), current.get("admitted")}
    return bool(_note_numbers(proposed) - known)


def sanitize_dec_2026(
    school: dict[str, Any],
    proposed: Mapping[str, Any],
    *,
    resolved_url: str,
    today: dt.date,
) -> Optional[dict[str, Any]]:
    """Deterministically normalize an LLM-proposed dec_2026 object against schema rules."""
    status = proposed.get("status")
    if status not in VALID_STATUSES:
        return None

    cur = copy.deepcopy(school.get("dec_2026") or {})
    if cur.get("status") == "Released" and status == "Pending":
        return None
    out: dict[str, Any] = {k: cur.get(k) for k in DEC_2026_KEYS}
    out["status"] = status
    out["last_checked"] = today.isoformat()

    for key in ("scheduled_or_released", "plan_round", "footnote", "source_name"):
        if key in proposed:
            out[key] = _clean_text(proposed.get(key))

    rel_date = _clean_text(proposed.get("released_date")) if "released_date" in proposed else out.get("released_date")
    if rel_date and validate.date_errors("released_date", rel_date):
        rel_date = None
    out["released_date"] = rel_date

    if status == "Pending":
        out["released_date"] = None
        out["applications"] = None
        out["admitted"] = None
        out["calculated_rate"] = None
        out["published_rate"] = None
        out["source_name"] = None
        out["source_type"] = None
        out["source_url"] = None
    else:
        if not resolved_url.startswith("https://") or validate.banned_domain(resolved_url) is not None:
            return None
        apps = _clean_int(proposed.get("applications")) if "applications" in proposed else out.get("applications")
        adm = _clean_int(proposed.get("admitted")) if "admitted" in proposed else out.get("admitted")
        out["applications"] = apps
        out["admitted"] = adm
        if apps and adm and adm <= apps:
            out["calculated_rate"] = round(adm / apps, 6)
        else:
            out["calculated_rate"] = None
        pub = _clean_rate(proposed.get("published_rate")) if "published_rate" in proposed else out.get("published_rate")
        out["published_rate"] = pub
        out["source_url"] = resolved_url
        out["source_type"] = _infer_source_type(school, resolved_url, proposed.get("source_type"))
        if not out.get("source_name"):
            out["source_name"] = urlparse(resolved_url).hostname or school.get("display_name")

    return out if _material_change(cur, out) else None


def discover_candidates(
    *,
    store: dict[str, Any],
    selected_schools: Sequence[dict[str, Any]],
    out_dir: Path,
    today: dt.date,
    client: WatcherOpenRouterClient,
    model: str,
    fetch_fn: watch.Fetcher = watch.http_fetch,
    explicit_filter: bool = False,
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    """Run RSS/HTML watch.py plus OpenRouter web search over priority schools."""
    schools_by_id = {s["school_id"]: s for s in store["schools"]}
    watch_report = watch.run(list(selected_schools), fetch_fn, today, delay_seconds=0.5)
    out_dir.mkdir(parents=True, exist_ok=True)
    candidates_path = out_dir / f"candidates-{today.isoformat()}.json"
    candidates_path.write_text(json.dumps(watch_report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    raw_candidates: list[dict[str, str]] = []
    for entry in watch_report.get("results", []):
        sid = entry["school_id"]
        school_obj = schools_by_id.get(sid)
        if not school_obj or not needs_watch(school_obj):
            continue
        for src in entry.get("sources", []):
            for cand in src.get("candidates", []):
                url = cand.get("url") or ""
                if url:
                    raw_candidates.append({
                        "school_id": sid,
                        "url": url,
                        "kind": "rss_watch",
                        "note": cand.get("title") or "",
                    })

    fetch_error_ids = {item["school_id"] for item in watch_report.get("fetch_errors", [])}
    search_pool = (
        [s for s in selected_schools if needs_watch(s)]
        if explicit_filter
        else priority_schools(selected_schools, fetch_error_ids, today)
    )

    batches = [
        search_pool[i : i + WEB_SEARCH_BATCH_SIZE]
        for i in range(0, len(search_pool), WEB_SEARCH_BATCH_SIZE)
    ][:WEB_SEARCH_MAX_BATCHES]

    web_searches = 0
    for idx, batch in enumerate(batches, start=1):
        school_hints = [
            {
                "school_id": s["school_id"],
                "official_name": s["official_name"],
                "early_plan": s["early_plan_label"],
                "current_dec_2026_status": s["dec_2026"]["status"],
                "current_schedule": s["dec_2026"].get("scheduled_or_released"),
                "newsroom_url": s["watcher"].get("newsroom_url"),
                "student_paper_url": s["watcher"].get("student_paper_url"),
            }
            for s in batch
        ]
        sys_msg = (
            "Search the web for newly published Class of 2031 (December 2026) early admission "
            "releases, official qualitative pool/delay notices, or newly announced exact December 2026 "
            "decision release dates for the listed colleges.\n"
            "STRICT PRIMARY SOURCE RULE: Return ONLY official .edu pages or named campus student "
            "newspapers. Never include college aggregators, consultants, College Confidential, Reddit, "
            "or Twitter/X links.\n"
            'Return JSON only: {"candidates": [{"school_id": "<id>", "url": "https://...", '
            '"kind": "release|partial|withholding|schedule", "note": "<1 sentence why it is new>"}]}. '
            'Return {"candidates": []} if none have a new primary-source Class of 2031 update.'
        )
        user_msg = json.dumps({"today": today.isoformat(), "schools": school_hints}, ensure_ascii=False)
        try:
            res = client.chat_online(model, [{"role": "system", "content": sys_msg}, {"role": "user", "content": user_msg}], f"web-batch-{idx}")
            web_searches += 1
            parsed = parse_json_object(res["text"]) or {}
            for item in parsed.get("candidates") or []:
                if isinstance(item, dict):
                    raw_candidates.append({
                        "school_id": str(item.get("school_id") or ""),
                        "url": str(item.get("url") or ""),
                        "kind": f"web_{item.get('kind') or 'candidate'}",
                        "note": str(item.get("note") or ""),
                    })
        except fact_check.BudgetExceededError:
            break
        except Exception:
            # Keep discovery resilient; errors are visible via watch_report / budget.
            continue

    filtered = filter_candidates(raw_candidates, schools_by_id)
    meta = {
        "candidates_file": str(candidates_path),
        "schools_polled": watch_report.get("schools_checked", 0),
        "watch_fetch_errors": len(watch_report.get("fetch_errors", [])),
        "web_search_batches": web_searches,
        "raw_candidates": len(raw_candidates),
        "filtered_candidates": len(filtered),
    }
    return filtered, meta


def extract_updates(
    *,
    store: dict[str, Any],
    candidates: Sequence[dict[str, str]],
    today: dt.date,
    client: WatcherOpenRouterClient,
    model: str,
    max_extractions: int = DEFAULT_MAX_EXTRACTIONS,
    fetch_fn: watch.Fetcher = watch.http_fetch,
) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """Freshly fetch each candidate page, extract JSON updates, and validate against store."""
    schools_by_id = {s["school_id"]: s for s in store["schools"]}
    accepted: dict[str, dict[str, Any]] = {}
    audit_log: list[dict[str, Any]] = []

    for cand in list(candidates)[:max_extractions]:
        sid = cand["school_id"]
        url = cand["url"]
        if sid in accepted:
            continue
        school = schools_by_id.get(sid)
        if not school:
            continue

        fetch_res = fetch_fn(url)
        if fetch_res.error or fetch_res.status >= 400 or fetch_res.status == 0:
            audit_log.append({"school_id": sid, "url": url, "outcome": "fetch_error", "detail": fetch_res.error or f"HTTP {fetch_res.status}"})
            continue
        resolved_url = (fetch_res.url or url).strip()
        if not resolved_url.startswith("https://") or validate.banned_domain(resolved_url) is not None:
            audit_log.append({"school_id": sid, "url": url, "outcome": "rejected_url", "detail": resolved_url})
            continue

        title, article_text = fact_check.extract_document_text(fetch_res)
        lowered = article_text.lower()
        if len(article_text) < fact_check.MIN_ARTICLE_CHARS or ("2031" not in lowered and "early" not in lowered):
            audit_log.append({"school_id": sid, "url": resolved_url, "outcome": "skipped_irrelevant", "chars": len(article_text)})
            continue

        sys_prompt = (
            "You extract structured Class of 2031 (December 2026) early admissions updates for Quadfile.\n"
            "Rules:\n"
            "1. Only qualify articles about the exact school's Class of 2031 (December 2026) early round release, "
            "official qualitative/withholding notice, or newly confirmed exact December 2026 release date.\n"
            "2. Never fabricate numbers or extrapolate counts. Use status='Partial' when only a subset "
            "(e.g. in-state only or admit-count-only without applicant count) is reported.\n"
            "3. Follow VOICE.md: plain factual prose, no internal asides, NO em dashes, never write 'early decision' "
            "on an early-action-only school, and never write the word 'approximate' unless Class of 2031 figures "
            "themselves are approximate.\n"
            "4. When released counts/rate are reported, include one concise directional YoY trend sentence in "
            "dec_2026.footnote from the article or a like-for-like dec_2025 comparison (skip if plan changed or "
            "pools are not like-for-like).\n"
            "5. If status='Pending' (schedule update only), keep counts/source_* null and format "
            "scheduled_or_released as e.g. 'Dec 15, 2026 (scheduled)', 'By Dec 15, 2026 (scheduled)', or "
            "'Mid-December 2026 (scheduled)'.\n"
            'Answer with JSON only: {"qualifies": true|false, "skip_reason": "<if false>", '
            '"trend_summary": "<short trend phrase or empty>", '
            '"dec_2026": {"status": "Released|Partial|Pending|Not announced", "scheduled_or_released": str|null, '
            '"released_date": "YYYY-MM-DD"|null, "plan_round": str|null, "applications": int|null, '
            '"admitted": int|null, "calculated_rate": float|null, "published_rate": float|null, '
            '"footnote": str|null, "source_name": str|null, '
            '"source_type": "Newsroom|Admissions office|Student paper"|null, '
            '"source_url": str|null, "last_checked": "YYYY-MM-DD"} | null}'
        )
        user_payload = {
            "today": today.isoformat(),
            "school": {
                "school_id": sid,
                "display_name": school["display_name"],
                "official_name": school["official_name"],
                "route_kind": school["route_kind"],
                "early_plan_label": school["early_plan_label"],
                "plan_change_2026_27": school.get("plan_change_2026_27"),
                "dec_2025": school["dec_2025"],
                "current_dec_2026": school["dec_2026"],
            },
            "fetched_url": resolved_url,
            "fetched_title": title,
            "fetched_article_text": article_text,
        }
        try:
            res = client.chat_json(
                model,
                [{"role": "system", "content": sys_prompt}, {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)}],
                f"extract:{sid}",
            )
        except fact_check.BudgetExceededError:
            audit_log.append({"school_id": sid, "url": resolved_url, "outcome": "budget_exceeded"})
            break
        except Exception as exc:
            audit_log.append({"school_id": sid, "url": resolved_url, "outcome": "llm_error", "detail": str(exc)[:200]})
            continue

        parsed = parse_json_object(res["text"])
        if not parsed or not parsed.get("qualifies") or not isinstance(parsed.get("dec_2026"), dict):
            audit_log.append({
                "school_id": sid,
                "url": resolved_url,
                "outcome": "not_qualified",
                "reason": (parsed or {}).get("skip_reason") or "LLM declined update",
            })
            continue

        sanitized = sanitize_dec_2026(school, parsed["dec_2026"], resolved_url=resolved_url, today=today)
        if sanitized is None:
            audit_log.append({"school_id": sid, "url": resolved_url, "outcome": "no_effective_change"})
            continue

        trial_store = copy.deepcopy(store)
        trial_store["last_verified"] = today.isoformat()
        for entry in trial_store["schools"]:
            if entry["school_id"] == sid:
                entry["dec_2026"] = sanitized
                break
        errs = validate.validate(trial_store)
        if errs:
            audit_log.append({"school_id": sid, "url": resolved_url, "outcome": "validation_rejected", "errors": errs})
            continue

        accepted[sid] = {
            "school_id": sid,
            "display_name": school["display_name"],
            "official_name": school["official_name"],
            "dec_2026": sanitized,
            "trend_summary": _clean_text(parsed.get("trend_summary")) or "",
        }
        audit_log.append({"school_id": sid, "url": resolved_url, "outcome": "accepted", "status": sanitized["status"]})

    return accepted, audit_log


def github_request(
    method: str,
    path: str,
    gh_token: str,
    payload: Optional[dict[str, Any]] = None,
) -> Any:
    """Call GitHub REST API v3 using pure stdlib urllib."""
    url = f"https://api.github.com{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {gh_token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": USER_AGENT,
            **({"Content-Type": "application/json"} if data is not None else {}),
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        raise RuntimeError(f"GitHub API {method} {path} failed HTTP {exc.code}: {body[:300]}") from exc


def send_discord_webhook(webhook_url: str, content: str) -> None:
    if not webhook_url:
        return
    req = urllib.request.Request(
        webhook_url.strip(),
        data=json.dumps({"content": content[:1900]}).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        if resp.status not in (200, 204):
            raise RuntimeError(f"Discord webhook returned HTTP {resp.status}")


def _git_auth_env(gh_token: str, tmp_dir: Path) -> dict[str, str]:
    askpass = tmp_dir / "git-askpass.sh"
    askpass.write_text(
        "#!/bin/sh\n"
        "case \"$1\" in\n"
        "  *Username*) printf '%s\\n' 'x-access-token' ;;\n"
        "  *) printf '%s\\n' \"$QUADFILE_WATCHER_GIT_TOKEN\" ;;\n"
        "esac\n",
        encoding="utf-8",
    )
    os.chmod(askpass, 0o700)
    env = dict(os.environ)
    env["GIT_ASKPASS"] = str(askpass)
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["QUADFILE_WATCHER_GIT_TOKEN"] = gh_token
    return env


def _git_run(repo: Path, args: Sequence[str], *, env: Optional[Mapping[str, str]] = None) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        text=True,
        env=dict(env) if env is not None else None,
    )
    return proc.stdout.strip()


def render_pr_body(
    changed_entries: Sequence[dict[str, Any]],
    *,
    validation_summary: str,
    pytest_summary: str,
) -> str:
    lines = [
        "## Class of 2031 Early Round Update",
        "",
        "| School | Status | Plan / Date | Figures | Footnote | Primary Source |",
        "|---|---|---|---|---|---|",
    ]
    for item in changed_entries:
        d = item["dec_2026"]
        apps, adm = d.get("applications"), d.get("admitted")
        rate = d.get("calculated_rate") or d.get("published_rate")
        if apps and adm:
            figs = f"{adm:,} admitted of {apps:,} ({(adm / apps) * 100:.1f}%)"
        elif adm:
            figs = f"{adm:,} admitted (applicant count unreleased)"
        elif rate is not None:
            figs = f"{rate * 100:.1f}% published rate"
        else:
            figs = "n/a"
        foot = (d.get("footnote") or "n/a").replace("|", "\\|")
        src = f"[{d.get('source_name') or 'Source'}]({d['source_url']})" if d.get("source_url") else "Pending schedule"
        plan_date = f"{d.get('plan_round') or 'Early'} ({d.get('scheduled_or_released') or d.get('released_date') or 'updated'})"
        lines.append(f"| {item['official_name']} | {d['status']} | {plan_date} | {figs} | {foot} | {src} |")

    lines.extend([
        "",
        "### Automated Validation",
        "```text",
        validation_summary,
        pytest_summary,
        "```",
    ])
    return "\n".join(lines) + "\n"


def _pr_title(names: Sequence[str], today: dt.date) -> str:
    short = ", ".join(names[:4]) + (f" +{len(names) - 4}" if len(names) > 4 else "")
    return f"Early rounds update: {short} ({today.strftime('%b %-d, %Y')})"


def publish_updates(
    *,
    repo: Path,
    repo_slug: str,
    out_dir: Path,
    updates: Mapping[str, dict[str, Any]],
    today: dt.date,
    gh_token: str,
    openrouter_key: str,
    discord_webhook: str = "",
    github_fn: Callable[[str, str, str, Optional[dict[str, Any]]], Any] = github_request,
    fact_check_fn: Callable[..., dict[str, Any]] = fact_check.run_fact_check,
    discord_fn: Callable[[str, str], None] = send_discord_webhook,
) -> dict[str, Any]:
    """Commit updates to a single watcher PR branch, verify with fact_check, and notify."""
    open_prs = github_fn("GET", f"/repos/{repo_slug}/pulls?state=open&per_page=50", gh_token, None) or []
    existing_pr = next(
        (pr for pr in open_prs if ((pr.get("head") or {}).get("ref") or "").startswith("early-rounds/update-")),
        None,
    )

    with tempfile.TemporaryDirectory() as tmp:
        auth_env = _git_auth_env(gh_token, Path(tmp))
        _git_run(repo, ["fetch", "origin", "main"], env=auth_env)

        if existing_pr is not None:
            branch = existing_pr["head"]["ref"]
            _git_run(repo, ["fetch", "origin", branch], env=auth_env)
            _git_run(repo, ["checkout", "-B", branch, f"origin/{branch}"])
            _git_run(repo, ["merge", "--no-edit", "origin/main"])
        else:
            branch = f"early-rounds/update-{dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d-%H%M')}"
            _git_run(repo, ["checkout", "-B", branch, "origin/main"])

        main_store = json.loads(fact_check.git_show_text(repo, "origin/main", "data/early-rounds/schools.json"))
        branch_store_path = repo / "data" / "early-rounds" / "schools.json"
        branch_store = json.loads(branch_store_path.read_text(encoding="utf-8"))

        main_by_id = {s["school_id"]: s for s in main_store["schools"]}
        applied_ids: list[str] = []
        for s in branch_store["schools"]:
            sid = s["school_id"]
            if sid not in updates:
                continue
            # Extraction saw main. A previous run may already have proposed this fact.
            proposed = updates[sid]["dec_2026"]
            if _material_change(s["dec_2026"], proposed):
                s["dec_2026"] = proposed
                applied_ids.append(sid)

        if not applied_ids:
            _git_run(repo, ["checkout", "-f", "main"])
            return {"published": False, "reason": "no_applicable_updates"}

        branch_store["last_verified"] = today.isoformat()
        # Check full set of schools changed relative to origin/main for the PR table/title.
        all_changed_entries: list[dict[str, Any]] = []
        for s in branch_store["schools"]:
            sid = s["school_id"]
            if s["dec_2026"] != (main_by_id.get(sid) or {}).get("dec_2026"):
                all_changed_entries.append({
                    "school_id": sid,
                    "display_name": s["display_name"],
                    "official_name": s["official_name"],
                    "dec_2026": s["dec_2026"],
                })

        branch_store_path.write_text(json.dumps(branch_store, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

        check_env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
        val_proc = subprocess.run(
            [sys.executable, str(repo / "tools" / "early_rounds" / "validate.py"), "--sync"],
            cwd=str(repo),
            env=check_env,
            check=True,
            capture_output=True,
            text=True,
        )
        pytest_proc = subprocess.run(
            [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", str(repo / "tools" / "early_rounds"), "-q"],
            cwd=str(repo),
            env=check_env,
            check=True,
            capture_output=True,
            text=True,
        )

        status_proc = subprocess.run(
            ["git", "-C", str(repo), "status", "--porcelain"],
            check=True,
            capture_output=True,
            text=True,
        )
        dirty_files = {
            line.split()[-1]
            for line in status_proc.stdout.splitlines()
            if line.strip()
        }
        if not dirty_files:
            _git_run(repo, ["checkout", "-f", "main"])
            return {"published": False, "reason": "git_tree_clean_after_sync"}
        unexpected = dirty_files - set(fact_check.ALLOWED_DIFF_FILES)
        if unexpected:
            raise RuntimeError(f"Refusing to commit unexpected files: {sorted(unexpected)}")

        _git_run(repo, ["add", "data/early-rounds/schools.json", "web/src/data/early-rounds.json"])
        short_names = ", ".join(updates[sid]["display_name"] for sid in applied_ids)
        _git_run(repo, [
            "-c", "user.name=Quadfile Early Watcher",
            "-c", "user.email=watcher@quadfile.org",
            "commit", "-m", f"Update Class of 2031 early round announcements ({short_names})",
        ])
        _git_run(repo, ["push", "-u", "origin", branch], env=auth_env)

        pr_body = render_pr_body(
            all_changed_entries,
            validation_summary=val_proc.stdout.strip(),
            pytest_summary=pytest_proc.stdout.strip().splitlines()[-1] if pytest_proc.stdout.strip() else "pytest ok",
        )
        (out_dir / "pr-body.md").write_text(pr_body, encoding="utf-8")
        pr_title = _pr_title([item["display_name"] for item in all_changed_entries], today)

        if existing_pr is not None:
            pr_num = existing_pr["number"]
            pr_resp = github_fn("PATCH", f"/repos/{repo_slug}/pulls/{pr_num}", gh_token, {"title": pr_title, "body": pr_body})
        else:
            pr_resp = github_fn(
                "POST",
                f"/repos/{repo_slug}/pulls",
                gh_token,
                {"title": pr_title, "head": branch, "base": "main", "body": pr_body},
            )
            pr_num = pr_resp["number"]
        pr_url = (pr_resp or existing_pr or {}).get("html_url") or f"https://github.com/{repo_slug}/pull/{pr_num}"

        # Reset working copy to trusted origin/main before running fact_check.
        _git_run(repo, ["fetch", "origin", branch], env=auth_env)
        _git_run(repo, ["checkout", "-f", "main"])
        _git_run(repo, ["reset", "--hard", "origin/main"])

    fc_report = fact_check_fn(
        repo=repo,
        base="origin/main",
        head=f"origin/{branch}",
        api_key=openrouter_key,
    )
    (out_dir / f"fact-check-pr{pr_num}.json").write_text(json.dumps(fc_report, indent=2) + "\n", encoding="utf-8")
    (out_dir / f"fact-check-pr{pr_num}.md").write_text(fc_report["markdown"], encoding="utf-8")

    github_fn("POST", f"/repos/{repo_slug}/issues/{pr_num}/comments", gh_token, {"body": fc_report["markdown"]})

    verb = "Updated" if existing_pr is not None else "New"
    discord_msg = (
        f"Quadfile Early Watcher PR activity (manual merge active):\n"
        f"{verb} #{pr_num}: {pr_title} | {fc_report['summary_line']} ({pr_url})"
    )
    discord_fn(discord_webhook, discord_msg)
    return {
        "published": True,
        "pr_number": pr_num,
        "pr_url": pr_url,
        "branch": branch,
        "fact_check_verdict": fc_report["overall_verdict"],
        "summary_line": fc_report["summary_line"],
    }


def run_watcher(
    *,
    repo: Path,
    out_dir: Path,
    openrouter_key: str,
    gh_token: str,
    discord_webhook: str = "",
    repo_slug: str = DEFAULT_REPO_SLUG,
    model: str = DEFAULT_EXTRACT_MODEL,
    max_calls: int = DEFAULT_MAX_CALLS,
    max_usd: float = DEFAULT_MAX_USD,
    max_extractions: int = DEFAULT_MAX_EXTRACTIONS,
    dry_run: bool = False,
    school_filter: Sequence[str] = (),
    today: Optional[dt.date] = None,
    fetch_fn: watch.Fetcher = watch.http_fetch,
    post_fn: fact_check.HttpPostFn = fact_check.default_http_post,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Execute the full zero-shell watcher cycle and write summary.json."""
    if not openrouter_key:
        raise RuntimeError("OPENROUTER_API_KEY is not set")
    if not dry_run and not gh_token:
        raise RuntimeError("GH_TOKEN is required for non-dry runs")

    today = today or dt.date.today()
    out_dir.mkdir(parents=True, exist_ok=True)
    store = watch.load_schools(repo / "data" / "early-rounds" / "schools.json")
    selected = watch.select_schools(store, list(school_filter))

    budget = fact_check.Budget(max_calls=max_calls, max_usd=max_usd)
    client = WatcherOpenRouterClient(openrouter_key, budget, post_fn=post_fn, sleep_fn=sleep_fn)

    candidates, discovery_meta = discover_candidates(
        store=store,
        selected_schools=selected,
        out_dir=out_dir,
        today=today,
        client=client,
        model=model,
        fetch_fn=fetch_fn,
        explicit_filter=bool(school_filter),
    )
    updates, extraction_log = extract_updates(
        store=store,
        candidates=candidates,
        today=today,
        client=client,
        model=model,
        max_extractions=max_extractions,
        fetch_fn=fetch_fn,
    )

    pub_result: dict[str, Any] = {"published": False, "reason": "dry_run" if dry_run else "no_updates"}
    if not dry_run and updates:
        pub_result = publish_updates(
            repo=repo,
            repo_slug=repo_slug,
            out_dir=out_dir,
            updates=updates,
            today=today,
            gh_token=gh_token,
            openrouter_key=openrouter_key,
            discord_webhook=discord_webhook,
        )

    summary = {
        "ran_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "today": today.isoformat(),
        "dry_run": dry_run,
        "model": model,
        "discovery": discovery_meta,
        "extraction_log": extraction_log,
        "accepted_updates": list(updates.keys()),
        "publish": pub_result,
        "budget": budget.summary(),
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return summary


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", default=str(Path(__file__).resolve().parents[2]))
    parser.add_argument("--out-dir", default=str(Path(__file__).resolve().parents[2] / "scratch" / "early-watcher"))
    parser.add_argument("--repo-slug", default=os.environ.get("QUADFILE_REPO", DEFAULT_REPO_SLUG))
    parser.add_argument("--model", default=os.environ.get("EARLY_WATCHER_EXTRACT_MODEL", DEFAULT_EXTRACT_MODEL))
    parser.add_argument("--max-calls", type=int, default=DEFAULT_MAX_CALLS)
    parser.add_argument("--max-usd", type=float, default=DEFAULT_MAX_USD)
    parser.add_argument("--max-extractions", type=int, default=DEFAULT_MAX_EXTRACTIONS)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--school", action="append", default=[])
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    summary = run_watcher(
        repo=Path(args.repo).resolve(),
        out_dir=Path(args.out_dir).resolve(),
        openrouter_key=os.environ.get("OPENROUTER_API_KEY", "").strip(),
        gh_token=os.environ.get("GH_TOKEN", "").strip(),
        discord_webhook=(
            os.environ.get("DISCORD_WEBHOOK_URL") or os.environ.get("DISCORD_ALERTS_WEBHOOK_URL") or ""
        ).strip(),
        repo_slug=args.repo_slug,
        model=args.model,
        max_calls=args.max_calls,
        max_usd=args.max_usd,
        max_extractions=args.max_extractions,
        dry_run=args.dry_run,
        school_filter=args.school,
    )
    print(
        f"auto_watch: polled={summary['discovery']['schools_polled']} "
        f"candidates={summary['discovery']['filtered_candidates']} "
        f"accepted={len(summary['accepted_updates'])} "
        f"published={summary['publish'].get('published')} "
        f"cost=${summary['budget']['spent_usd']:.4f}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
