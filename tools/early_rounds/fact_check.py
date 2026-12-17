"""Independent fact-check and drift gate for early-rounds PRs (PRD 042).

Runs two verification layers against a git diff (`<base>..<head>`):
  A. Deterministic scope, host-trust, completeness, and YoY drift checks on
     ``data/early-rounds/schools.json`` and ``web/src/data/early-rounds.json``.
  B. Fresh primary-source HTTP fetch + OpenRouter Decisions verification
     (``google/gemini-decision-1`` or ``~typesafe/jev-latest``), escalating
     borderline or failed verdicts to a generative explainer
     (``google/gemini-3.8-flash``).

Standard library + local ``tools.early_rounds`` modules only so it runs in
``.venv-early-rounds`` on ``bolewood-gpu-1`` without extra dependencies.

    python3 tools/early_rounds/fact_check.py --base origin/main --head HEAD
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.early_rounds.watch import FetchResult, http_fetch  # noqa: E402

OPENROUTER_BASE = "https://openrouter.ai"
CHAT_COMPLETIONS_URL = f"{OPENROUTER_BASE}/api/v1/chat/completions"
DECISIONS_URL = f"{OPENROUTER_BASE}/api/alpha/decisions"

DEFAULT_JUDGE_MODEL = "google/gemini-decision-1"
DEFAULT_ESCALATE_MODEL = "google/gemini-3.8-flash"
DEFAULT_MIN_CONFIDENCE = 0.75
DEFAULT_MAX_CALLS = 20
DEFAULT_MAX_USD = 0.50
DEFAULT_FALLBACK_USD = 0.02
MAX_ARTICLE_CHARS = 24_000
MIN_ARTICLE_CHARS = 200
ALLOWED_DIFF_FILES = frozenset({
    "data/early-rounds/schools.json",
    "web/src/data/early-rounds.json",
})

# Multi-tenant publishing hosts must match by full subdomain (not eTLD+1), so an
# unrelated Blogspot/Substack site cannot ride on one school's allowed blog host.
SHARED_HOST_SUFFIXES = (
    "blogspot.com",
    "wordpress.com",
    "substack.com",
    "medium.com",
    "github.io",
    "wixsite.com",
    "squarespace.com",
)

RATE_DRIFT_PP_LIMIT = 0.10
VOLUME_DRIFT_RATIO_LIMIT = 0.40

DECISION_QUESTIONS: dict[str, dict[str, Any]] = {
    "cohort_and_cycle": {
        "type": "choice",
        "instructions": (
            "Read proposed_dec_2026 and fetched_article_text (with fetched_page_title) "
            "for this college. Does the fetched article report Class of 2031 (December 2026) "
            "early admission news for this exact college, rather than a different college "
            "or a prior year's class (such as Class of 2030 or December 2025)?"
        ),
        "criteria": {
            "pass": "The fetched article reports Class of 2031 (December 2026) early admission information for this exact college.",
            "fail": "The fetched article covers a different college, a prior admissions cycle, or does not cover Class of 2031 early admissions.",
        },
    },
    "counts_and_rate": {
        "type": "choice",
        "instructions": (
            "Compare every numeric figure in proposed_dec_2026 (applications, admitted, "
            "calculated_rate, published_rate, released_date, and any counts, percentages, or "
            "year-over-year comparisons in footnote) against fetched_article_text and "
            "dec_2025_baseline. Are all figures exact, non-fabricated, and arithmetically "
            "consistent without conflating separate pools such as QuestBridge Match?"
        ),
        "criteria": {
            "pass": "Every count, rate, date, and YoY comparison in proposed_dec_2026 matches fetched_article_text and dec_2025_baseline.",
            "fail": "At least one count, rate, date, or YoY figure is wrong, swapped, invented, or unsupported by fetched_article_text and dec_2025_baseline.",
        },
    },
    "scope_and_status": {
        "type": "choice",
        "instructions": (
            "Compare status, plan_round, scheduled_or_released, and scope notes in "
            "proposed_dec_2026.footnote against fetched_article_text. Does status "
            "('Released', 'Partial', or 'Not announced') reflect what was published, "
            "does plan_round match the round announced, and are QuestBridge, residency, "
            "or subset caveats stated accurately?"
        ),
        "criteria": {
            "pass": "Status, plan_round, and scope caveats accurately represent what the article reports.",
            "fail": "Status, plan_round, or scope caveats misstate completeness or omit material pool exclusions.",
        },
    },
    "primary_source_and_voice": {
        "type": "choice",
        "instructions": (
            "Inspect source_url, fetched_page_title, and fetched_article_text alongside "
            "proposed_dec_2026.footnote. Is the fetched page a genuine primary source "
            "(official university admissions/news page or campus student newspaper), and "
            "is footnote plain, neutral factual prose without unsupported causes, hype, "
            "consultant references, or em dashes?"
        ),
        "criteria": {
            "pass": "Genuine primary college or campus-paper source and plain neutral factual prose in footnote.",
            "fail": "Not a genuine primary source (aggregator, forum, paywall stub, or error page) or footnote uses unsupported claims, hype, or em dashes.",
        },
    },
}

JEV_QUESTIONS = DECISION_QUESTIONS

CHAT_JUDGE_RULES = [
    "cohort_and_cycle: fetched_article_text does not report Class of 2031 (December 2026) early admission news for this exact school.",
    "counts_and_rate: a count, percentage, date, or year-over-year figure in proposed_dec_2026 contradicts or is unsupported by fetched_article_text or dec_2025_baseline.",
    "scope_and_status: status ('Released'/'Partial'/'Not announced'), plan_round, or QuestBridge/residency caveats misrepresent what was published.",
    "primary_source_and_voice: the fetched page is not a genuine primary .edu/campus-paper source (or is a stub/error/aggregator) or footnote uses unsupported causes, hype, consultant language, or em dashes.",
]


class BudgetExceededError(RuntimeError):
    """Raised before making a model call that would exceed call or USD limits."""


class OpenRouterError(RuntimeError):
    """Raised when an OpenRouter API call fails after allowed retries."""

    def __init__(self, message: str, status: Optional[int] = None, body: str = "") -> None:
        super().__init__(message)
        self.status = status
        self.body = body


@dataclass
class Budget:
    """Tracks OpenRouter call count and dollar spend under hard ceilings."""

    max_calls: int = DEFAULT_MAX_CALLS
    max_usd: float = DEFAULT_MAX_USD
    fallback_usd_per_call: float = DEFAULT_FALLBACK_USD
    calls: int = 0
    spent_usd: float = 0.0
    estimated_calls: int = 0
    ledger: list[dict[str, Any]] = field(default_factory=list)

    def reserve(self, label: str) -> None:
        if self.calls >= self.max_calls:
            raise BudgetExceededError(f"call cap reached ({self.calls}/{self.max_calls}) before {label}")
        if self.spent_usd + self.fallback_usd_per_call > self.max_usd + 1e-9:
            raise BudgetExceededError(
                f"dollar cap reached (${self.spent_usd:.4f} spent + "
                f"${self.fallback_usd_per_call:.4f} assumed > ${self.max_usd:.4f}) before {label}"
            )
        self.calls += 1

    def record(self, label: str, model: str, cost: Any) -> None:
        known = isinstance(cost, (int, float)) and not isinstance(cost, bool) and cost >= 0
        usd = float(cost) if known else self.fallback_usd_per_call
        if not known:
            self.estimated_calls += 1
        self.spent_usd += usd
        self.ledger.append({"label": label, "model": model, "usd": round(usd, 6), "estimated": not known})

    def summary(self) -> dict[str, Any]:
        return {
            "calls": self.calls,
            "max_calls": self.max_calls,
            "spent_usd": round(self.spent_usd, 6),
            "max_usd": self.max_usd,
            "estimated_calls": self.estimated_calls,
        }


HttpPostFn = Callable[[str, dict[str, str], dict[str, Any], float], tuple[int, dict[str, str], str]]


def default_http_post(
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout: float,
) -> tuple[int, dict[str, str], str]:
    """Send a JSON POST request using urllib and return (status, headers, body)."""
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, resp_headers, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        resp_headers = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
        body = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        return exc.code, resp_headers, body


def _retry_after_s(headers: dict[str, str]) -> Optional[float]:
    val = next((v for k, v in headers.items() if k.lower() == "retry-after"), None)
    if not val:
        return None
    try:
        secs = float(val)
        return min(max(secs, 0.0), 60.0)
    except ValueError:
        return None


def _retryable_status(status: int) -> bool:
    return status in (408, 429) or status >= 500


class OpenRouterClient:
    """Minimal OpenRouter Decisions + Chat Completions client with retry and budget."""

    def __init__(
        self,
        api_key: str,
        budget: Budget,
        *,
        post_fn: HttpPostFn = default_http_post,
        sleep_fn: Callable[[float], None] = time.sleep,
        attempts: int = 4,
        base_delay_s: float = 1.0,
        timeout_s: float = 90.0,
    ) -> None:
        if not api_key:
            raise ValueError("OPENROUTER_API_KEY is not set")
        self.api_key = api_key
        self.budget = budget
        self._post_fn = post_fn
        self._sleep_fn = sleep_fn
        self._attempts = attempts
        self._base_delay_s = base_delay_s
        self._timeout_s = timeout_s

    def _post(self, url: str, payload: dict[str, Any], label: str, model: str) -> dict[str, Any]:
        self.budget.reserve(label)
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "X-Title": "Quadfile Early Rounds Fact-Check",
            "User-Agent": "QuadfileEarlyRoundsFactCheck/1.0 (+https://www.quadfile.org/early-index)",
        }
        last_error: Optional[Exception] = None
        for attempt in range(self._attempts):
            wait = self._base_delay_s * (2**attempt)
            try:
                status, resp_headers, text = self._post_fn(url, headers, payload, self._timeout_s)
                if 200 <= status < 300:
                    parsed = json.loads(text)
                    cost = (parsed.get("usage") or {}).get("cost")
                    self.budget.record(label, model, cost)
                    return parsed
                err = OpenRouterError(f"OpenRouter HTTP {status} on {label}: {text[:500]}", status=status, body=text)
                if not _retryable_status(status):
                    self.budget.record(label, model, 0.0)
                    raise err
                last_error = err
                retry_hdr = _retry_after_s(resp_headers)
                if retry_hdr is not None:
                    wait = retry_hdr
            except OpenRouterError as exc:
                if exc.status is not None and not _retryable_status(exc.status):
                    raise
                last_error = exc
            except Exception as exc:
                last_error = exc
            if attempt < self._attempts - 1:
                self._sleep_fn(wait)
        self.budget.record(label, model, None)
        raise last_error if last_error is not None else OpenRouterError(f"OpenRouter failed on {label}")

    def decide(self, model: str, state: str, questions: dict[str, Any], label: str) -> dict[str, Any]:
        """Call OpenRouter's structured Decisions endpoint (gemini-decision-1 or ~typesafe/jev-latest)."""
        data = self._post(DECISIONS_URL, {"model": model, "state": state, "questions": questions}, label, model)
        answers = data.get("answers")
        if not isinstance(answers, dict):
            raise OpenRouterError(f"OpenRouter decisions on {label}: missing answers", status=200, body=json.dumps(data)[:500])
        cost = (data.get("usage") or {}).get("cost")
        return {
            "answers": answers,
            "confidence": data.get("confidence") if isinstance(data.get("confidence"), (int, float)) else None,
            "model": data.get("model") or model,
            "usd": float(cost) if isinstance(cost, (int, float)) else None,
        }

    def chat(self, model: str, messages: list[dict[str, str]], label: str) -> dict[str, Any]:
        """Call OpenRouter Chat Completions with JSON output."""
        payload = {
            "model": model,
            "messages": messages,
            "temperature": 0,
            "max_tokens": 2000,
            "reasoning": {"effort": "low"},
            "response_format": {"type": "json_object"},
            "usage": {"include": True},
        }
        data = self._post(CHAT_COMPLETIONS_URL, payload, label, model)
        choices = data.get("choices")
        first = choices[0] if isinstance(choices, list) and choices else {}
        content = ((first or {}).get("message") or {}).get("content")
        if not isinstance(content, str) or not content.strip():
            reason = (first or {}).get("finish_reason", "unknown")
            raise OpenRouterError(f"OpenRouter chat on {label}: empty message content (finish_reason={reason})", status=200)
        cost = (data.get("usage") or {}).get("cost")
        return {
            "text": content,
            "model": data.get("model") or model,
            "usd": float(cost) if isinstance(cost, (int, float)) else None,
        }


