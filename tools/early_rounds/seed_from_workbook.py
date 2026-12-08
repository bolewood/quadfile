"""One-time seed of data/early-rounds/schools.json from the Early Round Tracker
workbook (PRD 042). After the seed, schools.json is the hand-edited source of
truth: a person verifies each December update and edits the JSON directly.

    python3 tools/early_rounds/seed_from_workbook.py "/path/Early Round Tracker.xlsx" --force

Reads cell hyperlinks (the workbook's Source column) with openpyxl. Editorial
cleanups below drop internal notes that should not appear on public pages.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / "data" / "early-rounds" / "schools.json"
LAST_VERIFIED = "2026-12-08"

# Workbook display name -> canonical Quadfile school_id (no alias slugs).
SCHOOL_IDS = {
    "MIT": "mit", "Princeton": "princeton", "Harvard": "harvard", "Yale": "yale",
    "Caltech": "caltech", "Stanford": "stanford", "Penn": "upenn", "Duke": "duke",
    "Johns Hopkins": "johns-hopkins", "Northwestern": "northwestern",
    "University of Chicago": "uchicago", "Columbia": "columbia", "Dartmouth": "dartmouth",
    "Carnegie Mellon": "carnegie-mellon", "Brown": "brown", "Cornell": "cornell",
    "Rice": "rice", "Vanderbilt": "vanderbilt", "Notre Dame": "university-of-notre-dame",
    "WashU": "washington-university-in-st-louis", "Emory": "emory",
    "Georgetown": "georgetown", "UVA": "uva", "Michigan": "umich", "UNC Chapel Hill": "unc",
    "Georgia Tech": "georgia-tech", "University of Georgia": "uga", "USC": "usc",
    "Tufts": "tufts", "Boston College": "boston-college", "Boston University": "boston-university",
    "NYU": "nyu", "Wake Forest": "wake-forest", "Northeastern": "northeastern",
    "Tulane": "tulane-university", "University of Florida": "uf",
    "Florida State": "florida-state-university", "Williams": "williams-college",
    "Amherst": "amherst", "Bowdoin": "bowdoin", "Wellesley": "wellesley-college",
    "Wesleyan": "wesleyan-university", "Middlebury": "middlebury-college", "Colby": "colby",
    "Holy Cross": "college-of-the-holy-cross", "Smith": "smith-college", "Bates": "bates",
    "Pomona": "pomona-college", "Swarthmore": "swarthmore", "Claremont McKenna": "claremont-mckenna",
    "Davidson": "davidson-college", "Hamilton": "hamilton", "Carleton": "carleton-college",
    "Barnard": "barnard", "Haverford": "haverford-college", "Colgate": "colgate-university",
    "Washington and Lee": "washington-and-lee", "Richmond": "university-of-richmond",
    "Bucknell": "bucknell", "Lafayette": "lafayette-college", "Vassar": "vassar-college",
    "Grinnell": "grinnell-college", "Harvey Mudd": "harvey-mudd",
    # Index-draft-only binding ED schools (not in the December tracker).
    "Villanova": "villanova-university", "Colorado College": "colorado-college",
    "Trinity (CT)": "trinity-college",
}

DISPLAY_NAMES = {
    "mit": "MIT", "princeton": "Princeton", "harvard": "Harvard", "yale": "Yale",
    "caltech": "Caltech", "stanford": "Stanford", "upenn": "Penn", "duke": "Duke",
    "johns-hopkins": "Johns Hopkins", "northwestern": "Northwestern", "uchicago": "UChicago",
    "columbia": "Columbia", "dartmouth": "Dartmouth", "carnegie-mellon": "Carnegie Mellon",
    "brown": "Brown", "cornell": "Cornell", "rice": "Rice", "vanderbilt": "Vanderbilt",
    "university-of-notre-dame": "Notre Dame", "washington-university-in-st-louis": "WashU",
    "emory": "Emory", "georgetown": "Georgetown", "uva": "UVA", "umich": "Michigan",
    "unc": "UNC Chapel Hill", "georgia-tech": "Georgia Tech", "uga": "Georgia", "usc": "USC",
    "tufts": "Tufts", "boston-college": "Boston College", "boston-university": "Boston University",
    "nyu": "NYU", "wake-forest": "Wake Forest", "northeastern": "Northeastern",
    "tulane-university": "Tulane", "uf": "Florida", "florida-state-university": "Florida State",
    "williams-college": "Williams", "amherst": "Amherst", "bowdoin": "Bowdoin",
    "wellesley-college": "Wellesley", "wesleyan-university": "Wesleyan",
    "middlebury-college": "Middlebury", "colby": "Colby", "college-of-the-holy-cross": "Holy Cross",
    "smith-college": "Smith", "bates": "Bates", "pomona-college": "Pomona",
    "swarthmore": "Swarthmore", "claremont-mckenna": "Claremont McKenna",
    "davidson-college": "Davidson", "hamilton": "Hamilton", "carleton-college": "Carleton",
    "barnard": "Barnard", "haverford-college": "Haverford", "colgate-university": "Colgate",
    "washington-and-lee": "Washington and Lee", "university-of-richmond": "Richmond",
    "bucknell": "Bucknell", "lafayette-college": "Lafayette", "vassar-college": "Vassar",
    "grinnell-college": "Grinnell", "harvey-mudd": "Harvey Mudd", "villanova-university": "Villanova",
    "colorado-college": "Colorado College", "trinity-college": "Trinity College",
}

OFFICIAL_NAMES = {
    "mit": "Massachusetts Institute of Technology", "princeton": "Princeton University",
    "harvard": "Harvard University", "yale": "Yale University",
    "caltech": "California Institute of Technology", "stanford": "Stanford University",
    "upenn": "University of Pennsylvania", "duke": "Duke University",
    "johns-hopkins": "Johns Hopkins University", "northwestern": "Northwestern University",
    "uchicago": "University of Chicago", "columbia": "Columbia University",
    "dartmouth": "Dartmouth College", "carnegie-mellon": "Carnegie Mellon University",
    "brown": "Brown University", "cornell": "Cornell University", "rice": "Rice University",
    "vanderbilt": "Vanderbilt University", "university-of-notre-dame": "University of Notre Dame",
    "washington-university-in-st-louis": "Washington University in St. Louis",
    "emory": "Emory University", "georgetown": "Georgetown University",
    "uva": "University of Virginia", "umich": "University of Michigan",
    "unc": "University of North Carolina at Chapel Hill", "georgia-tech": "Georgia Tech",
    "uga": "University of Georgia", "usc": "University of Southern California",
    "tufts": "Tufts University", "boston-college": "Boston College",
    "boston-university": "Boston University", "nyu": "New York University",
    "wake-forest": "Wake Forest University", "northeastern": "Northeastern University",
    "tulane-university": "Tulane University", "uf": "University of Florida",
    "florida-state-university": "Florida State University", "williams-college": "Williams College",
    "amherst": "Amherst College", "bowdoin": "Bowdoin College", "wellesley-college": "Wellesley College",
    "wesleyan-university": "Wesleyan University", "middlebury-college": "Middlebury College",
    "colby": "Colby College", "college-of-the-holy-cross": "College of the Holy Cross",
    "smith-college": "Smith College", "bates": "Bates College", "pomona-college": "Pomona College",
    "swarthmore": "Swarthmore College", "claremont-mckenna": "Claremont McKenna College",
    "davidson-college": "Davidson College", "hamilton": "Hamilton College",
    "carleton-college": "Carleton College", "barnard": "Barnard College",
    "haverford-college": "Haverford College", "colgate-university": "Colgate University",
    "washington-and-lee": "Washington and Lee University",
    "university-of-richmond": "University of Richmond", "bucknell": "Bucknell University",
    "lafayette-college": "Lafayette College", "vassar-college": "Vassar College",
    "grinnell-college": "Grinnell College", "harvey-mudd": "Harvey Mudd College",
    "villanova-university": "Villanova University", "colorado-college": "Colorado College",
    "trinity-college": "Trinity College",
}

EA_ONLY_CODES = {
    "mit": "EA", "princeton": "SCEA", "harvard": "REA", "yale": "SCEA", "caltech": "REA",
    "stanford": "REA", "university-of-notre-dame": "REA", "georgetown": "EA", "unc": "EA",
    "georgia-tech": "EA", "uga": "EA",
}
# Binding ED schools that also run Early Action, so the CDS non-ED pool blends EA and RD.
ED_EA = {"uchicago", "tulane-university", "northeastern", "villanova-university", "usc",
         "washington-university-in-st-louis"}
EA_IN_NON_ED_POOL = {"northeastern", "tulane-university", "villanova-university", "uchicago"}
# Public notes shown beside a school's Index row or holdout entry.
AUDIT_NOTES = {
    "northeastern": "Northeastern also runs Early Action, so its non-ED pool blends EA and regular applicants.",
    "tulane-university": "Tulane also runs a large Early Action round, which sits in the non-ED pool.",
    "villanova-university": "Villanova also runs Early Action, which sits in the non-ED pool.",
    "uchicago": "UChicago also runs Early Action, which sits in the non-ED pool.",
    "umich": "Michigan's binding Early Decision began with applicants for fall 2026, so no Common Data Set year reports it yet.",
}

PLAN_LABEL_OVERRIDES = {
    "usc": "Early Decision (new) and Early Action",
    "washington-university-in-st-louis": "Early Decision I and II, plus Early Action (new)",
    "northeastern": "Early Decision I and II, plus Early Action",
    "villanova-university": "Early Decision I and II, plus Early Action",
    "uf": "Early Decision", "florida-state-university": "Early Decision",
    "colorado-college": "Early Decision I and II", "trinity-college": "Early Decision I and II",
}

PLAN_CHANGES = {
    "uf": "Florida added binding Early Decision for the first time this cycle (October 15, 2026 deadline), so there is no prior-year early decision figure to compare against.",
    "florida-state-university": "Florida State added binding Early Decision for the first time this cycle, so there is no prior-year early decision figure to compare against.",
    "usc": "USC added binding Early Decision alongside its Early Action round this cycle. Last year's figure below is Early Action only.",
    "washington-university-in-st-louis": "WashU added a nonbinding Early Action round alongside Early Decision I and II this cycle.",
}

# Fall entry of the first class under a binding ED round too new for any CDS
# year to report (Michigan's first ED class entered fall 2026; the rest began
# ED in the 2026-27 cycle, for fall 2027).
ED_FIRST_ENTRY_FALL = {"umich": 2026, "uf": 2027, "florida-state-university": 2027, "usc": 2027}

# Public footnotes. Workbook notes that carry internal asides are rewritten.
FOOTNOTE_OVERRIDES = {
    "williams-college": "Plus 14 QuestBridge admits on Dec 1 (not in the 258). 599 denied, 157 deferred.",
    "wellesley-college": "No December figures found. The school's Common Data Set reports early decision counts each year (see below).",
    "haverford-college": "Decisions went out Dec 12, 2025; no counts were published. The Common Data Set history below has early decision counts.",
    "colgate-university": "Decisions went out Dec 12, 2025; no counts were published. Colgate has posted early decision application news in past years.",
    "vassar-college": "No December figures found. The Common Data Set history below has early decision counts.",
    "college-of-the-holy-cross": "No December figures found.",
    "boston-college": "No December figures. Early Decision I and II totals appear later in the school's Common Data Set.",
    "northeastern": "Early Decision I notifies by Jan 1, after the mid-December window.",
    "tulane-university": "No December figures.",
    "uga": "UGA gives both counts as \"more than\", so the rate is approximate.",
    "brown": "890 includes 52 QuestBridge admits. Release delayed from Dec 15 after the campus shooting.",
    "university-of-notre-dame": "Record low. 2,608 deferred.",
    "emory": "1,041 is unduplicated across Emory College and Oxford College. Applicant count from The Emory Wheel.",
    "washington-university-in-st-louis": "No early decision counts found; WashU says only that \"a healthy number\" are admitted early.",
    "usc": "Early Action rate \"about 9.5%\" per the Office of Admission.",
    "colby": "Colby publishes no early decision figures and no Common Data Set.",
}
YOY = {
    "williams-college": "Down from 26.6% a year earlier",
    "brown": "Down from 17.9% a year earlier",
    "university-of-notre-dame": "Down from 12.9% a year earlier",
    "emory": "Down from 30.1% a year earlier",
}
APPROXIMATE = {"georgia-tech", "uga"}

DEC_2026 = {
    "georgia-tech": {
        "status": "Released", "scheduled_or_released": "Released Dec 4, 2026",
        "released_date": "2026-12-04", "plan_round": "Early Action 1 (Georgia residents)",
        "applications": 9810, "admitted": 2900, "published_rate": None,
        "footnote": "Georgia residents only. Applications rose 13% from last year.",
        "source_name": "Georgia Tech Enrollment Management News", "source_type": "Newsroom",
        "source_url": "https://news.em.gatech.edu/2026/12/04/record-early-admission-decisions/",
    },
    "uga": {
        "status": "Partial", "scheduled_or_released": "In-state released Nov 20; out-of-state Dec 11, 2026",
        "released_date": "2026-11-20", "plan_round": "Early Action (Georgia residents)",
        "applications": None, "admitted": None, "published_rate": None,
        "footnote": "Georgia residents only, so far: more than 6,600 admitted from more than 14,600 applicants (about 45%). Out-of-state decisions are due Dec 11, 2026. A primary source link for the in-state figures is still being verified.",
        "source_name": None, "source_type": None, "source_url": None,
    },
}
SCHEDULED = {
    "johns-hopkins": ("Dec 11, 2026 (scheduled)", "Early Decision I"),
    "uchicago": ("Mid-December 2026 (scheduled)", "Early Decision I and Early Action"),
    "washington-university-in-st-louis": ("By Dec 23, 2026 (scheduled)", "Early Decision I and Early Action"),
    "uf": ("By Dec 11, 2026 (scheduled)", "Early Decision"),
    "florida-state-university": ("Dec 17, 2026 (scheduled)", "Early Decision"),
}

STATUS_MAP = {"Full figures", "Partial figures", "Rate only", "Combined rounds only",
              "Not published", "Withheld", "New plan"}


def plan_code(school_id: str, label: str) -> str:
    if school_id in EA_ONLY_CODES:
        return EA_ONLY_CODES[school_id]
    if school_id in ED_EA:
        return "ED_EA"
    if "Early Decision I" in label or label.startswith("Fall Early Decision"):
        return "ED_I_II"
    return "ED"


def fmt_date(value) -> tuple[str | None, str | None]:
    if isinstance(value, dt.datetime):
        return value.strftime("%b %-d, %Y"), value.date().isoformat()
    return (str(value) if value else None), None


def num(value):
    return int(value) if isinstance(value, (int, float)) else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook")
    parser.add_argument("--force", action="store_true", help="overwrite an existing schools.json")
    args = parser.parse_args(argv)
    if OUT.exists() and not args.force:
        print(f"{OUT} exists; it is hand-edited now. Pass --force to reseed.", file=sys.stderr)
        return 2

    import openpyxl  # CI installs it via tools/ci-requirements.txt
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from seed_watch_urls import WATCH_URLS

    wb = openpyxl.load_workbook(args.workbook)
    index_types = {}
    for row in wb["Early Index draft"].iter_rows(min_row=2):
        name, kind = row[1].value, row[2].value
        if name in SCHOOL_IDS and kind:
            index_types[SCHOOL_IDS[name]] = kind

    schools = []
    for row in wb["Early rounds"].iter_rows(min_row=2):
        name = row[0].value
        if not name:
            continue
        sid = SCHOOL_IDS[name]
        label = str(row[3].value).replace(" (new)", "")
        label = PLAN_LABEL_OVERRIDES.get(sid, label)
        status = row[4].value
        assert status in STATUS_MAP, (name, status)
        released_display, released_date = fmt_date(row[5].value)
        apps, admitted = num(row[6].value), num(row[7].value)
        published = row[9].value if isinstance(row[9].value, (int, float)) else None
        link = row[11].hyperlink.target if row[11].hyperlink else None
        source_name = row[11].value if link else None
        code = plan_code(sid, label)
        calc = round(admitted / apps, 6) if apps and admitted else None
        if calc is not None:
            rate_label = "Calculated by Quadfile (approximate count)" if sid in APPROXIMATE else "Calculated by Quadfile"
        elif published is not None:
            rate_label = "School-reported"
        else:
            rate_label = None
        dec26 = DEC_2026.get(sid)
        if dec26 is None:
            sched = SCHEDULED.get(sid)
            dec26 = {
                "status": "Pending",
                "scheduled_or_released": sched[0] if sched else None,
                "released_date": None,
                "plan_round": sched[1] if sched else None,
                "applications": None, "admitted": None, "published_rate": None,
                "footnote": None, "source_name": None, "source_type": None, "source_url": None,
            }
        dec26 = dict(dec26)
        a26, b26 = dec26["applications"], dec26["admitted"]
        dec26["calculated_rate"] = round(b26 / a26, 6) if a26 and b26 else None
        dec26["last_checked"] = LAST_VERIFIED
        newsroom, paper = WATCH_URLS.get(sid, (None, None))
        schools.append({
            "school_id": sid,
            "display_name": DISPLAY_NAMES[sid],
            "official_name": OFFICIAL_NAMES[sid],
            "institution_type": row[1].value,
            "usn_rank": num(row[2].value),
            "in_december_tracker": True,
            "route_kind": "early-action" if sid in EA_ONLY_CODES else "early-decision",
            "early_plan_code": code,
            "early_plan_label": label,
            "plan_change_2026_27": PLAN_CHANGES.get(sid),
            "ed_first_entry_fall": ED_FIRST_ENTRY_FALL.get(sid),
            "dec_2025": {
                "status": status,
                "released_display": released_display,
                "released_date": released_date,
                "plan_round": label if sid not in ("usc",) else "Early Action",
                "applications": apps,
                "admitted": admitted,
                "calculated_rate": calc,
                "published_rate": published,
                "rate_label": rate_label,
                "footnote": FOOTNOTE_OVERRIDES.get(sid, row[10].value),
                "yoy_change": YOY.get(sid),
                "source_name": source_name,
                "source_type": row[12].value if link else None,
                "source_url": link,
            },
            "dec_2026": {k: dec26[k] for k in (
                "status", "scheduled_or_released", "released_date", "plan_round", "applications",
                "admitted", "calculated_rate", "published_rate", "footnote", "source_name",
                "source_type", "source_url", "last_checked")},
            "watcher": {"newsroom_url": newsroom, "student_paper_url": paper},
            "index_audit": {
                "ea_in_non_ed_pool": sid in EA_IN_NON_ED_POOL,
                "audit_note": AUDIT_NOTES.get(sid),
                "holdout_reason": None,
                "verified_date": None,
                "verified_cds_year": None,
            },
        })

    for sid in ("villanova-university", "colorado-college", "trinity-college"):
        newsroom, paper = WATCH_URLS.get(sid, (None, None))
        schools.append({
            "school_id": sid,
            "display_name": DISPLAY_NAMES[sid],
            "official_name": OFFICIAL_NAMES[sid],
            "institution_type": index_types[sid],
            "usn_rank": None,
            "in_december_tracker": False,
            "route_kind": "early-decision",
            "early_plan_code": plan_code(sid, "Early Decision I"),
            "early_plan_label": PLAN_LABEL_OVERRIDES[sid],
            "plan_change_2026_27": None,
            "ed_first_entry_fall": None,
            "dec_2025": {
                "status": "Not tracked", "released_display": None, "released_date": None,
                "plan_round": None, "applications": None, "admitted": None, "calculated_rate": None,
                "published_rate": None, "rate_label": None, "footnote": None, "yoy_change": None,
                "source_name": None, "source_type": None, "source_url": None,
            },
            "dec_2026": {
                "status": "Pending", "scheduled_or_released": None,
                "released_date": None, "plan_round": None, "applications": None, "admitted": None,
                "calculated_rate": None, "published_rate": None, "footnote": None, "source_name": None,
                "source_type": None, "source_url": None, "last_checked": LAST_VERIFIED,
            },
            "watcher": {"newsroom_url": newsroom, "student_paper_url": paper},
            "index_audit": {
                "ea_in_non_ed_pool": sid in EA_IN_NON_ED_POOL,
                "audit_note": AUDIT_NOTES.get(sid), "holdout_reason": None, "verified_date": None,
                "verified_cds_year": None,
            },
        })

    payload = {
        "last_verified": LAST_VERIFIED,
        "cycle": "2026-27",
        "cycle_note": "Class of 2031 decisions (December 2026) are live; Class of 2030 (December 2025) is the baseline.",
        "license": "CC-BY-4.0",
        "schools": schools,
    }
    OUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {len(schools)} schools to {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
