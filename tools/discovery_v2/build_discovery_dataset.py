#!/usr/bin/env python3
"""Build the PRD 049 static discovery dataset.

Reads cached NCES IPEDS tables, the College Scorecard institution file and a
read-only Quadfile CDS snapshot, and writes:

  web/public/data/discovery/v1/schools-core.{hash}.json      clean 4-year universe
  web/public/data/discovery/v1/schools-extended.{hash}.json  specialty / online-only / tiny
  web/public/data/discovery/v1/manifest.json
  web/src/lib/__fixtures__/discovery-parity.json             persona top-20s for the TS test
  scratch/discovery_v2/audit-report.md                       6-persona sanity report

Every scored axis is federal. CDS values ship as source-dated detail fields
and opt-in filters only. The build stops (exit 1) when a guard fails: GR
race columns change across pooled years (OMB SPD-15), a proprietary
ranking key appears, a cohort under 30 would ship a rate or gap, a gap
escapes its gate, or a single-year GR rate fails to reconcile with DRVGR.

Inputs (see README.md for where each file comes from):

  python3 tools/discovery_v2/build_discovery_dataset.py \
      --ipeds-dir scratch/ipeds --cds-cache scratch/discovery_v2/cds-cache.json
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import hashlib
import io
import json
import math
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterator, Optional

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import audit_report  # noqa: E402
import ranker  # noqa: E402
import stats as st  # noqa: E402

REPO_ROOT = HERE.parents[1]
sys.path.insert(0, str(REPO_ROOT))
from tools.browser_backend.approved import DATA, filing  # noqa: E402

DEFAULT_IPEDS_DIR = REPO_ROOT / "scratch" / "ipeds"
DEFAULT_CDS_CACHE = REPO_ROOT / "scratch" / "discovery_v2" / "cds-cache.json"
OUT_DIR = REPO_ROOT / "web" / "public" / "data" / "discovery" / "v1"
FIXTURE_PATH = REPO_ROOT / "web" / "src" / "lib" / "__fixtures__" / "discovery-parity.json"
REPORT_PATH = REPO_ROOT / "scratch" / "discovery_v2" / "audit-report.md"
NICKNAMES_PATH = REPO_ROOT / "data" / "search_nicknames.yaml"
ACRONYMS_PATH = REPO_ROOT / "data" / "college-acronyms.json"
CONCEPTS_PATH = HERE / "major_concepts.json"
PERSONAS_PATH = HERE / "personas.json"

SCHEMA_VERSION = 1
# GR2022-GR2024 report the bachelor's cohorts that entered in fall 2016-2018.
POOL_YEARS = (2022, 2023, 2024)
WINDOW_LABEL = "2016–18 entering classes"
RELEASE_DIRS = {2022: "2022-23-final", 2023: "2023-24-final", 2024: "2024-25-provisional"}
LATEST = 2024
# EF2024D (student-to-faculty ratio) is not in the Access export used for the
# rest of 2024-25; it comes from the NCES data-center CSV.
EF2024D_DIR = "2024-25-datacenter"

# Carnegie 2021 basic codes treated as special focus (keeps 28, engineering schools).
SPECIAL_FOCUS_C21 = {14, 24, 25, 26, 27, 29, 30, 31, 32}
TINY_UG = 250
# Pooled 6-year rate column per group in GR / reconciliation target in DRVGR.
GR_GROUPS = {
    "black": ("GRBKAAT", "GBA6RTBK"),
    "hispanic": ("GRHISPT", "GBA6RTHS"),
    "intl": ("GRNRALT", "GBA6RTNR"),
    "asian": ("GRASIAT", "GBA6RTAS"),
}
RECONCILE_GROUPS = {"overall": ("GRTOTLT", "GBA6RTT"), **GR_GROUPS, "two_or_more": ("GR2MORT", "GBA6RT2M")}
EF_COLUMNS = {"black": "EFBKAAT", "hispanic": "EFHISPT", "intl": "EFNRALT", "asian": "EFASIAT", "two_or_more": "EF2MORT"}
SCORED_GROUPS = ranker.GROUPS  # black, hispanic, pell, intl, asian
HOUSING_DIVERGENCE_PTS = 25.0
INTL_AID_MIN = 1000
BAD_FLAG = {"2", "4"}  # institution-level imputation in FLAGS STAT_*

# Percentile key -> (higher is better).
DIRECTIONS = {
    "overall_grad": True,
    "residential": True,
    "faculty_access": False,
    "inst_grant": True,
    "low_debt": False,
    "earnings": True,
    **{f"net_price_{b}": False for b in ranker.NET_PRICE_BRACKETS},
    **{f"outcome_{g}": True for g in SCORED_GROUPS},
    **{f"community_{g}": True for g in SCORED_GROUPS},
}


# --------------------------------------------------------------------------
# Input files
# --------------------------------------------------------------------------


# Files kept at the top of --ipeds-dir, with no release.json beside them.
TOP_LEVEL_RELEASES = {
    "C2024_A": "2023-24 Completions (NCES C2024_A, July 2023-June 2024 awards)",
    "scorecard-institution": "College Scorecard Most-Recent-Cohorts-Institution",
}


class Sources:
    """Locates cached tables and records what was read, for the manifest."""

    def __init__(self, ipeds_dir: Path):
        self.ipeds_dir = ipeds_dir
        self.used: dict[str, dict[str, Any]] = {}

    def _file(self, subdir: str, table: str) -> Path:
        base = self.ipeds_dir / subdir if subdir else self.ipeds_dir
        for name in (f"{table}.csv", f"{table}.zip", f"{table.lower()}.zip"):
            if (base / name).exists():
                return base / name
        raise FileNotFoundError(f"{table} not found in {base} (expected {table}.csv or {table}.zip)")

    def rows(self, subdir: str, table: str) -> Iterator[dict[str, str]]:
        path = self._file(subdir, table)
        self._record(subdir, table, path)
        if path.suffix == ".csv":
            with path.open("r", encoding="utf-8-sig", newline="") as f:
                yield from _upper_rows(f)
            return
        with zipfile.ZipFile(path) as zf:
            inner = next(n for n in zf.namelist() if n.lower().endswith(".csv") and not n.startswith("__MACOSX"))
            with zf.open(inner) as raw:
                yield from _upper_rows(io.TextIOWrapper(raw, encoding="utf-8-sig", errors="replace", newline=""))

    def header(self, subdir: str, table: str) -> list[str]:
        return list(next(self.rows(subdir, table)).keys())

    def _record(self, subdir: str, table: str, path: Path) -> None:
        if table in self.used:
            return
        release = TOP_LEVEL_RELEASES.get(table, subdir)
        meta_path = path.parent / "release.json"
        if meta_path.exists():
            meta = json.loads(meta_path.read_text())
            release = f"{meta['collection_year']} {meta['release_type']} ({meta['release_date_text']})"
        elif subdir == EF2024D_DIR:
            release = "2024-25 NCES data-center CSV"
        self.used[table] = {
            "table": table,
            "release": release,
            "file": path.name,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }


def _upper_rows(f: Any) -> Iterator[dict[str, str]]:
    for row in csv.DictReader(f):
        yield {(k or "").upper(): (v or "") for k, v in row.items()}


def index_by_unitid(
    rows: Iterator[dict[str, str]], keep: Optional[set[int]] = None, where: Optional[tuple[str, str]] = None
) -> dict[int, dict[str, str]]:
    out: dict[int, dict[str, str]] = {}
    for r in rows:
        uid = st.parse_int(r.get("UNITID"))
        if uid is None or (keep is not None and uid not in keep):
            continue
        if where and r.get(where[0], "").strip() != where[1]:
            continue
        out[uid] = r
    return out


# --------------------------------------------------------------------------
# Graduation cohorts
# --------------------------------------------------------------------------


class GradData:
    """GR, GR_PELL_SSL, FLAGS and DRVGR for the pooled years."""

    def __init__(self, src: Sources, universe: set[int]):
        self.gr: dict[int, dict[int, dict[str, dict[str, str]]]] = {}
        self.pell: dict[int, dict[int, dict[str, str]]] = {}
        self.flags: dict[int, dict[int, dict[str, str]]] = {}
        self.drv: dict[int, dict[int, dict[str, str]]] = {}
        self.headers: dict[int, list[str]] = {}
        for y in POOL_YEARS:
            d = RELEASE_DIRS[y]
            self.headers[y] = src.header(d, f"GR{y}")
            by_uid: dict[int, dict[str, dict[str, str]]] = defaultdict(dict)
            for r in src.rows(d, f"GR{y}"):
                uid = st.parse_int(r.get("UNITID"))
                grtype = r.get("GRTYPE", "").strip()
                if uid in universe and grtype in {"8", "12"}:
                    by_uid[uid][grtype] = r
            self.gr[y] = by_uid
            self.pell[y] = index_by_unitid(src.rows(d, f"GR{y}_PELL_SSL"), universe, ("PSGRTYPE", "2"))
            self.flags[y] = index_by_unitid(src.rows(d, f"FLAGS{y}"), universe)
            self.drv[y] = index_by_unitid(src.rows(d, f"DRVGR{y}"), universe)

    def cohort_year(self, year: int, uid: int, group: str) -> Optional[st.CohortYear]:
        if group == "pell":
            return st.pell_cohort_year(self.pell[year].get(uid))
        rows = self.gr[year].get(uid, {})
        column = "GRTOTLT" if group == "overall" else RECONCILE_GROUPS[group][0]
        return st.gr_cohort_year(rows.get("8"), rows.get("12"), column)

    def pooled(self, uid: int, group: str) -> Optional[st.PooledCohort]:
        """Pool usable years; a year whose GR survey was imputed (STAT_GR 2/4) is dropped."""
        return st.pool_years(
            None if st.year_is_imputed(self.flags[y].get(uid)) else self.cohort_year(y, uid, group)
            for y in POOL_YEARS
        )

    def reconcile(self, universe: set[int]) -> dict[str, dict[str, Any]]:
        """Each single year's GR rate vs. the NCES derived rate (exact integer match)."""
        results: dict[str, dict[str, Any]] = {}
        targets = {**{g: v[1] for g, v in RECONCILE_GROUPS.items()}, "pell": "PGBA6RT"}
        for y in POOL_YEARS:
            for group, drv_col in targets.items():
                compared = matched = drv_only = raw_only = 0
                mismatches: list[dict[str, Any]] = []
                for uid in sorted(universe):
                    drv_val = st.parse_nonneg_int(self.drv[y].get(uid, {}).get(drv_col))
                    cy = self.cohort_year(y, uid, group)
                    raw_ok = cy is not None and cy.sub_den > 0
                    if drv_val is None:
                        raw_only += raw_ok
                        continue
                    if not raw_ok:
                        drv_only += 1
                        mismatches.append({"unitid": uid, "drv": drv_val, "raw": None})
                        continue
                    compared += 1
                    if st.nces_rounding_matches(cy.sub_num, cy.sub_den, drv_val):
                        matched += 1
                    else:
                        mismatches.append({"unitid": uid, "drv": drv_val, "raw": [cy.sub_num, cy.sub_den]})
                results[f"{y}:{group}"] = {
                    "year": y,
                    "group": group,
                    "derived_column": drv_col,
                    "matched": matched,
                    "compared": compared,
                    "drv_only": drv_only,
                    "raw_only_no_derived": raw_only,
                    "mismatches": mismatches,
                }
        return results