def resolve_judge_mode(model: str) -> str:
    """Decisions-capable slugs (Gemini Decision 1 / TypeSafe Jev) use Decisions API; others use Chat."""
    if (
        re.match(r"^~?typesafe/", model, re.I)
        or re.search(r"(^|/)jev\b", model, re.I)
        or re.search(r"(^|/|-)decision(-|\b)", model, re.I)
    ):
        return "decisions"
    return "chat"


def as_unit_prob(value: Any) -> Optional[float]:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 0.0 <= float(value) <= 1.0:
        return float(value)
    return None


def interpret_decisions(
    result: dict[str, Any],
    min_confidence: float,
    questions: dict[str, Any] = DECISION_QUESTIONS,
) -> dict[str, Any]:
    """Translate Decisions answers (Gemini Decision 1 `value` or Jev `choice`) into FAIL / FLAGGED / PASS."""
    answers = result.get("answers") or {}
    notes: list[str] = []
    per_question: dict[str, dict[str, Any]] = {}
    failed = False
    flagged = False

    for key, question in questions.items():
        ans = answers.get(key)
        if not isinstance(ans, dict):
            flagged = True
            notes.append(f"{key}: no answer from the judge")
            per_question[key] = {"choice": None, "confidence": None}
            continue
        raw_choice = ans.get("choice") if ans.get("choice") is not None else ans.get("value")
        choice = raw_choice.strip().lower() if isinstance(raw_choice, str) else None
        probs = ans.get("probabilities") if isinstance(ans.get("probabilities"), dict) else None
        own_prob = None
        if choice and probs:
            matched_key = next((k for k in probs if k.strip().lower() == choice), None)
            if matched_key is not None:
                own_prob = as_unit_prob(probs[matched_key])
        raw_conf = ans.get("confidence") if ans.get("confidence") is not None else result.get("confidence")
        conf = as_unit_prob(raw_conf) if raw_conf is not None else own_prob
        if raw_conf is not None and conf is None:
            notes.append(f"{key}: invalid confidence {raw_conf!r}")
        per_question[key] = {"choice": choice, "confidence": conf}
        if choice == "fail":
            failed = True
            notes.append(f"{key}: {question['criteria']['fail']}")
        elif choice != "pass":
            flagged = True
            notes.append(f"{key}: unrecognized choice {raw_choice!r}")
        if conf is None or conf < min_confidence:
            flagged = True
            label = "missing" if conf is None else f"{conf:.2f}"
            notes.append(f"{key}: confidence {label} below {min_confidence:.2f}")

    confs = [entry["confidence"] if entry["confidence"] is not None else 0.0 for entry in per_question.values()]
    verdict = "FAIL" if failed else ("FLAGGED" if flagged else "PASS")
    return {
        "kind": "openrouter_decisions",
        "model": result.get("model"),
        "verdict": verdict,
        "confidence": round(min(confs), 4) if confs else None,
        "questions": per_question,
        "notes": notes,
    }


