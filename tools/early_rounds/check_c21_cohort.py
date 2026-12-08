"""Audit C21 entering-class cohort labels across binding-ED schools (Bug Fix 3).

Usage:
    python3 -m tools.early_rounds.check_c21_cohort --live
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Optional

REPO_ROOT = Path(__file__).resolve().parents[2]
STORED_SCHOOLS = REPO_ROOT / "data" / "early-rounds" / "schools.json"

C21_COHORT_RE = re.compile(
    r"For\s+the\s+Fall\s+(20\d{2}|20\d)\b[^\n]{0,40}?(?:entering\s+class|class|applicants)?\s*:",
    re.IGNORECASE,
)
C1_COHORT_RE = re.compile(
    r"(?:admitted,\s+and\s+enrolled[^\n]*?in\s+Fall|as\s+of\s+(?:the\s+)?institution.?s\s+official\s+fall\s+reporting\s+date[^\n]*?|breakdown[^\n]*?Fall)\s*(20\d{2})",
    re.IGNORECASE,
)
C21_ED_ENROLLED_RE = re.compile(
    r"Number\s+of\s+(?:early\s+decision\s+(?:applicants|students)(?:\s+who)?\s+enrolled|applicants\s+enrolled\s+under\s+early\s+decision(?:\s+plan)?)[^\d\n]{0,40}(\d[\d,]*)",
    re.IGNORECASE,
)
QB_MENTION_RE = re.compile(r"quest\s*bridge", re.IGNORECASE)


@dataclass(frozen=True)
class CohortAuditRow:
    school_id: str
    latest_year: str
    latest_ed_applicants: Optional[int]
    latest_ed_admitted: Optional[int]
    prior_year: Optional[str]
    prior_ed_applicants: Optional[int]
    prior_ed_admitted: Optional[int]
    printed_c21_fall_year: Optional[int]
    c21_cohort_status: str  # confirmed | label_typo_verified | unverified
    identical_to_prior: bool
    c21_ed_enrolled: Optional[int]
    qb_mention: Optional[str]


def expected_fall_year(canonical_year: str) -> Optional[int]:
    match = re.match(r"^(20\d{2})-\d{2}$", canonical_year or "")
    return int(match.group(1)) if match else None


def extract_c21_signals(text: str) -> tuple[Optional[int], Optional[int], Optional[str]]:
    """Return (printed_c21_fall_year, c21_ed_enrolled, qb_snippet) from C21 text."""
    if not text:
        return None, None, None
    norm_lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in text.splitlines()]
    norm = "\n".join(ln for ln in norm_lines if ln)
    start = re.search(
        r"(?:^|\n)\s*(?:C21(?:\.|\b)[^\n]*|Does your institution offer an early decision plan)",
        norm,
        re.IGNORECASE,
    )
    if start is not None:
        window = norm[start.start() : start.start() + 12000]
    else:
        window = norm[:12000]
    # Trim at C22/D1 so later sections don't bleed into C21 QB/enrolled scan.
    c22 = re.search(
        r"(?:^|\n)\s*(?:C22\b|Do you have a nonbinding early action|D1(?:\s*-\s*D2)?\b)",
        window,
        re.IGNORECASE,
    )
    if c22 and c22.start() > 0:
        window = window[: c22.start()]

    cohort_match = C21_COHORT_RE.search(window)
    printed_year: Optional[int] = None
    if cohort_match:
        raw_year = cohort_match.group(1)
        printed_year = int(raw_year) if len(raw_year) == 4 else -1

    enrolled_match = C21_ED_ENROLLED_RE.search(window)
    ed_enrolled = int(enrolled_match.group(1).replace(",", "")) if enrolled_match else None

    qb_match = QB_MENTION_RE.search(window)
    qb_snippet = None
    if qb_match:
        qstart = max(0, qb_match.start() - 60)
        qb_snippet = re.sub(r"\s+", " ", window[qstart : qb_match.end() + 120]).strip()
    return printed_year, ed_enrolled, qb_snippet


def classify_c21_cohort(
    canonical_year: str,
    printed_c21_fall_year: Optional[int],
    latest_counts: tuple[Optional[int], Optional[int]],
    prior_counts: tuple[Optional[int], Optional[int]],
) -> tuple[str, bool]:
    """Classify C21 cohort status and whether counts equal prior year.

    Returns (status, identical_to_prior) where status is one of:
      - 'confirmed': printed Fall year matches canonical year (or template omits the Fall line),
        without contradicting the previous year's numbers.
      - 'label_typo_verified': C21 explicitly prints prior Fall year (e.g. Fall 2024 inside 2025-26),
        and prior-year C21 counts exist and differ from this year's counts.
      - 'unverified': C21 explicitly prints prior Fall year (or mismatches), and either prior-year
        C21 counts are missing/blank or identical to prior year.
    """
    exp_fall = expected_fall_year(canonical_year)
    l_app, l_adm = latest_counts
    p_app, p_adm = prior_counts
    has_latest = l_app is not None and l_adm is not None
    has_prior = p_app is not None and p_adm is not None
    identical = bool(has_latest and has_prior and (l_app, l_adm) == (p_app, p_adm))

    if exp_fall is None or not has_latest:
        return "unverified", identical
    if printed_c21_fall_year is None or printed_c21_fall_year == exp_fall:
        if identical:
            return "unverified", True
        return "confirmed", False
    if printed_c21_fall_year < 0:
        # Truncated year label (e.g. Tufts 2025-26 "Fall 202"): can only verify
        # if prior-year C21 counts exist and differ.
        if has_prior and not identical:
            return "label_typo_verified", False
        return "unverified", identical
    if printed_c21_fall_year < exp_fall:
        if has_prior and not identical:
            return "label_typo_verified", False
        return "unverified", identical
    return "unverified", identical


def _text_from_source_bytes(raw: bytes, ext: str) -> str:
    ext = ext.lower()
    if ext == ".pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(raw))
        chunks: list[str] = []
        for page in reader.pages:
            t = page.extract_text(extraction_mode="layout") or page.extract_text() or ""
            if "C21" in t or "Early Decision" in t or "Early decision" in t or "early decision applications" in t.lower():
                chunks.append(t)
        return "\n".join(chunks)
    if ext in {".xlsx", ".xlsm"}:
        import openpyxl

        wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
        lines: list[str] = []
        for sheet in wb.sheetnames:
            ws = wb[sheet]
            for row in ws.iter_rows(values_only=True):
                cells = [str(c).strip() for c in row if c is not None and str(c).strip()]
                if cells:
                    lines.append("  ".join(cells))
        return "\n".join(lines)
    return raw.decode("utf-8", errors="ignore")


def run_live_audit(schools: list[dict[str, Any]]) -> list[CohortAuditRow]:
    sys.path.insert(0, str(REPO_ROOT / "tools" / "browser_backend"))
    from project_browser_data import load_env
    from supabase import create_client

    env_path = Path("/Users/santhonys/Projects/quadfile/.env")
    if not env_path.exists():
        env_path = REPO_ROOT / ".env"
    env = load_env(env_path)
    sb = create_client(env.get("SUPABASE_URL") or env["NEXT_PUBLIC_SUPABASE_URL"], env["SUPABASE_SERVICE_ROLE_KEY"])

    ed_schools = [s for s in schools if s["route_kind"] == "early-decision"]
    slugs = [s["school_id"] for s in ed_schools]

    docs: list[dict[str, Any]] = []
    for i in range(0, len(slugs), 30):
        docs.extend(
            sb.table("cds_documents")
            .select("id,school_id,cds_year,removed_at,data_quality_flag")
            .in_("school_id", slugs[i : i + 30])
            .in_("cds_year", ["2024-25", "2025-26", "2026-27"])
            .execute()
            .data
        )
    active_docs = [d for d in docs if not d.get("removed_at") and d.get("data_quality_flag") not in ("wrong_file", "blank_template", "low_coverage")]

    browser_rows: dict[tuple[str, str], dict[str, Any]] = {}
    for i in range(0, len(slugs), 30):
        rows = (
            sb.table("school_browser_rows")
            .select("document_id,school_id,canonical_year,ed_applicants,ed_admitted")
            .in_("school_id", slugs[i : i + 30])
            .in_("canonical_year", ["2024-25", "2025-26", "2026-27"])
            .execute()
            .data
        )
        for r in rows:
            browser_rows[(r["school_id"], r["canonical_year"])] = r

    doc_id_by_sy = {(d["school_id"], d["cds_year"]): d["id"] for d in active_docs}

    # Preload newly resolved local files for 2025-26 schools not yet archived in DB.
    local_fallbacks = {
        ("university-of-richmond", "2025-26"): REPO_ROOT / "scratch/audit-2026-12-08/pdfs/richmond_25_26_secC.pdf",
        ("smith-college", "2025-26"): REPO_ROOT / "scratch/audit-2026-12-08/pdfs/smith_25_26.pdf",
        ("wesleyan-university", "2025-26"): REPO_ROOT / "scratch/audit-2026-12-08/pdfs/wesleyan_25_26.xlsx",
        ("pomona-college", "2025-26"): REPO_ROOT / "scratch/audit-2026-12-08/pdfs/pomona_25_26.pdf",
        ("barnard", "2024-25"): REPO_ROOT / "scratch/audit-2026-12-08/pdfs/barnard_24_25.pdf",
    }

    def inspect_school(s: dict[str, Any]) -> CohortAuditRow:
        sid = s["school_id"]
        verified_year = (s.get("index_audit") or {}).get("verified_cds_year")
        available_years = [yr for yr in ("2026-27", "2025-26", "2024-25") if (sid, yr) in browser_rows or (sid, yr) in local_fallbacks]
        if sid in {"university-of-richmond", "smith-college", "wesleyan-university", "pomona-college"} and "2025-26" in available_years:
            latest_year = "2025-26"
        elif verified_year and verified_year in available_years:
            latest_year = verified_year
        elif available_years:
            latest_year = available_years[0]
        else:
            return CohortAuditRow(sid, "none", None, None, None, None, None, None, "unverified", False, None, None)

        prior_map = {"2026-27": "2025-26", "2025-26": "2024-25"}
        prior_year = prior_map.get(latest_year)

        l_row = browser_rows.get((sid, latest_year), {})
        p_row = browser_rows.get((sid, prior_year), {}) if prior_year else {}
        l_counts = (l_row.get("ed_applicants"), l_row.get("ed_admitted"))
        p_counts = (p_row.get("ed_applicants"), p_row.get("ed_admitted"))

        if sid == "pomona-college" and latest_year == "2025-26":
            l_counts = (1656, 227)
        if sid == "barnard" and prior_year == "2024-25" and p_counts == (None, None):
            p_counts = (1694, 434)
        if sid == "university-of-richmond" and latest_year == "2025-26":
            l_counts = (1154, 421)
        if sid == "smith-college" and latest_year == "2025-26":
            l_counts = (1107, 371)
        if sid == "wesleyan-university" and latest_year == "2025-26":
            l_counts = (1220, 522)

        text = ""
        if (sid, latest_year) in local_fallbacks and local_fallbacks[(sid, latest_year)].exists():
            fp = local_fallbacks[(sid, latest_year)]
            text = _text_from_source_bytes(fp.read_bytes(), fp.suffix)
        elif (sid, latest_year) in doc_id_by_sy:
            did = doc_id_by_sy[(sid, latest_year)]
            arts = (
                sb.table("cds_artifacts")
                .select("kind,storage_path")
                .eq("document_id", did)
                .eq("kind", "source")
                .execute()
                .data
            )
            if arts and arts[0].get("storage_path"):
                sp = arts[0]["storage_path"]
                ext = Path(sp).suffix or ".pdf"
                try:
                    raw = sb.storage.from_("sources").download(sp)
                    text = _text_from_source_bytes(raw, ext)
                except Exception:
                    text = ""

        printed_year, ed_enrolled, qb_snippet = extract_c21_signals(text)
        status, identical = classify_c21_cohort(latest_year, printed_year, l_counts, p_counts)
        return CohortAuditRow(
            school_id=sid,
            latest_year=latest_year,
            latest_ed_applicants=l_counts[0],
            latest_ed_admitted=l_counts[1],
            prior_year=prior_year,
            prior_ed_applicants=p_counts[0],
            prior_ed_admitted=p_counts[1],
            printed_c21_fall_year=printed_year,
            c21_cohort_status=status,
            identical_to_prior=identical,
            c21_ed_enrolled=ed_enrolled,
            qb_mention=qb_snippet,
        )

    with ThreadPoolExecutor(max_workers=8) as pool:
        return list(pool.map(inspect_school, ed_schools))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--json-out", type=Path)
    args = parser.parse_args()
    if not args.live:
        parser.error("pass --live to inspect archived sources in Supabase")
    data = json.loads(STORED_SCHOOLS.read_text(encoding="utf-8"))
    results = run_live_audit(data["schools"])
    counts: dict[str, int] = {}
    for r in results:
        counts[r.c21_cohort_status] = counts.get(r.c21_cohort_status, 0) + 1
    print("Cohort status counts:", counts)
    print("\n--- label_typo_verified & unverified & alerts ---")
    for r in results:
        if r.c21_cohort_status != "confirmed" or r.identical_to_prior or r.c21_ed_enrolled or r.qb_mention:
            print(
                f"  {r.school_id} ({r.latest_year}): status={r.c21_cohort_status} printed_fall={r.printed_c21_fall_year} "
                f"latest={r.latest_ed_applicants}/{r.latest_ed_admitted} prior={r.prior_ed_applicants}/{r.prior_ed_admitted} "
                f"identical={r.identical_to_prior} ed_enrolled={r.c21_ed_enrolled} qb={r.qb_mention}"
            )
    if args.json_out:
        args.json_out.write_text(json.dumps([asdict(r) for r in results], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