# --------------------------------------------------------------------------
# Other sources
# --------------------------------------------------------------------------


def read_completions(src: Sources, universe: set[int]) -> tuple[dict[int, int], dict[int, dict[str, list[int]]]]:
    """C2024_A bachelor's (AWLEVEL=5): CIP 99 first-major total, and [first, second] per CIP."""
    totals: dict[int, int] = {}
    by_cip: dict[int, dict[str, list[int]]] = defaultdict(dict)
    for r in src.rows("", "C2024_A"):
        if r.get("AWLEVEL", "").strip() != "5":
            continue
        uid = st.parse_int(r.get("UNITID"))
        if uid not in universe:
            continue
        cip, major = r.get("CIPCODE", "").strip(), r.get("MAJORNUM", "").strip()
        count = st.parse_nonneg_int(r.get("CTOTALT"))
        if count is None or major not in {"1", "2"}:
            continue
        if cip == "99":
            if major == "1":
                totals[uid] = count
            continue
        by_cip[uid].setdefault(cip, [0, 0])[int(major) - 1] += count
    return totals, by_cip


SCORECARD_COLUMNS = (
    "PBI", "HSI", "WOMENONLY", "GRAD_DEBT_MDN", "MD_EARN_WNE_P10",
    *(f"{c}_{s}" for s in ("PUB", "PRIV") for c in ("NPT4", "NPT4_048", "NPT43", "NPT44", "NPT45")),
)