def parse_chat_judge(text: str) -> dict[str, Any]:
    """Defensively parse JSON verdicts returned by Gemini/chat models."""
    cleaned = re.sub(r"```(?:json)?", "", text, flags=re.I)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        return {"pass": None, "confidence": None, "issues": [], "summary": "", "error": "no JSON object in chat judge response"}
    try:
        obj = json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError:
        return {"pass": None, "confidence": None, "issues": [], "summary": "", "error": "chat judge response is not valid JSON"}
    raw_issues = obj.get("issues") if isinstance(obj.get("issues"), list) else obj.get("violations")
    issues: list[dict[str, str]] = []
    if isinstance(raw_issues, list):
        for item in raw_issues:
            if isinstance(item, str):
                issues.append({"check": "unspecified", "detail": item, "quote": ""})
            elif isinstance(item, dict):
                issues.append({
                    "check": str(item.get("check") or item.get("rule") or "unspecified"),
                    "detail": str(item.get("detail") or ""),
                    "quote": str(item.get("quote") or item.get("sentence") or ""),
                })
    passed = obj.get("pass") if isinstance(obj.get("pass"), bool) else None
    summary = str(obj.get("summary") or "").strip()
    err = None if passed is not None else "chat judge response has no boolean 'pass'"
    return {"pass": passed, "confidence": as_unit_prob(obj.get("confidence")), "issues": issues, "summary": summary, "error": err}


