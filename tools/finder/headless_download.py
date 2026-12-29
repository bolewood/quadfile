"""
Headless-browser download + archive for WAF-blocked CDS URLs.

When a school's IR server rejects non-browser User-Agents (Notre Dame 404,
JHU/Fordham Cloudflare 403, NYU 405 on GET, Williams 403 on specific subpaths),
the standard Deno downloader in archive-process can't fetch the bytes.
Playwright's full browser navigation (with real TLS fingerprint + real
cookies) passes those WAFs.

This tool:
  1. For each (school_id, url, year) input, navigates a headless Chromium
     to the URL. Optionally pre-loads a landing page first to set cookies
     and a Referer header.
  2. Captures the response body.
  3. Computes sha256, detects extension from content-type + magic bytes.
  4. Asks record_source_arrival, the same database function archive-process
     uses, before any upload. That function does not let this producer file
     a new document: a new (school, year) becomes a private hold for review,
     with no upload, document or publish event.

Bytes already held are left alone. Different bytes for a year that has a
document are held the same way. A hold keeps metadata only, so the reviewer
fetches the file again.

Input:
  tools/finder/waf_blocked_urls.yaml (see bottom for shape)

Usage:
  Daily ingest is tools/finder/headless_archive.py (ops-headless-archive.yml).
  This CLI fetches an explicit YAML URL list:

  python tools/finder/headless_download.py --only nyu
  python tools/finder/headless_download.py --dry-run
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
import time
import yaml
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

try:
    from tools.finder.academic_year import normalize_academic_year
    from tools.finder.archive_identity import resolve_archive_identity
    from tools.finder.waf_school_ids import (
        canonical_waf_school_id,
        select_waf_schools,
    )
except ImportError:  # python tools/finder/headless_download.py
    from academic_year import normalize_academic_year  # type: ignore
    from archive_identity import resolve_archive_identity  # type: ignore
    from waf_school_ids import (  # type: ignore
        canonical_waf_school_id,
        select_waf_schools,
    )


def load_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if path.exists():
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    url = os.environ.get("SUPABASE_URL") or values.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or values.get(
        "SUPABASE_SERVICE_ROLE_KEY"
    )
    if url:
        values["SUPABASE_URL"] = url
    if key:
        values["SUPABASE_SERVICE_ROLE_KEY"] = key
    return values

try:
    from playwright.sync_api import sync_playwright
except ModuleNotFoundError:  # pragma: no cover - exercised by operator envs
    sync_playwright = None


UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

PDF_MAGIC = b"%PDF"
XLSX_MAGIC = b"PK\x03\x04"   # ZIP container; xlsx/xlsm/docx both use this
XLS_OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
DOCX_MAGIC = XLSX_MAGIC

_HTML_CHALLENGE_RE = (
    "just a moment",
    "cf-mitigated",
    "__cf_chl_",
    "verify you are human",
    "checking your browser",
    "access denied",
    "404 not found",
    "page not found",
    "please sign in",
    "login.microsoftonline",
)


def is_valid_inline_html_cds(body: bytes) -> bool:
    """True when HTML bytes look like a genuine CDS table page, not a WAF/error page."""
    head = body[:65536].decode("utf-8", errors="ignore").lower()
    if any(marker in head for marker in _HTML_CHALLENGE_RE):
        return False
    full = body[:524288].decode("utf-8", errors="ignore").lower()
    if "<table" not in full or ("<td" not in full and "<th" not in full):
        return False
    has_cds = "common data set" in full or "first-time, first-year" in full or "first-time first-year" in full
    has_early = "early decision" in full or "early action" in full or "waiting list" in full
    return has_cds and has_early


def detect_ext(body: bytes, content_type: str, url: str) -> Optional[str]:
    """Same semantics as archive.ts extForResponse: bytes are authoritative."""
    byte_ext = sniff_ext_from_bytes(body)
    ct = (content_type or "").lower()
    url_ext = ext_from_url(url)

    # Cloudflare/WAF challenges often come back as HTML at a binary URL. Never
    # let a binary URL suffix turn HTML bytes into a source PDF/workbook.
    if byte_ext == "html":
        if url_ext is not None and url_ext != "html":
            return None
        if "text/html" in ct and is_valid_inline_html_cds(body):
            return "html"
        return None
    if byte_ext == "xls":
        if url_ext == "doc" or "msword" in ct:
            return None
        if url_ext == "xls" or "vnd.ms-excel" in ct:
            return "xls"
        return None
    if byte_ext == "xlsx" and (url_ext == "xlsm" or "macroenabled" in ct):
        return "xlsm"
    if byte_ext:
        return byte_ext

    if "application/pdf" in ct:
        return "pdf"
    if "officedocument.spreadsheetml.sheet" in ct:
        return "xlsx"
    if "macroenabled" in ct:
        return "xlsm"
    if "vnd.ms-excel" in ct:
        return "xls"
    if "officedocument.wordprocessingml.document" in ct:
        return "docx"
    return url_ext


def ext_from_url(url: str) -> Optional[str]:
    u = url.lower().split("?")[0].split("#")[0]
    if u.endswith(".pdf"):
        return "pdf"
    if u.endswith(".xlsx"):
        return "xlsx"
    if u.endswith(".xlsm"):
        return "xlsm"
    if u.endswith(".xls"):
        return "xls"
    if u.endswith(".docx"):
        return "docx"
    if u.endswith(".html") or u.endswith(".htm"):
        return "html"
    return None


def sniff_ext_from_bytes(body: bytes) -> Optional[str]:
    if body.startswith(PDF_MAGIC):
        return "pdf"
    if body.startswith(XLS_OLE2_MAGIC):
        return "xls"
    if body.startswith(XLSX_MAGIC):
        try:
            names = zipfile.ZipFile(BytesIO(body)).namelist()
        except (zipfile.BadZipFile, ValueError, EOFError):
            return None
        has_word = any(n.startswith("word/") for n in names)
        has_xl = any(n.startswith("xl/") for n in names)
        if has_word and not has_xl:
            return "docx"
        if has_xl and not has_word:
            return "xlsx"
        return None
    head = body[:512].decode("utf-8", errors="ignore").lower().lstrip()
    if (
        head.startswith("<!doctype html")
        or head.startswith("<html")
        or head.startswith("<head")
        or (head.startswith("<?xml") and "<html" in head)
    ):
        return "html"
    return None


def normalize_year(s: str) -> Optional[str]:
    return normalize_academic_year(s)


def download_via_page(
    browser_ctx,
    url: str,
    landing_url: Optional[str] = None,
    timeout_ms: int = 30_000,
) -> tuple[Optional[bytes], Optional[str], Optional[int], Optional[str]]:
    """Fetch `url` bytes. Strategy:
      1. Visit `landing_url` first to warm cookies + set Referer.
      2. Try `context.request.get(url)` — uses the browser's network stack
         (TLS fingerprint, HTTP/2, cookies) and returns bytes directly.
      3. Fall back to `page.expect_download()` — for servers that force
         Content-Disposition: attachment (Drive /uc, some IR sites).
      4. Last resort: response listener during `page.goto`."""
    page = browser_ctx.new_page()
    try:
        # Step 1: warm cookies via landing page.
        if landing_url:
            try:
                page.goto(landing_url, wait_until="domcontentloaded",
                          timeout=timeout_ms)
                page.wait_for_timeout(800)
            except Exception:
                pass

        # Step 2: try context API request (fastest, most reliable when WAF
        # accepts the browser's cookie jar + TLS fingerprint).
        try:
            headers = {}
            if landing_url:
                headers["Referer"] = landing_url
            resp = browser_ctx.request.get(
                url, headers=headers, timeout=timeout_ms,
                max_redirects=10,
            )
            body = resp.body()
            ct = resp.headers.get("content-type", "") or ""
            # Accept binary documents or validated inline HTML CDS pages; reject WAF/Drive HTML.
            if body and len(body) > 1024 and (
                ("text/html" not in ct.lower() and not body.lstrip().startswith(b"<"))
                or ("text/html" in ct.lower() and is_valid_inline_html_cds(body))
            ):
                return (body, ct, resp.status, resp.url)
        except Exception:
            pass

        # Step 3: try expect_download for attachment-disposition URLs.
        try:
            with page.expect_download(timeout=timeout_ms) as dl_info:
                try:
                    page.goto(url, timeout=timeout_ms)
                except Exception:
                    pass
            download = dl_info.value
            dl_path = download.path()
            if dl_path:
                body = Path(dl_path).read_bytes()
                if body and len(body) > 0:
                    return (body, "application/octet-stream", 200,
                            download.url)
        except Exception:
            pass

        # Step 4: response listener during navigation (inline viewer path).
        captured: dict = {}

        def on_response(response):
            ct = response.headers.get("content-type", "").lower()
            if ("pdf" in ct or "officedocument" in ct
                    or response.url.split("?")[0].lower()
                    .endswith((".pdf", ".xlsx", ".docx"))):
                try:
                    b = response.body()
                    if b and len(b) > 1024:
                        captured["body"] = b
                        captured["ct"] = response.headers.get(
                            "content-type", "")
                        captured["status"] = response.status
                        captured["final_url"] = response.url
                except Exception:
                    pass

        page.on("response", on_response)
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=timeout_ms)
        except Exception:
            pass
        page.wait_for_timeout(1500)
        return (
            captured.get("body"),
            captured.get("ct"),
            captured.get("status"),
            captured.get("final_url", url),
        )
    finally:
        page.close()


def sha256_hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def upload_and_record(sb, school_id: str, year: str, body: bytes,
                       ext: str, content_type: str, source_url: str,
                       school_name: Optional[str] = None) -> dict:
    """Report metadata only. Reject any unexpected invitation to upload."""
    sha = sha256_hex(body)
    # Resolve identity first: a refusal (unknown or shared slug) must not leave
    # an orphaned object in Storage.
    identity = resolve_archive_identity(school_id, source_url=source_url)
    offered = (school_name or "").strip()
    arrival = {
        "p_school_id": identity["school_id"],
        "p_school_name": offered if offered and offered != school_id else identity["school_name"],
        "p_ipeds_id": identity["ipeds_id"],
        "p_cds_year": year,
        "p_source_url": source_url,
        "p_sha256": sha,
        "p_ext": ext,
        "p_producer": "headless_download",
        "p_producer_version": "0.2.0",
        # A Wayback copy is not the school publishing (same rule as archive-process).
        "p_source_provenance": ("operator_manual" if urlparse(source_url).hostname == "web.archive.org"
                                else "school_direct"),
        "p_source_format": {"pdf": "pdf_flat", "xls": "xlsx", "xlsm": "xlsx"}.get(ext, ext),
        "p_notes": {"fetched_via": "playwright", "content_type": content_type, "byte_count": len(body)},
    }

    result = sb.rpc("record_source_arrival", {**arrival, "p_stored": False}).execute().data
    action = result["action"]
    if action == "held":
        # Runs of this tool can be public. The hold's reason and digests stay in the database.
        return {"action": "held", "document_id": result.get("document_id")}
    if action != "unchanged":
        raise RuntimeError(f"record_source_arrival returned {action!r}")
    return {"action": "unchanged_verified",
            "sha256": sha, "document_id": result["document_id"],
            "storage_path": result["storage_path"], "size": len(body)}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.strip().split("\n\n")[0])
    ap.add_argument("--input", type=Path,
                    default=Path("tools/finder/waf_blocked_urls.yaml"))
    ap.add_argument("--env", default=".env")
    ap.add_argument("--only", help="Process one school only")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not args.input.exists():
        print(f"error: {args.input} does not exist", file=sys.stderr)
        return 2
    doc = yaml.safe_load(args.input.read_text())
    schools = select_waf_schools(doc.get("schools", {}) or {}, args.only)
    if args.only and not schools:
        print(f"no entry for {args.only}", file=sys.stderr)
        return 2

    env = load_env(Path(args.env))
    from supabase import create_client

    sb = create_client(env["SUPABASE_URL"], env["SUPABASE_SERVICE_ROLE_KEY"])
    if sync_playwright is None:
        print(
            "ERROR: playwright not installed. Run: pip install playwright && playwright install chromium",
            file=sys.stderr,
        )
        return 2

    total_attempted = 0
    total_unchanged = 0
    total_held = 0
    total_failed = 0

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(user_agent=UA, accept_downloads=True)
        for raw_sid, school in schools.items():
            sid = canonical_waf_school_id(raw_sid)
            landing = school.get("landing_url")
            school_name = school.get("school_name") or sid
            if sid != raw_sid:
                print(f"  remapped YAML key {raw_sid!r} → {sid!r}",
                      file=sys.stderr)
            items = school.get("urls", [])
            print(f"\n=== {sid} ({len(items)} urls, landing={landing}) ===",
                  file=sys.stderr)
            for item in items:
                url = item["url"] if isinstance(item, dict) else item
                year_hint = item.get("year") if isinstance(item, dict) else None
                total_attempted += 1

                body, ct, status, final_url = download_via_page(
                    ctx, url, landing_url=landing)
                if body is None:
                    print(f"  ✗  {url[:85]}  status={status}  no body captured",
                          file=sys.stderr)
                    total_failed += 1
                    continue
                ext = detect_ext(body, ct or "", final_url or url)
                if not ext:
                    print(f"  ✗  {url[:85]}  unknown ext (ct={ct}, "
                          f"size={len(body)}, magic={body[:4].hex()})",
                          file=sys.stderr)
                    total_failed += 1
                    continue
                year = year_hint or normalize_year(url) or \
                       normalize_year(final_url or "") or "unknown"

                if args.dry_run:
                    print(f"  DRY  {url[:80]}  {ext}  year={year}  "
                          f"size={len(body)}", file=sys.stderr)
                    continue

                try:
                    result = upload_and_record(
                        sb, sid, year, body, ext, ct or "",
                        final_url or url, school_name)
                    action = result["action"]
                    if action == "unchanged_verified":
                        total_unchanged += 1
                    elif action == "held":
                        total_held += 1
                    print(f"  ✓  {action}", file=sys.stderr)
                except Exception as e:
                    total_failed += 1
                    print(f"  ✗  Recording failed {type(e).__name__}", file=sys.stderr)
                time.sleep(0.5)
        browser.close()

    print(f"\n== Summary ==", file=sys.stderr)
    print(f"Attempted:  {total_attempted}", file=sys.stderr)
    print(f"Unchanged:  {total_unchanged}", file=sys.stderr)
    print(f"Held:       {total_held}", file=sys.stderr)
    print(f"Failed:     {total_failed}", file=sys.stderr)
    return 0 if total_failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