def read_scorecard(src: Sources, universe: set[int]) -> dict[int, dict[str, str]]:
    out: dict[int, dict[str, str]] = {}
    for r in src.rows("", "scorecard-institution"):
        uid = st.parse_int(r.get("UNITID"))
        if uid in universe:
            out[uid] = {c: r.get(c, "") for c in SCORECARD_COLUMNS}
    return out


def match_concept(by_cip: dict[str, list[int]], concept: dict[str, Any]) -> tuple[int, int]:
    exact, prefixes = set(concept["cips"]), tuple(concept["prefixes"])
    first = second = 0
    for cip, (f, s) in by_cip.items():
        if cip in exact or (prefixes and cip.startswith(prefixes)):
            first += f
            second += s
    return first, second


def load_nicknames(path: Path) -> dict[str, list[str]]:
    data = yaml.safe_load(path.read_text()) or {}
    return {n["school_id"]: list(n.get("aliases") or []) for n in data.get("nicknames") or []}


def load_acronyms(path: Path) -> dict[int, list[str]]:
    """unitid -> search acronyms from data/college-acronyms.json (issue #680).

    A missing file is an error, not "no acronyms": a typo in --acronyms would
    otherwise strip every acronym from the published dataset.
    """
    if not path.exists():
        raise FileNotFoundError(f"acronyms file not found: {path}")
    data = json.loads(path.read_text())
    return {int(uid): [a["token"] for a in s.get("aliases") or []] for uid, s in (data.get("schools") or {}).items()}


def merge_aliases(nicknames: list[str], acronyms: list[str]) -> list[str]:
    """Nicknames unchanged, then each acronym whose letters-and-digits form is not already there."""

    def key(alias: str) -> str:
        return "".join(ch for ch in alias.lower() if ch.isascii() and ch.isalnum())

    out = list(nicknames)
    seen = {key(a) for a in nicknames}
    for alias in acronyms:
        k = key(alias)
        if k and k not in seen:
            seen.add(k)
            out.append(alias)
    return out


# --------------------------------------------------------------------------
# Records
# --------------------------------------------------------------------------


def r1(x: Optional[float]) -> Optional[float]:
    return None if x is None else st.round_half_up(x, 1)


def pct_of(n: Optional[int], d: Optional[int]) -> Optional[float]:
    return r1(100.0 * n / d) if n is not None and d else None


def require_submit_rates(cache: dict[str, Any]) -> None:
    """Without the share, a 0% filing's SAT range would be published unnoticed."""
    missing = sum(1 for row in cache["browser"].values() if "sat_submit_rate" not in row)
    if missing:
        raise st.BuildGuardError(f"CDS cache: {missing} browser rows lack sat_submit_rate")


def cds_blocks(uid: int, cache: dict[str, Any]) -> dict[str, Any]:
    key = str(uid)
    out: dict[str, Any] = {"admissions": None, "merit": None, "campus": None}
    b = cache["browser"].get(key)
    if b:
        rate = st.parse_float(b.get("acceptance_rate"))
        # PRD 041 Amendment A: no SAT range when this filing says nobody sent scores.
        no_sat = st.parse_float(b.get("sat_submit_rate")) == 0
        out["admissions"] = {
            "year": b.get("canonical_year"),
            "admit_rate_pct": r1(100.0 * rate) if rate is not None and 0 < rate <= 1 else None,
            "sat25": None if no_sat else st.parse_int(b.get("sat_composite_p25")),
            "sat75": None if no_sat else st.parse_int(b.get("sat_composite_p75")),
            "yield_pct": pct_from_unit(b.get("yield_rate")),
            "retention_pct": pct_from_unit(b.get("retention_rate")),
        }
    m = cache["merit"].get(key)
    if m:
        share, avg = st.parse_float(m.get("merit_share")), st.parse_float(m.get("merit_avg"))
        intl = st.parse_float(m.get("avg_international_aid"))
        out["merit"] = {
            "year": m.get("canonical_year"),
            # Published $0 stays 0 (distinct from null = not published).
            "pct": r1(100.0 * share) if share is not None else None,
            "avg": int(round(avg)) if avg is not None else None,
            "basis": m.get("merit_basis") if share is not None else None,
            # H6 under $1,000 is treated as a parse glitch (often a headcount read as dollars).
            "intl_aid_avg": int(round(intl)) if intl is not None and intl >= INTL_AID_MIN else None,
        }
    c = cache["cds"].get(key)
    if c:
        housing = bounded_pct(c.get("f112_all_housing_pct"))
        small = bounded_pct(c.get("small_class_lt20_pct"))
        if housing is not None or small is not None:
            out["campus"] = {"year": c.get("canonical_year"), "housing_pct": housing, "small_classes_pct": small}
    item = filing(b) if b else None
    if item:
        for row in item["topics"]:
            if row["topic"] == "C1":
                if "admit_rate" in row.get("withhold", []):
                    out["admissions"]["admit_rate_pct"] = None
                elif rate is not None and row["share"] is not None:
                    out["admissions"]["admit_rate_pct"] = r1(100 * row["share"])
            if row["topic"] == "I3" and row["share"] is not None:
                campus = out["campus"] or {"year": item["year"], "housing_pct": None}
                if campus["year"] == item["year"]:
                    campus["small_classes_pct"] = r1(100 * row["share"])
                    out["campus"] = campus
    return out