class _ArticleTextParser(HTMLParser):
    BLOCK_TAGS = frozenset({"p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "br", "tr", "td", "th", "blockquote", "article", "section"})
    HARD_SKIP_TAGS = frozenset({"script", "style", "noscript", "svg", "template"})

    def __init__(self, *, skip_chrome: bool) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_tags = self.HARD_SKIP_TAGS | (frozenset({"nav", "footer"}) if skip_chrome else frozenset())
        self._skip_depth = 0
        self._in_title = False
        self.title_parts: list[str] = []
        self.text_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        lower = tag.lower()
        if lower in self._skip_tags:
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if lower == "title":
            self._in_title = True
        if lower in self.BLOCK_TAGS:
            self.text_parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower in self._skip_tags:
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth:
            return
        if lower == "title":
            self._in_title = False
        if lower in self.BLOCK_TAGS:
            self.text_parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        if self._in_title:
            self.title_parts.append(data)
        else:
            self.text_parts.append(data)


def extract_article_text(html_body: str, max_chars: int = MAX_ARTICLE_CHARS) -> tuple[str, str]:
    """Return (page_title, clean_text) capped cleanly at max_chars."""
    def _run(skip_chrome: bool) -> tuple[str, str]:
        parser = _ArticleTextParser(skip_chrome=skip_chrome)
        try:
            parser.feed(html_body)
            parser.close()
        except Exception:
            pass
        title = re.sub(r"\s+", " ", "".join(parser.title_parts)).strip()
        raw = "".join(parser.text_parts)
        lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw.splitlines()]
        text = "\n".join(line for line in lines if line)
        return title, text[:max_chars]

    title, text = _run(skip_chrome=True)
    if len(text) < MIN_ARTICLE_CHARS:
        fallback_title, fallback_text = _run(skip_chrome=False)
        if len(fallback_text) > len(text):
            return fallback_title or title, fallback_text
    return title, text


def is_pdf_response(fetch_res: FetchResult) -> bool:
    """Detect whether an HTTP response is a PDF via content-type, magic bytes, or URL path."""
    ctype = (fetch_res.content_type or "").lower()
    if "application/pdf" in ctype:
        return True
    if fetch_res.raw.startswith(b"%PDF-") or fetch_res.body.startswith("%PDF-"):
        return True
    return (urlparse(fetch_res.url).path or "").lower().endswith(".pdf")


def extract_pdf_text(raw: bytes, max_chars: int = MAX_ARTICLE_CHARS) -> tuple[str, str]:
    """Extract readable text from a PDF using pypdf, falling back to pdftotext."""
    if not raw:
        return "", ""

    title = ""
    text = ""
    try:
        import pypdf

        reader = pypdf.PdfReader(io.BytesIO(raw))
        meta = getattr(reader, "metadata", None)
        raw_title = meta.get("/Title") if hasattr(meta, "get") else getattr(meta, "title", None)
        if isinstance(raw_title, str):
            title = re.sub(r"\s+", " ", raw_title).strip()
        pages = [(page.extract_text() or "") for page in reader.pages]
        lines = [re.sub(r"[ \t]+", " ", line).strip() for part in pages for line in part.splitlines()]
        text = "\n".join(line for line in lines if line)
    except Exception:
        title = ""
        text = ""

    if not text:
        try:
            proc = subprocess.run(
                ["pdftotext", "-", "-"],
                input=raw,
                capture_output=True,
                timeout=20,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout:
                decoded = proc.stdout.decode("utf-8", errors="replace")
                lines = [re.sub(r"[ \t]+", " ", line).strip() for line in decoded.splitlines()]
                text = "\n".join(line for line in lines if line)
        except (OSError, subprocess.SubprocessError):
            pass

    return title, text[:max_chars]


def extract_document_text(fetch_res: FetchResult, max_chars: int = MAX_ARTICLE_CHARS) -> tuple[str, str]:
    """Extract article or counselor-letter text from either PDF bytes or HTML."""
    if is_pdf_response(fetch_res):
        raw_bytes = fetch_res.raw or fetch_res.body.encode("latin-1", errors="ignore")
        if raw_bytes:
            return extract_pdf_text(raw_bytes, max_chars=max_chars)
    return extract_article_text(fetch_res.body, max_chars=max_chars)


def _normalize_host(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    host = (urlparse(url).hostname or "").lower().rstrip(".")
    return host[4:] if host.startswith("www.") else (host or None)


def _hosts_match(candidate: str, allowed: str) -> bool:
    if candidate == allowed:
        return True
    for suffix in SHARED_HOST_SUFFIXES:
        if (
            candidate == suffix
            or allowed == suffix
            or candidate.endswith("." + suffix)
            or allowed.endswith("." + suffix)
        ):
            return False
    return candidate.endswith("." + allowed) or allowed.endswith("." + candidate)


def is_trusted_source_host(school: dict[str, Any], source_url: str) -> tuple[bool, Optional[str]]:
    """Require .edu or a host matching this school's watcher / dec_2025 references."""
    host = _normalize_host(source_url)
    if not host:
        return False, None
    if host.endswith(".edu"):
        return True, host
    ref_urls = [
        (school.get("watcher") or {}).get("newsroom_url"),
        (school.get("watcher") or {}).get("student_paper_url"),
        (school.get("dec_2025") or {}).get("source_url"),
    ]
    ref_hosts = [h for h in (_normalize_host(u) for u in ref_urls) if h]
    return any(_hosts_match(host, ref) for ref in ref_hosts), host


def git_changed_files(repo: Path, base: str, head: str) -> list[str]:
    out = subprocess.check_output(
        ["git", "-C", str(repo), "diff", "--name-only", f"{base}..{head}"],
        text=True,
    )
    return [line.strip() for line in out.splitlines() if line.strip()]


def git_show_text(repo: Path, ref: str, rel_path: str) -> str:
    return subprocess.check_output(
        ["git", "-C", str(repo), "show", f"{ref}:{rel_path}"],
        text=True,
    )


def _effective_rate(block: dict[str, Any]) -> Optional[float]:
    apps, adm = block.get("applications"), block.get("admitted")
    if isinstance(apps, int) and isinstance(adm, int) and apps > 0 and adm >= 0:
        return adm / apps
    calc = block.get("calculated_rate")
    return float(calc) if isinstance(calc, (int, float)) else None


def deterministic_school_flags(school_head: dict[str, Any]) -> list[str]:
    """Run deterministic policy, completeness, host-trust, and YoY drift checks."""
    flags: list[str] = []
    dec26 = school_head.get("dec_2026") or {}
    dec25 = school_head.get("dec_2025") or {}
    status = dec26.get("status")
    source_url = dec26.get("source_url")

    if status == "Pending" and not source_url:
        flags.append("schedule_only_no_source_url")

    if source_url:
        trusted, host = is_trusted_source_host(school_head, source_url)
        if not trusted:
            flags.append(f"unrecognized_source_host:{host or 'unknown'}")

    apps26, adm26 = dec26.get("applications"), dec26.get("admitted")
    if status == "Released":
        if adm26 is None and dec26.get("published_rate") is None:
            flags.append("released_without_figures")
        elif adm26 is not None and apps26 is None:
            flags.append("missing_applicant_count")

    if status == "Released" and school_head.get("plan_change_2026_27") is None:
        apps25, adm25 = dec25.get("applications"), dec25.get("admitted")
        if (
            isinstance(apps26, int) and isinstance(adm26, int) and apps26 > 0
            and isinstance(apps25, int) and isinstance(adm25, int) and apps25 > 0
        ):
            r26 = _effective_rate(dec26)
            r25 = _effective_rate(dec25)
            if r26 is not None and r25 is not None and abs(r26 - r25) > RATE_DRIFT_PP_LIMIT:
                flags.append(f"yoy_drift_outlier:rate_{r25*100:.1f}%_to_{r26*100:.1f}%")
            elif abs(apps26 - apps25) / apps25 > VOLUME_DRIFT_RATIO_LIMIT:
                flags.append(f"yoy_drift_outlier:apps_{apps25}_to_{apps26}")
            elif adm25 > 0 and abs(adm26 - adm25) / adm25 > VOLUME_DRIFT_RATIO_LIMIT:
                flags.append(f"yoy_drift_outlier:admits_{adm25}_to_{adm26}")

    return flags


def judge_school(
    *,
    school: dict[str, Any],
    det_flags: list[str],
    client: Optional[OpenRouterClient],
    model: str,
    escalate_model: Optional[str],
    min_confidence: float,
    no_llm: bool,
    fetch_fn: Callable[[str], FetchResult],
) -> dict[str, Any]:
    """Fetch source_url and verify one changed school via OpenRouter judge models."""
    sid = school["school_id"]
    dec26 = school.get("dec_2026") or {}
    source_url = dec26.get("source_url")
    result: dict[str, Any] = {
        "school_id": sid,
        "display_name": school.get("display_name") or sid,
        "status": dec26.get("status"),
        "source_url": source_url,
        "deterministic_flags": det_flags,
        "fetched_title": None,
        "fetched_chars": 0,
        "fetch_error": None,
        "primary_judge": None,
        "escalation_judge": None,
        "verdict": "PASS",
        "notes": [],
    }

    if not source_url:
        result["verdict"] = "FLAGGED"
        result["notes"].append("No primary source_url to verify against fetched text.")
        return result

    fetch_res = fetch_fn(source_url)
    if fetch_res.error or fetch_res.status >= 400 or fetch_res.status == 0:
        err = fetch_res.error or f"HTTP {fetch_res.status}"
        result["fetch_error"] = err
        result["verdict"] = "FLAGGED"
        result["notes"].append(f"source_fetch_failed: {err}")
        return result

    page_title, article_text = extract_document_text(fetch_res)
    result["fetched_title"] = page_title
    result["fetched_chars"] = len(article_text)
    if len(article_text) < MIN_ARTICLE_CHARS:
        result["fetch_error"] = f"extracted article text too short ({len(article_text)} chars)"
        result["verdict"] = "FLAGGED"
        result["notes"].append(f"source_fetch_failed: {result['fetch_error']}")
        return result

    if no_llm:
        result["verdict"] = "FLAGGED"
        result["notes"].append("LLM check skipped (--no-llm).")
        return result

    if client is None:
        result["verdict"] = "FLAGGED"
        result["notes"].append("missing_openrouter_api_key: OPENROUTER_API_KEY not configured.")
        return result

    state_obj = {
        "school_id": sid,
        "official_name": school.get("official_name"),
        "route_kind": school.get("route_kind"),
        "early_plan_label": school.get("early_plan_label"),
        "dec_2025_baseline": school.get("dec_2025"),
        "proposed_dec_2026": dec26,
        "source_url": source_url,
        "fetched_page_title": page_title,
        "fetched_article_text": article_text,
    }
    state_json = json.dumps(state_obj, indent=1, ensure_ascii=False)
    mode = resolve_judge_mode(model)

    if mode == "decisions":
        decisions_outcome: Optional[dict[str, Any]] = None
        decisions_error: Optional[str] = None
        try:
            raw_dec = client.decide(model, state_json, DECISION_QUESTIONS, f"decisions:{sid}")
            decisions_outcome = interpret_decisions(raw_dec, min_confidence, DECISION_QUESTIONS)
            result["primary_judge"] = decisions_outcome
        except BudgetExceededError:
            raise
        except Exception as exc:
            decisions_error = f"decisions_error: {str(exc)[:300]}"
            result["primary_judge"] = {"kind": "openrouter_decisions", "model": model, "verdict": "ERROR", "notes": [decisions_error]}
            result["notes"].append(decisions_error)

        need_escalate = decisions_error is not None or (decisions_outcome is not None and decisions_outcome["verdict"] != "PASS")
        if decisions_outcome is not None:
            result["notes"].extend(decisions_outcome["notes"])

        if need_escalate and escalate_model:
            try:
                esc_outcome = _run_chat_judge(
                    client, escalate_model, sid, state_json, min_confidence,
                    decisions_context=decisions_outcome or {"verdict": "ERROR", "notes": [decisions_error]},
                )
                result["escalation_judge"] = esc_outcome
                if esc_outcome.get("summary"):
                    result["notes"].append(f"Gemini ({esc_outcome['model']}): {esc_outcome['summary']}")
                for iss in esc_outcome.get("issues", []):
                    result["notes"].append(f"Gemini [{iss['check']}]: {iss['detail']}")
            except BudgetExceededError:
                raise
            except Exception as exc:
                result["escalation_judge"] = {"kind": "openrouter_chat", "model": escalate_model, "verdict": "ERROR", "notes": [str(exc)[:300]]}
                result["notes"].append(f"escalation_error: {str(exc)[:300]}")

        if decisions_error is not None:
            esc = result.get("escalation_judge") or {}
            llm_verdict = "FAIL" if esc.get("verdict") == "FAIL" else "FLAGGED"
        else:
            assert decisions_outcome is not None
            llm_verdict = decisions_outcome["verdict"]
    else:
        chat_out = _run_chat_judge(client, model, sid, state_json, min_confidence)
        result["primary_judge"] = chat_out
        result["notes"].extend(chat_out["notes"])
        llm_verdict = chat_out["verdict"]

    if llm_verdict == "FAIL":
        result["verdict"] = "FAIL"
    elif llm_verdict == "FLAGGED" or det_flags:
        result["verdict"] = "FLAGGED"
    else:
        result["verdict"] = "PASS"
    return result


def _run_chat_judge(
    client: OpenRouterClient,
    model: str,
    sid: str,
    state_json: str,
    min_confidence: float,
    decisions_context: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    rules_block = "\n".join(f"{i + 1}. {rule}" for i, rule in enumerate(CHAT_JUDGE_RULES))
    extra = ""
    if decisions_context is not None:
        extra = (
            f"\n\nA prior structured Decisions check returned verdict={decisions_context.get('verdict')} "
            f"with notes={json.dumps(decisions_context.get('notes', []))}. "
            "Independently verify every number, cycle, status, and scope against fetched_article_text and explain any issues clearly."
        )
    system_prompt = (
        "You are an independent fact-checker verifying a proposed college early-admission JSON update "
        "against the freshly fetched primary-source article.\n"
        f"Check these rules carefully:\n{rules_block}{extra}\n\n"
        'Answer with JSON only: {"pass": true|false, "confidence": <0 to 1>, '
        '"issues": [{"check": "<cohort_and_cycle|counts_and_rate|scope_and_status|primary_source_and_voice>", '
        '"detail": "<specific issue>", "quote": "<short quote from article>"}], '
        '"summary": "<concise 1-2 sentence assessment>"}'
    )
    res = client.chat(
        model,
        [{"role": "system", "content": system_prompt}, {"role": "user", "content": state_json}],
        f"chat:{sid}",
    )
    parsed = parse_chat_judge(res["text"])
    notes: list[str] = []
    if parsed["error"]:
        notes.append(parsed["error"])
    elif parsed["summary"]:
        notes.append(parsed["summary"])
    for iss in parsed["issues"]:
        quote_part = f' (quote: "{iss["quote"]}")' if iss["quote"] else ""
        notes.append(f"{iss['check']}: {iss['detail']}{quote_part}")

    conf = parsed["confidence"]
    if parsed["error"] or parsed["pass"] is None:
        verdict = "FLAGGED"
    elif not parsed["pass"] or parsed["issues"]:
        verdict = "FAIL"
    elif conf is None or conf < min_confidence:
        verdict = "FLAGGED"
        notes.append(f"chat confidence {'missing' if conf is None else f'{conf:.2f}'} below {min_confidence:.2f}")
    else:
        verdict = "PASS"

    return {
        "kind": "openrouter_chat",
        "model": res["model"],
        "verdict": verdict,
        "confidence": conf,
        "issues": parsed["issues"],
        "summary": parsed["summary"],
        "notes": notes,
    }


def _scope_and_diff(repo: Path, base: str, head: str) -> tuple[list[str], list[dict[str, Any]]]:
    """Compare <base>..<head>, enforcing 2-file and dec_2026-only diff invariants."""
    errors: list[str] = []
    changed = git_changed_files(repo, base, head)
    extra_files = [f for f in changed if f not in ALLOWED_DIFF_FILES]
    if extra_files:
        errors.append(f"scope_violation: modified files outside early-rounds data: {', '.join(extra_files)}")

    schools_base_raw = git_show_text(repo, base, "data/early-rounds/schools.json")
    schools_head_raw = git_show_text(repo, head, "data/early-rounds/schools.json")
    try:
        web_head_raw = git_show_text(repo, head, "web/src/data/early-rounds.json")
    except subprocess.CalledProcessError:
        web_head_raw = ""
    if schools_head_raw != web_head_raw:
        errors.append("scope_violation: web/src/data/early-rounds.json is not byte-identical to data/early-rounds/schools.json")

    base_data = json.loads(schools_base_raw)
    head_data = json.loads(schools_head_raw)

    for key in set(base_data) | set(head_data):
        if key in ("last_verified", "schools"):
            continue
        if base_data.get(key) != head_data.get(key):
            errors.append(f"unexpected_field_change: top-level key {key!r} changed")

    base_by_id = {s["school_id"]: s for s in base_data.get("schools", [])}
    head_by_id = {s["school_id"]: s for s in head_data.get("schools", [])}
    if set(base_by_id) != set(head_by_id):
        added = sorted(set(head_by_id) - set(base_by_id))
        removed = sorted(set(base_by_id) - set(head_by_id))
        errors.append(f"unexpected_field_change: school roster changed (added={added}, removed={removed})")

    changed_schools: list[dict[str, Any]] = []
    for sid, h_school in head_by_id.items():
        b_school = base_by_id.get(sid)
        if b_school is None:
            continue
        for key in set(b_school) | set(h_school):
            if key != "dec_2026" and b_school.get(key) != h_school.get(key):
                errors.append(f"unexpected_field_change: {sid}.{key} modified outside dec_2026")
        if b_school.get("dec_2026") != h_school.get("dec_2026"):
            changed_schools.append(h_school)

    return errors, changed_schools


def build_summary_line(report: dict[str, Any]) -> str:
    verdict = report["overall_verdict"]
    n_schools = len(report["schools"])
    cost = report["budget"]["spent_usd"]
    if report["auto_merge_eligible"]:
        return f"PASS — WOULD AUTO-MERGE (manual merge active); {n_schools}/{n_schools} verified (${cost:.4f})"
    reasons: list[str] = list(report.get("scope_errors", []))
    for item in report["schools"]:
        if item["verdict"] != "PASS":
            detail = item["deterministic_flags"][0] if item["deterministic_flags"] else (
                item["notes"][0] if item["notes"] else item["verdict"]
            )
            reasons.append(f"{item['school_id']}: {detail}")
    if not reasons:
        reasons.append("no verified school changes")
    joined = "; ".join(reasons)[:180]
    return f"{verdict} — WOULD HOLD FOR REVIEW ({joined})"


def render_markdown(report: dict[str, Any]) -> str:
    verdict = report["overall_verdict"]
    banner = (
        "WOULD AUTO-MERGE (manual merge active)"
        if report["auto_merge_eligible"]
        else f"WOULD HOLD FOR REVIEW ({verdict})"
    )
    lines = [
        f"## Early Rounds Fact-Check — {banner}",
        "",
        f"- **Diff checked:** `{report['base']}..{report['head']}` ({len(report['schools'])} school(s) updated)",
        f"- **Models:** primary `{report['model']}` (`min_confidence={report['min_confidence']:.2f}`)"
        + (f", escalation `{report['escalate_model']}`" if report.get("escalate_model") else ""),
    ]
    if report["scope_errors"]:
        lines.extend(["", "### Scope / Integrity Errors"])
        lines.extend(f"- {err}" for err in report["scope_errors"])

    if report["schools"]:
        lines.extend([
            "",
            "| School | Verdict | Det. Flags | Primary Judge | Notes |",
            "|---|---|---|---|---|",
        ])
        for s in report["schools"]:
            flags = ", ".join(f"`{f}`" for f in s["deterministic_flags"]) or "none"
            pj = s.get("primary_judge")
            if pj:
                conf = pj.get("confidence")
                conf_str = f" ({conf:.2f})" if isinstance(conf, (int, float)) else ""
                pj_cell = f"{pj.get('verdict', '?')}{conf_str}"
            else:
                pj_cell = s.get("fetch_error") or "skipped"
            if s["notes"]:
                notes = "; ".join(s["notes"][:6])
            elif s["deterministic_flags"]:
                notes = "Primary text matched; held on deterministic flags"
            else:
                notes = "Clean match against fetched primary source"
            notes = notes.replace("|", "\\|").replace("\n", " ")[:360]
            link = f"[{s['display_name']}]({s['source_url']})" if s.get("source_url") else s["display_name"]
            lines.append(f"| {link} | **{s['verdict']}** | {flags} | {pj_cell} | {notes} |")

    budget = report["budget"]
    lines.extend([
        "",
        f"*OpenRouter calls: {budget['calls']}/{budget['max_calls']} · Cost: ${budget['spent_usd']:.4f}*",
    ])
    return "\n".join(lines) + "\n"


def run_fact_check(
    *,
    repo: Path,
    base: str,
    head: str,
    api_key: str,
    model: str = DEFAULT_JUDGE_MODEL,
    escalate_model: Optional[str] = DEFAULT_ESCALATE_MODEL,
    min_confidence: float = DEFAULT_MIN_CONFIDENCE,
    max_calls: int = DEFAULT_MAX_CALLS,
    max_usd: float = DEFAULT_MAX_USD,
    no_llm: bool = False,
    fetch_fn: Callable[[str], FetchResult] = http_fetch,
    post_fn: HttpPostFn = default_http_post,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Execute deterministic and OpenRouter verification for a git diff."""
    scope_errors, changed_schools = _scope_and_diff(repo, base, head)
    budget = Budget(max_calls=max_calls, max_usd=max_usd)
    client: Optional[OpenRouterClient] = None
    if api_key and not no_llm:
        client = OpenRouterClient(api_key, budget, post_fn=post_fn, sleep_fn=sleep_fn)

    school_reports: list[dict[str, Any]] = []
    for school in changed_schools:
        det_flags = deterministic_school_flags(school)
        school_reports.append(
            judge_school(
                school=school,
                det_flags=det_flags,
                client=client,
                model=model,
                escalate_model=escalate_model or None,
                min_confidence=min_confidence,
                no_llm=no_llm,
                fetch_fn=fetch_fn,
            )
        )

    if scope_errors or any(s["verdict"] == "FAIL" for s in school_reports):
        overall = "FAIL"
    elif not school_reports or any(s["verdict"] == "FLAGGED" for s in school_reports):
        overall = "FLAGGED"
    else:
        overall = "PASS"

    auto_merge_eligible = (
        overall == "PASS"
        and bool(school_reports)
        and all(not s["deterministic_flags"] and s["verdict"] == "PASS" for s in school_reports)
    )
    report: dict[str, Any] = {
        "checked_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "base": base,
        "head": head,
        "model": model,
        "escalate_model": escalate_model or None,
        "min_confidence": min_confidence,
        "overall_verdict": overall,
        "auto_merge_eligible": auto_merge_eligible,
        "scope_errors": scope_errors,
        "schools": school_reports,
        "budget": budget.summary(),
    }
    report["summary_line"] = build_summary_line(report)
    report["markdown"] = render_markdown(report)
    return report


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", default=str(Path(__file__).resolve().parents[2]), help="git repository root")
    parser.add_argument("--base", default="origin/main", help="base git ref (default: origin/main)")
    parser.add_argument("--head", default="HEAD", help="head git ref (default: HEAD)")
    parser.add_argument("--model", default=os.environ.get("EARLY_WATCHER_JUDGE_MODEL", DEFAULT_JUDGE_MODEL))
    parser.add_argument("--escalate-model", default=os.environ.get("EARLY_WATCHER_ESCALATE_MODEL", DEFAULT_ESCALATE_MODEL))
    parser.add_argument(
        "--min-confidence",
        type=float,
        default=float(os.environ.get("EARLY_WATCHER_MIN_CONFIDENCE", DEFAULT_MIN_CONFIDENCE)),
    )
    parser.add_argument("--max-calls", type=int, default=DEFAULT_MAX_CALLS)
    parser.add_argument("--max-usd", type=float, default=DEFAULT_MAX_USD)
    parser.add_argument("--no-llm", action="store_true", help="run deterministic checks and URL fetch only")
    parser.add_argument("--json-out", help="optional path to write structured JSON report")
    parser.add_argument("--markdown-out", help="optional path to write PR comment markdown")
    parser.add_argument("--strict", action="store_true", help="exit 2 unless overall_verdict == PASS")
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    report = run_fact_check(
        repo=Path(args.repo).resolve(),
        base=args.base,
        head=args.head,
        api_key=os.environ.get("OPENROUTER_API_KEY", "").strip(),
        model=args.model,
        escalate_model=args.escalate_model.strip() or None,
        min_confidence=args.min_confidence,
        max_calls=args.max_calls,
        max_usd=args.max_usd,
        no_llm=args.no_llm,
    )
    if args.json_out:
        out = Path(args.json_out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if args.markdown_out:
        md = Path(args.markdown_out)
        md.parent.mkdir(parents=True, exist_ok=True)
        md.write_text(report["markdown"], encoding="utf-8")

    print(report["summary_line"])
    if args.strict and report["overall_verdict"] != "PASS":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