def bounded_pct(val: Any) -> Optional[float]:
    """A CDS percent (0-100) at one decimal; anything unparseable or out of range is dropped."""
    f = st.parse_float(val)
    return r1(f) if f is not None and 0 <= f <= 100 else None


def pct_from_unit(val: Any) -> Optional[float]:
    f = st.parse_float(val)
    return r1(100.0 * f) if f is not None and 0 <= f <= 1 else None


def admit_block(uid: int, cds: dict[str, Any], adm: dict[str, str], ic: dict[str, str]) -> dict[str, Any]:
    """Admit rate in percent at 1 decimal; the selectivity cap compares this same value."""
    cds_adm = cds["admissions"]
    if cds_adm and cds_adm["admit_rate_pct"] is not None:
        return {"rate_pct": cds_adm["admit_rate_pct"], "source": f"CDS {cds_adm['year']}", "open_admission": False}
    applied, admitted = st.parse_nonneg_int(adm.get("APPLCN")), st.parse_nonneg_int(adm.get("ADMSSN"))
    if applied and admitted is not None and admitted <= applied:
        return {"rate_pct": pct_of(admitted, applied), "source": "IPEDS Fall 2024", "open_admission": False}
    return {"rate_pct": None, "source": None, "open_admission": ic.get("OPENADMP", "").strip() == "1"}


def faculty_block(hd: dict[str, str], s_is: Optional[dict[str, str]], eap: Optional[dict[str, str]], flags: dict[str, str]) -> Optional[dict[str, Any]]:
    """Full-time instructional staff by race (S2024_IS) and medical-school share (EAP2024).

    Drawer and export only. MEDICAL=1 universities bundle medical faculty into
    S2024_IS; when the medical school reports under another UNITID the share
    is 'separate_campus' (shown as '0% (separate medical campus)').
    """
    if s_is is None or flags.get("STAT_S", "").strip() in BAD_FLAG:
        return None
    total = st.parse_nonneg_int(s_is.get("HRTOTLT"))
    if not total:
        return None
    medical = hd.get("MEDICAL", "").strip() == "1"
    eap_ok = eap is not None and flags.get("STAT_EAP", "").strip() not in BAD_FLAG
    eap_ft = st.parse_nonneg_int(eap.get("EAPFT")) if eap_ok else None
    eap_med = st.parse_nonneg_int(eap.get("EAPFTMED")) if eap_ok else None
    if not medical:
        med_status, med_share = "none", None
    elif eap_ft and eap_med:
        med_status, med_share = "bundled", pct_of(eap_med, eap_ft)
    else:
        med_status, med_share = "separate_campus", None
    return {
        "total": total,
        "black_pct": pct_of(st.parse_nonneg_int(s_is.get("HRBKAAT")), total),
        "hispanic_pct": pct_of(st.parse_nonneg_int(s_is.get("HRHISPT")), total),
        "asian_pct": pct_of(st.parse_nonneg_int(s_is.get("HRASIAT")), total),
        "intl_pct": pct_of(st.parse_nonneg_int(s_is.get("HRNRALT")), total),
        "medical": med_status,
        "medical_share_pct": med_share,
    }


def overall_block(pool: Optional[st.PooledCohort]) -> Optional[dict[str, Any]]:
    if pool is None:
        return None
    ok = pool.n >= st.MIN_REPORT_N
    return {"n": pool.n, "rate": r1(pool.rate) if ok else None, "years": pool.years}


def group_block(group: str, pool: Optional[st.PooledCohort], hbcu_or_pbi: bool) -> Optional[dict[str, Any]]:
    """Subgroup outcome. Under 30 students only n and the status ship (nulled before serialization).

    The shrunk rate orders schools (via its percentile) and is not shipped;
    cards show the exact pooled rate. `years` < 3 means a partial window.
    """
    if pool is None:
        return None
    status = st.gap_status(group, pool, hbcu_or_pbi)
    ok = pool.n >= st.MIN_REPORT_N
    return {
        "n": pool.n,
        "rate": r1(pool.rate) if ok else None,
        "rest_n": pool.rest_n,
        "gap": r1(st.gap_points(pool)) if status == st.GAP_REPORTABLE else None,
        "gap_status": status,
        "years": pool.years,
    }


class Builder:
    def __init__(self, ipeds_dir: Path, cds_cache: Path, acronyms: Path = ACRONYMS_PATH):
        self.src = Sources(ipeds_dir)
        self.cache = json.loads(cds_cache.read_text())
        require_submit_rates(self.cache)
        self.cds_cache_path = cds_cache
        self.concepts = json.loads(CONCEPTS_PATH.read_text())["concepts"]
        self.nicknames = load_nicknames(NICKNAMES_PATH)
        self.acronyms = load_acronyms(acronyms)
        self.funnel: Counter[str] = Counter()

    def load(self) -> None:
        d = RELEASE_DIRS[LATEST]
        hd_all = index_by_unitid(self.src.rows(d, "HD2024"))
        self.hd = {u: r for u, r in hd_all.items() if r.get("ICLEVEL", "").strip() == "1" and r.get("DEGGRANT", "").strip() == "1"}
        u4 = set(self.hd)
        st.assert_race_columns_stable({y: self.src.header(RELEASE_DIRS[y], f"GR{y}") for y in POOL_YEARS})
        self.grad = GradData(self.src, u4)
        self.reconciliation = self.grad.reconcile(u4)
        self.ic = index_by_unitid(self.src.rows(d, "IC2024"), u4)
        self.adm = index_by_unitid(self.src.rows(d, "ADM2024"), u4)
        self.cost = index_by_unitid(self.src.rows(d, "COST1_2024"), u4)
        self.drvef = index_by_unitid(self.src.rows(d, "DRVEF2024"), u4)
        self.ef = index_by_unitid(self.src.rows(d, "EF2024A"), u4, ("EFALEVEL", "2"))
        self.efd = index_by_unitid(self.src.rows(EF2024D_DIR, "EF2024D"), u4)
        self.sfa = index_by_unitid(self.src.rows(d, "SFA2324"), u4)
        self.s_is = index_by_unitid(self.src.rows(d, "S2024_IS"), u4, ("SISCAT", "1"))
        self.eap = index_by_unitid(self.src.rows(d, "EAP2024"), u4, ("EAPCAT", "21000"))
        self.flags24 = self.grad.flags[LATEST]
        self.scorecard = read_scorecard(self.src, u4)
        self.bach_totals, self.cips = read_completions(self.src, u4)

    def universe(self) -> dict[int, list[str]]:
        """unitid -> extended reasons ([] means the clean core universe)."""
        out: dict[int, list[str]] = {}
        for uid in sorted(self.hd):
            hd = self.hd[uid]
            if hd.get("CYACTIVE", "").strip() != "1":
                self.funnel["excluded_inactive"] += 1
                continue
            if hd.get("CONTROL", "").strip() == "3":
                self.funnel["excluded_for_profit"] += 1
                continue
            ug = st.parse_nonneg_int(self.ef.get(uid, {}).get("EFTOTLT"))
            # Must award bachelor's degrees: C2024_A bachelor's > 0, or bachelor's
            # completers in the GR window (a cohort with 0 completers does not count).
            overall = self.grad.pooled(uid, "overall")
            if not ug or (self.bach_totals.get(uid, 0) <= 0 and not (overall and overall.completers > 0)):
                self.funnel["excluded_no_ug_or_bachelors"] += 1
                continue
            reasons = []
            if st.parse_int(hd.get("C21BASIC")) in SPECIAL_FOCUS_C21:
                reasons.append("special_focus")
            if self.ic.get(uid, {}).get("DISTNCED", "").strip() == "1":
                reasons.append("distance_only")
            if ug < TINY_UG:
                reasons.append("tiny")
            self.funnel["core" if not reasons else "extended"] += 1
            for r in reasons:
                self.funnel[f"extended_{r}"] += 1
            out[uid] = reasons
        return out

    def badges(self, uid: int) -> list[str]:
        hd, ic, sc = self.hd[uid], self.ic.get(uid, {}), self.scorecard.get(uid, {})
        out = []
        if hd.get("HBCU", "").strip() == "1":
            out.append("hbcu")
        if sc.get("PBI", "").strip() == "1":
            out.append("pbi")
        if sc.get("HSI", "").strip() == "1":
            out.append("hsi")
        if hd.get("TRIBAL", "").strip() == "1":
            out.append("tribal")
        if (st.parse_int(ic.get("RELAFFIL")) or 0) > 0:
            out.append("religious")
        if sc.get("WOMENONLY", "").strip() == "1":
            out.append("womens")
        return out

    def record(self, uid: int, reasons: list[str]) -> dict[str, Any]:
        hd, sc = self.hd[uid], self.scorecard.get(uid, {})
        ug = st.parse_nonneg_int(self.ef[uid].get("EFTOTLT"))
        drvef = self.drvef.get(uid, {})
        directory = self.cache["directory"].get(str(uid)) or {}
        slug = directory.get("school_id") if directory.get("in_scope") else None
        cds = cds_blocks(uid, self.cache)
        ef = self.ef[uid]
        sfa = self.sfa.get(uid, {})
        badges = self.badges(uid)

        # Fall 2024 undergraduate headcounts (EF2024A); share = n / ug. Pell is
        # SFA2324 undergraduates awarded Pell, with NCES's own percent.
        enrollment: dict[str, Any] = {g: st.parse_nonneg_int(ef.get(col)) for g, col in EF_COLUMNS.items()}
        pell_n, pell_p = st.parse_nonneg_int(sfa.get("UPGRNTN")), st.parse_float(sfa.get("UPGRNTP"))
        both = pell_n is not None and pell_p is not None
        enrollment["pell"], enrollment["pell_pct"] = (pell_n, pell_p) if both else (None, None)

        majors: dict[str, Any] = {}
        bach = self.bach_totals.get(uid)
        for c in self.concepts:
            first, second = match_concept(self.cips.get(uid, {}), c)
            if first + second > 0:
                # [degrees (first + second majors), second majors, depth percentile tenths]
                majors[c["id"]] = [first + second, second, None]

        cost_row = self.cost.get(uid, {})
        roomcap = st.parse_nonneg_int(cost_row.get("ROOMCAP"))
        room = cost_row.get("ROOM", "").strip()
        residential = None
        if room == "1" and roomcap is not None and ug:
            residential = r1(min(100.0, 100.0 * roomcap / ug))
        elif room == "2":
            residential = 0.0
        housing = (cds["campus"] or {}).get("housing_pct")
        efd = self.efd.get(uid, {})
        stufacr = st.parse_nonneg_int(efd.get("STUFACR")) if efd.get("XSTUFACR", "").strip() == "R" else None
        if stufacr is not None and stufacr <= 0:
            stufacr = None

        sfx = "PUB" if hd.get("CONTROL", "").strip() == "1" else "PRIV"
        # IGRNT_* describe full-time, first-time degree/certificate-seeking
        # undergraduates (SFA Group 2), so the denominator is that cohort's
        # count, SCUGFFN; SCFA2 counts all undergraduates (Group 1).
        igrnt_t, cohort = st.parse_float(sfa.get("IGRNT_T")), st.parse_nonneg_int(sfa.get("SCUGFFN"))
        return {
            "unitid": uid,
            "slug": slug,
            "name": hd.get("INSTNM", "").strip(),
            "aliases": merge_aliases(self.nicknames.get(slug or "", []), self.acronyms.get(uid, [])),
            "city": hd.get("CITY", "").strip(),
            "state": hd.get("STABBR", "").strip(),
            "control": st.parse_int(hd.get("CONTROL")),
            "region": st.parse_int(hd.get("OBEREG")),
            "locale": st.parse_int(hd.get("LOCALE")),
            "carnegie_basic": st.parse_int(hd.get("C21BASIC")),
            "relaffil": st.parse_int(self.ic.get(uid, {}).get("RELAFFIL")) if "religious" in badges else None,
            "universe": "extended" if reasons else "core",
            "extended_reasons": reasons,
            "ug": ug,
            "bachelors": bach,
            "grad_share_pct": pct_of(st.parse_nonneg_int(drvef.get("EFGRAD")), st.parse_nonneg_int(drvef.get("ENRTOT"))),
            "badges": badges,
            "admit": admit_block(uid, cds, self.adm.get(uid, {}), self.ic.get(uid, {})),
            "enrollment": enrollment,
            "majors": majors,
            "campus": {
                "residential_pct": residential,
                "cds_housing_pct": housing,
                "housing_diverges": housing is not None and residential is not None and abs(housing - residential) > HOUSING_DIVERGENCE_PTS,
                "student_faculty_ratio": stufacr,
            },
            "cost": {
                "net_price": {
                    "avg": st.parse_int(sc.get(f"NPT4_{sfx}")),
                    "0_48k": st.parse_int(sc.get(f"NPT4_048_{sfx}")),
                    "48_75k": st.parse_int(sc.get(f"NPT43_{sfx}")),
                    "75_110k": st.parse_int(sc.get(f"NPT44_{sfx}")),
                    "110k_plus": st.parse_int(sc.get(f"NPT45_{sfx}")),
                },
                "inst_grant_pct": st.parse_float(sfa.get("IGRNT_P")),
                "inst_grant_avg": st.parse_int(sfa.get("IGRNT_A")),
                # Total institutional grant aid / full-time first-time cohort (non-recipients count as $0).
                "inst_grant_per_student": int(round(igrnt_t / cohort)) if igrnt_t is not None and cohort else None,
                "median_debt": st.parse_int(sc.get("GRAD_DEBT_MDN")),
                "earnings_10yr": st.parse_int(sc.get("MD_EARN_WNE_P10")),
            },
            "faculty": faculty_block(hd, self.s_is.get(uid), self.eap.get(uid), self.flags24.get(uid, {})),
            "cds": cds,
            "grad": {},
            "pct": {},
        }

    def build(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
        self.load()
        members = self.universe()
        pools = {uid: {g: self.grad.pooled(uid, g) for g in ("overall", *SCORED_GROUPS)} for uid in members}
        core_ids = {u for u, r in members.items() if not r}

        # Group prior: median unshrunk pooled rate over clean-universe cohorts of 30+.
        self.mu = {
            g: st.median([p.rate for u in core_ids if (p := pools[u][g]) is not None and p.n >= st.MIN_REPORT_N])
            for g in SCORED_GROUPS
        }
        records = [self.record(uid, members[uid]) for uid in sorted(members)]
        exact: dict[int, dict[str, Optional[float]]] = {}
        for rec in records:
            uid = rec["unitid"]
            hbcu_or_pbi = bool({"hbcu", "pbi"} & set(rec["badges"]))
            rec["grad"]["overall"] = overall_block(pools[uid]["overall"])
            ex: dict[str, Optional[float]] = {}
            ov = pools[uid]["overall"]
            ex["overall_grad"] = ov.rate if ov and ov.n >= st.MIN_REPORT_N else None
            for g in SCORED_GROUPS:
                p = pools[uid][g]
                rec["grad"][g] = group_block(g, p, hbcu_or_pbi)
                ex[f"outcome_{g}"] = st.shrink(p.completers, p.n, self.mu[g]) if p and p.n >= st.MIN_REPORT_N else None
            exact[uid] = ex
        self.apply_percentiles(records, core_ids, exact)
        core = [r for r in records if r["universe"] == "core"]
        extended = [r for r in records if r["universe"] == "extended"]
        meta = {"funnel": dict(self.funnel), "mu": self.mu, "reconciliation": self.reconciliation}
        return core, extended, meta

    def apply_percentiles(self, records: list[dict[str, Any]], core_ids: set[int], exact: dict[int, dict[str, Optional[float]]]) -> None:
        """Fixed-universe percentiles: every school is placed on the clean core distribution."""
        core = [r for r in records if r["unitid"] in core_ids]

        # Community presence: 50/50 blend of undergraduate share and log1p(headcount),
        # each min-max normalized over the core universe, then ranked.
        for g in SCORED_GROUPS:
            presence = {r["unitid"]: community_inputs(r, g) for r in records}
            pairs = [presence[r["unitid"]] for r in core if presence[r["unitid"]]]
            max_share = max(s for s, _ in pairs) or 1.0
            max_log = max(math.log1p(n) for _, n in pairs) or 1.0
            for uid, sn in presence.items():
                exact[uid][f"community_{g}"] = (
                    0.5 * sn[0] / max_share + 0.5 * math.log1p(sn[1]) / max_log if sn else None
                )

        for r in records:
            ex = exact[r["unitid"]]
            ex["residential"] = r["campus"]["residential_pct"]
            ex["faculty_access"] = r["campus"]["student_faculty_ratio"]
            ex["inst_grant"] = r["cost"]["inst_grant_per_student"]
            ex["low_debt"] = r["cost"]["median_debt"]
            ex["earnings"] = r["cost"]["earnings_10yr"]
            for b in ranker.NET_PRICE_BRACKETS:
                ex[f"net_price_{b}"] = r["cost"]["net_price"][b]

        for key, higher in DIRECTIONS.items():
            scale = st.PercentileScale((exact[u][key] for u in core_ids if exact[u][key] is not None), higher)
            for r in records:
                r["pct"][key] = scale.tenths(exact[r["unitid"]][key])

        # Major depth: rank of degree count among core schools awarding any degree in the concept.
        # log1p(count) is monotone, so its rank equals the rank of the count itself.
        for c in self.concepts:
            cid = c["id"]
            scale = st.PercentileScale(r["majors"][cid][0] for r in core if cid in r["majors"])
            for r in records:
                if cid in r["majors"]:
                    r["majors"][cid][2] = scale.tenths(r["majors"][cid][0])


def community_inputs(rec: dict[str, Any], group: str) -> Optional[tuple[float, int]]:
    """(undergraduate share %, headcount) behind the community-presence axis."""
    e = rec["enrollment"]
    n = e.get(group)
    if n is None:
        return None
    if group == "pell":
        return e["pell_pct"], n
    return (100.0 * n / rec["ug"], n) if rec["ug"] else None


# --------------------------------------------------------------------------
# Serialization, guards, outputs
# --------------------------------------------------------------------------


def dumps(obj: Any) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def check_reconciliation(reconciliation: dict[str, dict[str, Any]]) -> None:
    bad = {k: len(v["mismatches"]) for k, v in reconciliation.items() if v["mismatches"]}
    if bad:
        raise st.BuildGuardError(f"single-year GR reconciliation failed: {bad}")


def guard_payload(raw: bytes) -> dict[str, Any]:
    """Guards run on the exact bytes that will be written."""
    payload = json.loads(raw)
    st.assert_no_ranking_fields(payload)
    st.assert_small_cohorts_suppressed(payload["schools"])
    st.assert_gaps_gated(payload["schools"])
    st.assert_inst_grant_consistent(payload["schools"])
    return payload


def write_hashed(out_dir: Path, stem: str, raw: bytes) -> dict[str, Any]:
    digest = hashlib.sha256(raw).hexdigest()
    name = f"{stem}.{digest[:12]}.json"
    for stale in out_dir.glob(f"{stem}.*.json"):
        if stale.name != name:
            stale.unlink()
    (out_dir / name).write_bytes(raw)
    return {"file": name, "sha256": digest, "bytes": len(raw), "gzip_bytes": len(gzip.compress(raw, 9, mtime=0))}


DEFAULT_FILTERS: dict[str, Any] = {
    "majors": [], "missions": [], "locales": [], "sizes": [], "controls": [], "regions": [],
    "admitBand": None, "requireCdsMerit": False, "requireCdsIntlAid": False, "requireSmallClasses": False,
}
DEFAULT_WEIGHTS: dict[str, Any] = {
    "groups": [], "outcomes": "off", "community": "off", "overallGrad": "off", "majorDepth": "off",
    "residential": "off", "smallClasses": "off", "netPrice": "off", "netPriceBracket": "avg",
    "instGrant": "off", "lowDebt": "off", "earnings": "off",
}
MODES = ("balanced", "exclude_under_15", "unconstrained")


def load_personas(key: str = "personas") -> list[dict[str, Any]]:
    personas = json.loads(PERSONAS_PATH.read_text())[key]
    return [
        {
            **p,
            "universe": p.get("universe", "core"),
            "filters": {**DEFAULT_FILTERS, **p["filters"]},
            "weights": {**DEFAULT_WEIGHTS, **p["weights"]},
        }
        for p in personas
    ]


def persona_runs(
    core: list[dict[str, Any]], extended: list[dict[str, Any]], personas: list[dict[str, Any]]
) -> dict[str, dict[str, list[dict]]]:
    runs = {}
    for p in personas:
        pool = core + extended if p["universe"] == "all" else core
        runs[p["id"]] = {m: ranker.rank_schools(pool, p["filters"], p["weights"], m) for m in MODES}
    return runs


def build_fixture(files: dict[str, dict[str, Any]], cases: list[dict[str, Any]], runs: dict[str, dict[str, list[dict]]]) -> dict[str, Any]:
    """Expected top 20 per case and mode, with each row's full ordering breakdown."""
    return {
        "note": "Generated by tools/discovery_v2/build_discovery_dataset.py. Do not edit.",
        "core_file": files["core"]["file"],
        "core_sha256": files["core"]["sha256"],
        "extended_file": files["extended"]["file"],
        "extended_sha256": files["extended"]["sha256"],
        "top_n": ranker.TOP_N,
        "cases": [{k: p[k] for k in ("id", "title", "universe", "filters", "weights")} for p in cases],
        "expected": {
            pid: {
                mode: {
                    "match_count": len(rows),
                    "top": [
                        {"unitid": r["unitid"], "missing_key_data": r["missing_key_data"], "breakdown": fixture_breakdown(r["breakdown"])}
                        for r in rows[: ranker.TOP_N]
                    ],
                }
                for mode, rows in by_mode.items()
            }
            for pid, by_mode in runs.items()
        },
    }


def fixture_breakdown(b: dict[str, Any]) -> dict[str, Any]:
    return {k: b[k] for k in ("axes", "active_weight", "present_weight", "numerator")}


def refresh_aliases(out_dir: Path, fixture_path: Path, acronyms_path: Path) -> int:
    """Rewrite only `aliases` in the committed payloads, for an alias change without the IPEDS inputs.

    Uses the same merge_aliases() as a full build, re-runs the payload guards,
    re-hashes the files, updates the manifest's `files` block (everything else,
    built_at and the CDS snapshot included, describes the unchanged data) and
    regenerates the parity fixture, whose persona results do not read aliases.
    """
    manifest_path = out_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    nicknames = load_nicknames(NICKNAMES_PATH)
    acronyms = load_acronyms(acronyms_path)
    before = {k: manifest["files"][k]["gzip_bytes"] for k in ("core", "extended")}
    raws = {}
    for key in ("core", "extended"):
        payload = json.loads((out_dir / manifest["files"][key]["file"]).read_text())
        for school in payload["schools"]:
            school["aliases"] = merge_aliases(nicknames.get(school["slug"] or "", []), acronyms.get(school["unitid"], []))
        raws[f"schools-{key}"] = dumps(payload)
    try:
        payloads = {stem: guard_payload(raw) for stem, raw in raws.items()}
    except st.BuildGuardError as exc:
        print(f"BUILD FAILED: {exc}", file=sys.stderr)
        return 1
    files = {stem.replace("schools-", ""): write_hashed(out_dir, stem, raw) for stem, raw in raws.items()}
    manifest["files"] = files
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")

    cases = load_personas() + load_personas("parity_cases")
    core_rows, ext_rows = payloads["schools-core"]["schools"], payloads["schools-extended"]["schools"]
    runs = persona_runs(core_rows, ext_rows, cases)
    fixture_path.parent.mkdir(parents=True, exist_ok=True)
    fixture_path.write_text(json.dumps(build_fixture(files, cases, runs), separators=(",", ":")) + "\n")
    with_alias = sum(1 for rows in (core_rows, ext_rows) for s in rows if s["aliases"])
    print(
        f"aliases only: {with_alias} schools with aliases; gzip core {before['core']:,} -> {files['core']['gzip_bytes']:,} B, "
        f"extended {before['extended']:,} -> {files['extended']['gzip_bytes']:,} B"
    )
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ipeds-dir", type=Path, default=DEFAULT_IPEDS_DIR)
    ap.add_argument("--cds-cache", type=Path, default=DEFAULT_CDS_CACHE)
    ap.add_argument("--out-dir", type=Path, default=OUT_DIR)
    ap.add_argument("--fixture", type=Path, default=FIXTURE_PATH)
    ap.add_argument("--report", type=Path, default=REPORT_PATH)
    ap.add_argument("--acronyms", type=Path, default=ACRONYMS_PATH, help="data/college-acronyms.json (issue #680)")
    ap.add_argument(
        "--aliases-only",
        action="store_true",
        help="refresh only the aliases in the committed files (no IPEDS or CDS inputs needed)",
    )
    args = ap.parse_args(argv)

    if args.aliases_only:
        return refresh_aliases(args.out_dir, args.fixture, args.acronyms)

    builder = Builder(args.ipeds_dir, args.cds_cache, args.acronyms)
    try:
        core, extended, meta = builder.build()
        check_reconciliation(meta["reconciliation"])
        raws = {
            "schools-core": dumps({"schema_version": SCHEMA_VERSION, "universe": "core", "schools": core}),
            "schools-extended": dumps({"schema_version": SCHEMA_VERSION, "universe": "extended", "schools": extended}),
        }
        payloads = {stem: guard_payload(raw) for stem, raw in raws.items()}
    except st.BuildGuardError as exc:
        print(f"BUILD FAILED: {exc}", file=sys.stderr)
        return 1

    args.out_dir.mkdir(parents=True, exist_ok=True)
    files = {stem.replace("schools-", ""): write_hashed(args.out_dir, stem, raw) for stem, raw in raws.items()}
    cds_fetched = builder.cache.get("fetched_at_utc")
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "built_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "files": files,
        "counts": {"core": len(core), "extended": len(extended)},
        "graduation_window": {
            "label": WINDOW_LABEL,
            "entering_fall": [2016, 2017, 2018],
            "tables": [f"GR{y}" for y in POOL_YEARS] + [f"GR{y}_PELL_SSL" for y in POOL_YEARS],
            "min_report_n": st.MIN_REPORT_N,
            "min_gap_n": st.MIN_GAP_N,
        },
        "shrinkage": {"k": st.SHRINK_K, "group_median_rate": {g: round(v, 2) for g, v in builder.mu.items()}},
        "percentiles": {
            "reference": "core",
            "reference_count": len(core),
            "scale": "integer tenths, 0-1000 (mid-rank; extended schools placed on the core distribution)",
        },
        "selectivity": {"cutoff_pct": ranker.SELECTIVE_CUTOFF_PCT, "balanced_max_in_top": ranker.BALANCED_MAX_SELECTIVE, "top_n": ranker.TOP_N},
        "concepts": builder.concepts,
        "sources": {
            "ipeds": sorted(builder.src.used.values(), key=lambda s: s["table"]),
            "approved_history_sha256": hashlib.sha256(DATA.read_bytes()).hexdigest(),
            "cds_snapshot": {"fetched_at_utc": cds_fetched, "file_sha256": hashlib.sha256(args.cds_cache.read_bytes()).hexdigest()},
        },
        "license": {
            "federal": "IPEDS and College Scorecard figures are U.S. federal data, not covered by Quadfile's license.",
            "cds": "Common Data Set extracts from Quadfile (https://www.quadfile.org), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).",
        },
    }
    (args.out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")

    personas = load_personas()
    cases = personas + load_personas("parity_cases")
    core_rows, ext_rows = payloads["schools-core"]["schools"], payloads["schools-extended"]["schools"]
    runs = persona_runs(core_rows, ext_rows, cases)
    args.fixture.parent.mkdir(parents=True, exist_ok=True)
    args.fixture.write_text(json.dumps(build_fixture(files, cases, runs), separators=(",", ":")) + "\n")

    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(
        audit_report.render(
            core=payloads["schools-core"]["schools"],
            extended=payloads["schools-extended"]["schools"],
            manifest=manifest,
            meta=meta,
            personas=personas,
            runs={p["id"]: runs[p["id"]] for p in personas},
        )
    )
    print(
        f"core {len(core)} ({files['core']['gzip_bytes']:,} B gz), extended {len(extended)} "
        f"({files['extended']['gzip_bytes']:,} B gz); report {args.report}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
