#!/usr/bin/env python3
"""Harvest openly licensed campus photo candidates from Wikimedia Commons.

For each school:

  A. Wikidata: batched SPARQL on IPEDS UNITID (P1771) for the QID, Commons
     category (P373) and lead image (P18); falls back to wbsearchentities by
     name + state when no item carries the UNITID.
  B. Commons: files in Category:<P373> plus up to MAX_SUBCATS campus-like
     subcategories, the P18 image, and a full-text fallback search. Files are
     filtered on MIME, landscape aspect, resolution and a filename/category
     denylist; the best are license-checked against their wikitext
     (tools/quads/licenses.py) and up to --max-downloads (default 4)
     thumbnails are downloaded.

Output, per school: <out>/candidates/<slug>/candidates.json and
c<N>.jpg thumbnails. Nothing is written to the repo or to Supabase.

    python3 tools/quads/harvest_commons.py --pilot 50
    python3 tools/quads/harvest_commons.py --slug ohio-state,smith-college
    python3 tools/quads/harvest_commons.py --all-cds --resume
    python3 tools/quads/harvest_commons.py --schools-file target.json --all-cds \
        --skip-starter --max-downloads 8 --resume --out scratch/campus-quad-archive-full
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import math
import re
import sys
import time
from pathlib import Path
from typing import Any, Iterable, Optional
from urllib.parse import quote

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.quads.licenses import clean_text, normalize_author, normalize_short_name, verify_license

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "scratch" / "campus-quad-archive"  # gitignored
SCHOOLS_GLOB = str(REPO_ROOT / "web/public/data/discovery/v1/schools-core.*.json")

COMMONS_API = "https://commons.wikimedia.org/w/api.php"
WIKIDATA_API = "https://www.wikidata.org/w/api.php"
SPARQL_URL = "https://query.wikidata.org/sparql"
USER_AGENT = "QuadfileCampusPhotos/1.0 (https://quadfile.org)"

# Schools on the homepage starter set already; the pilot is all net-new.
STARTER_SET = (
    "unc", "morehouse-college", "purdue", "swarthmore", "william-and-mary",
    "howard-university", "goshen-college", "uva", "stanford", "princeton", "harvard",
)
# IPEDS OBE regions; 0 (service schools) and 9 (outlying areas) are out of scope.
REGIONS = {
    1: "New England", 2: "Mid East", 3: "Great Lakes", 4: "Plains",
    5: "Southeast", 6: "Southwest", 7: "Rocky Mountains", 8: "Far West",
}
# Proxy for the "top-20 elite bubble": no ranking field exists, so a school
# with a published admit rate under this threshold is left out of the pilot.
ELITE_ADMIT_RATE_PCT = 15.0
CARNEGIE_R1 = 15
CARNEGIE_LAC = 21  # Baccalaureate Colleges: Arts & Sciences Focus

MIN_WIDTH = 1200
MIN_HEIGHT = 640
MIN_ASPECT = 1.20
MAX_ASPECT = 2.20
ALLOWED_MIMES = ("image/jpeg", "image/png")
THUMB_WIDTHS = (1280, 1920)  # Commons serves standard steps; 1200px returns 400.
MAX_DOWNLOADS = 4  # default for --max-downloads
MIN_LICENSE_SHORTLIST = 10
MAX_SUBCATS = 6
MAX_FILES_PER_SCHOOL = 1500

DENY_WORDS = (
    "logo", "logos", "wordmark", "seal", "seals", "coat of arms", "coats of arms", "crest",
    "emblem", "map", "maps", "floorplan", "floor plan", "plan", "plans", "blueprint",
    "diagram", "chart", "flag", "flags", "portrait", "portraits", "headshot", "headshots",
    "stadium", "stadiums", "arena", "arenas", "fieldhouse", "field house", "ballpark",
    "scoreboard", "football", "basketball", "baseball", "softball", "soccer", "volleyball",
    "hockey", "lacrosse", "athletics", "game", "match", "interior", "interiors", "inside",
    "lobby", "classroom", "lecture hall interior", "dorm room", "room", "plaque", "plaques",
    "historical marker", "marker", "sign", "signs", "signage", "car", "cars", "automobile",
    "parking", "garage", "bus", "buses", "poster", "ticket", "mascot", "team", "jersey",
    "construction", "demolition", "under construction", "screenshot", "document",
    "letter", "postcard", "stamp", "coin", "medal", "diploma", "yearbook",
    # people and events: the subject is a person, not the campus
    "people", "press conference", "conference", "signing", "ceremony", "ceremonies",
    "meeting", "visit", "visits", "speech", "speaks", "speaking", "panel", "award",
    "awards", "rally", "protest", "graduation", "commencement", "convocation", "event",
    "events", "concert", "performance",
    # close-ups of nature
    "flora", "flowers", "flower", "plants", "insects", "birds", "fungi",
)
_DENY_RE = re.compile(r"\b(?:" + "|".join(re.escape(w) for w in sorted(DENY_WORDS, key=len, reverse=True)) + r")\b")
SUBCAT_KEYWORDS = re.compile(
    r"campus|quad|lawn|yard|green|mall|building|hall|exterior|library|chapel|tower|"
    r"aerial|view|architecture|gate|walk|grounds|historic district",
    re.I,
)
RANK_WORDS = (
    ("quad", 4), ("quadrangle", 4), ("lawn", 3), ("yard", 3), ("green", 2), ("mall", 2),
    ("campus", 2), ("hall", 1), ("gate", 1), ("walk", 1), ("library", 1), ("chapel", 1),
    ("tower", 1), ("autumn", 1), ("fall", 1), ("aerial", 1),
)


# --------------------------------------------------------------------------
# School universe and selection


def default_schools_file() -> Path:
    matches = sorted(glob.glob(SCHOOLS_GLOB))
    if not matches:
        raise SystemExit(f"no schools file matches {SCHOOLS_GLOB}")
    return Path(matches[-1])


def load_schools(path: Path) -> list[dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    schools = data.get("schools", data) if isinstance(data, dict) else data
    return list(schools)


def cds_covered(school: dict) -> bool:
    return any((school.get("cds") or {}).values())


def school_unitid(school: dict) -> Optional[str]:
    """IPEDS UNITID as a string. schools-core files call it ``unitid``;
    the target lists built for full runs call it ``ipeds_id``."""
    value = school.get("unitid") or school.get("ipeds_id")
    return str(value) if value else None


def license_shortlist(max_downloads: int) -> int:
    """How many top-ranked files get the (costly) wikitext license check:
    twice the download count, so rejected files leave alternates."""
    return max(MIN_LICENSE_SHORTLIST, max_downloads * 2)


def drop_starter(schools: list[dict]) -> list[dict]:
    """Remove the homepage starter-set schools (already hand-curated in
    web/public/quads/ and web/public/about/), matched on slug or alias."""
    starter = set(STARTER_SET)
    return [s for s in schools if s["slug"] not in starter and not starter & set(s.get("aliases") or [])]


def stable_key(slug: str, salt: str = "quads-pilot-v1") -> str:
    return hashlib.sha256(f"{salt}:{slug}".encode()).hexdigest()


def resolve_slugs(schools: list[dict], wanted: Iterable[str]) -> dict[str, dict]:
    """Map each wanted slug or alias to its record; raise when one is missing."""
    by_key: dict[str, dict] = {}
    for s in schools:
        by_key.setdefault(s["slug"], s)
        for alias in s.get("aliases") or []:
            by_key.setdefault(alias, s)
    missing = [w for w in wanted if w not in by_key]
    if missing:
        raise ValueError(f"unknown school slugs: {missing}")
    return {w: by_key[w] for w in wanted}


def is_elite(school: dict) -> bool:
    rate = (school.get("admit") or {}).get("rate_pct")
    return rate is not None and rate < ELITE_ADMIT_RATE_PCT


def pilot_bucket(school: dict) -> list[str]:
    """Every pilot category a school can fill."""
    badges = set(school.get("badges") or [])
    cb = school.get("carnegie_basic")
    out = []
    if "hbcu" in badges:
        out.append("hbcu")
    if "hsi" in badges:
        out.append("hsi")
    if "tribal" in badges:
        out.append("tribal")
    if "womens" in badges:
        out.append("womens")
    if cb == CARNEGIE_LAC:
        out.append("lac")
    if cb == CARNEGIE_R1:
        out.append("research")
    if school.get("control") == 1 and cb != CARNEGIE_R1:
        out.append("public")
    if school.get("control") in (2, 3) and cb not in (CARNEGIE_LAC, CARNEGIE_R1):
        out.append("private")
    return out


PILOT_QUOTAS = (
    ("hbcu", 6), ("hsi", 6), ("tribal", 1), ("womens", 2), ("lac", 8),
    ("research", 5), ("public", 10), ("private", 6),
)


def select_pilot(schools: list[dict], n: int = 50) -> list[dict]:
    """Deterministic, diverse pilot: category quotas, then region balance.

    Pool: CDS-covered, IPEDS regions 1-8, not on the homepage starter set,
    admit rate not under ELITE_ADMIT_RATE_PCT. Within a category the next pick
    is the school whose region has the fewest picks so far, ties broken by a
    stable hash of the slug.
    """
    starter_ids = {s["slug"] for s in resolve_slugs(schools, STARTER_SET).values()}
    pool = [
        s for s in schools
        if cds_covered(s) and s.get("region") in REGIONS
        and s["slug"] not in starter_ids and not is_elite(s)
    ]
    pool.sort(key=lambda s: stable_key(s["slug"]))
    picked: list[dict] = []
    picked_ids: set[str] = set()
    region_count = {r: 0 for r in REGIONS}

    def take(cands: list[dict]) -> bool:
        cands = [s for s in cands if s["slug"] not in picked_ids]
        if not cands:
            return False
        best = min(cands, key=lambda s: (region_count[s["region"]], stable_key(s["slug"])))
        picked.append(best)
        picked_ids.add(best["slug"])
        region_count[best["region"]] += 1
        return True

    for bucket, quota in PILOT_QUOTAS:
        members = [s for s in pool if bucket in pilot_bucket(s)]
        for _ in range(quota):
            if len(picked) >= n or not take(members):
                break
    while len(picked) < n and take(pool):
        pass
    return picked


# --------------------------------------------------------------------------
# HTTP


class Http:
    """Polite JSON/bytes client: throttle, retry on 429/5xx with backoff."""

    def __init__(self, min_interval: float = 0.25, retries: int = 5, session: Any = None):
        import requests

        self.session = session or requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self.min_interval = min_interval
        self.retries = retries
        self._last = 0.0
        self.calls = 0

    def _wait(self) -> None:
        delay = self.min_interval - (time.monotonic() - self._last)
        if delay > 0:
            time.sleep(delay)
        self._last = time.monotonic()

    def get(self, url: str, params: Optional[dict] = None, *, raw: bool = False, timeout: int = 60):
        for attempt in range(self.retries):
            self._wait()
            self.calls += 1
            try:
                resp = self.session.get(url, params=params, timeout=timeout)
            except Exception as exc:  # network hiccup
                if attempt == self.retries - 1:
                    raise
                time.sleep(2 ** attempt)
                continue
            if resp.status_code == 429 or resp.status_code >= 500:
                retry_after = resp.headers.get("Retry-After", "")
                wait = float(retry_after) if retry_after.isdigit() else 2 ** (attempt + 1)
                time.sleep(min(wait, 60))
                continue
            resp.raise_for_status()
            return resp.content if raw else resp.json()
        raise RuntimeError(f"giving up on {url} after {self.retries} attempts")


# --------------------------------------------------------------------------
# Step A: Wikidata


def sparql_query(unitids: list[str]) -> str:
    values = " ".join(f'"{u}"' for u in unitids)
    return (
        "SELECT ?item ?unitid ?cat ?img WHERE { "
        f"VALUES ?unitid {{ {values} }} "
        "?item wdt:P1771 ?unitid . "
        "OPTIONAL { ?item wdt:P373 ?cat } "
        "OPTIONAL { ?item wdt:P18 ?img } }"
    )


def filepath_to_title(uri: str) -> str:
    """Special:FilePath URI (P18) -> 'File:Name.jpg'."""
    from urllib.parse import unquote

    name = unquote(uri.rsplit("/", 1)[-1]).replace("_", " ")
    return f"File:{name}"


def parse_sparql(payload: dict) -> dict[str, dict]:
    """UNITID -> {qid, commons_category, p18}. Prefers items with a category,
    then the lowest QID, so duplicate items resolve deterministically."""
    rows: dict[str, list[dict]] = {}
    for b in payload.get("results", {}).get("bindings", []):
        unitid = b["unitid"]["value"]
        qid = b["item"]["value"].rsplit("/", 1)[-1]
        rows.setdefault(unitid, []).append({
            "qid": qid,
            "commons_category": b.get("cat", {}).get("value"),
            "p18": filepath_to_title(b["img"]["value"]) if "img" in b else None,
        })
    out = {}
    for unitid, items in rows.items():
        items.sort(key=lambda r: (r["commons_category"] is None, int(r["qid"][1:]), r["p18"] or ""))
        out[unitid] = items[0]
    return out


def wikidata_by_unitid(http: Http, unitids: list[str], chunk: int = 40) -> dict[str, dict]:
    found: dict[str, dict] = {}
    for i in range(0, len(unitids), chunk):
        part = unitids[i:i + chunk]
        payload = http.get(SPARQL_URL, {"query": sparql_query(part), "format": "json"})
        found.update(parse_sparql(payload))
    return found


US_STATES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia",
    "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois",
    "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana",
    "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota",
    "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada",
    "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York",
    "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon",
    "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
    "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia",
    "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
    "PR": "Puerto Rico", "GU": "Guam", "VI": "U.S. Virgin Islands",
}


def names_state(text: str, state: str) -> bool:
    """True when ``text`` names the state in full or as ", ST"/"(ST)".
    "West Virginia" does not count for Virginia."""
    full = US_STATES.get(state.upper())
    if full:
        for m in re.finditer(rf"\b{re.escape(full)}\b", text, re.I):
            before = text[:m.start()].rstrip().split()
            if not (before and before[-1].lower() in ("west", "new") and full.lower() in ("virginia", "mexico", "york", "jersey", "hampshire")):
                return True
    return bool(state) and re.search(rf"(,\s*|\(){re.escape(state.upper())}\b", text) is not None


EDU_WORDS = re.compile(r"universit|college|institut|school|seminary|academy|conservatory", re.I)


def wikidata_by_name(http: Http, name: str, state: str) -> Optional[dict]:
    """Fallback: wbsearchentities by name; keep the first educational hit whose
    label or description names the school's state (search returns same-name
    schools in other states, e.g. Lincoln University PA / MO / NZ)."""
    res = http.get(WIKIDATA_API, {
        "action": "wbsearchentities", "search": name, "language": "en",
        "type": "item", "limit": 7, "format": "json",
    })
    for hit in res.get("search", []):
        desc = hit.get("description", "")
        if not EDU_WORDS.search(desc + " " + hit.get("label", "")):
            continue
        if not names_state(desc + " " + hit.get("label", ""), state):
            continue
        ent = http.get(WIKIDATA_API, {
            "action": "wbgetentities", "ids": hit["id"], "props": "claims", "format": "json",
        })["entities"][hit["id"]]
        claims = ent.get("claims", {})

        def first(prop: str) -> Optional[str]:
            for c in claims.get(prop, []):
                v = c.get("mainsnak", {}).get("datavalue", {}).get("value")
                if isinstance(v, str):
                    return v
            return None

        # Reject an item that carries a different UNITID.
        cat, img = first("P373"), first("P18")
        return {
            "qid": hit["id"],
            "commons_category": cat,
            "p18": f"File:{img}" if img else None,
            "other_unitid": first("P1771"),
            "description": desc,
            "state_hint": state,
        }
    return None


# --------------------------------------------------------------------------
# Step B: Commons


def deny_hit(text: str) -> Optional[str]:
    norm = re.sub(r"[_\-.,()]+", " ", text.lower())
    m = _DENY_RE.search(norm)
    return m.group(0) if m else None


def technical_reject(info: dict) -> Optional[str]:
    """None when the file is a usable landscape photo, else the reason."""
    mime = info.get("mime", "")
    if mime not in ALLOWED_MIMES:
        return f"mime {mime}"
    w, h = int(info.get("width") or 0), int(info.get("height") or 0)
    if w <= 0 or h <= 0:
        return "no size"
    if w < MIN_WIDTH or h < MIN_HEIGHT:
        return f"small {w}x{h}"
    aspect = w / h
    if not (MIN_ASPECT <= aspect <= MAX_ASPECT):
        return f"aspect {aspect:.2f}"
    return None


def file_categories(info: dict) -> list[str]:
    cats = ((info.get("extmetadata") or {}).get("Categories") or {}).get("value", "")
    return [c.strip() for c in cats.split("|") if c.strip()]


def denylist_reject(title: str, categories: list[str]) -> Optional[str]:
    hit = deny_hit(title.removeprefix("File:").rsplit(".", 1)[0])
    if hit:
        return f"title:{hit}"
    for cat in categories:
        hit = deny_hit(cat)
        if hit:
            return f"category:{hit}"
    return None


def rank_score(title: str, info: dict, *, is_p18: bool, from_category: bool) -> float:
    meta = info.get("extmetadata") or {}
    assessments = (meta.get("Assessments") or {}).get("value", "").lower()
    score = 0.0
    if "featured" in assessments:
        score += 5
    if "quality" in assessments:
        score += 3
    if "valued" in assessments:
        score += 2
    words = re.sub(r"[_\-.,()]+", " ", title.lower())
    best = 0
    for word, pts in RANK_WORDS:
        if re.search(rf"\b{word}\b", words):
            best = max(best, pts)
    score += best
    if is_p18:
        score += 2
    if from_category:
        score += 1
    else:
        score -= 2  # search hits rank below the school's own category
    if re.search(r"\(\d{8,}\)\.\w+$", title):
        score -= 1  # generic Flickr upload title, often an event photo
    score += min(2.0, int(info.get("width") or 0) / 2000)
    return round(score, 3)


IIPROPS = "url|size|mime|extmetadata"
EXTMETA = "LicenseShortName|LicenseUrl|Artist|Credit|Categories|Assessments|ImageDescription|ObjectName"


def _pages_with_info(http: Http, params: dict, limit: int) -> list[tuple[str, dict]]:
    out: list[tuple[str, dict]] = []
    cont: dict = {}
    base = {
        "action": "query", "format": "json", "prop": "imageinfo", "iiprop": IIPROPS,
        "iiextmetadatafilter": EXTMETA, "iiextmetadatalanguage": "en", **params,
    }
    while len(out) < limit:
        res = http.get(COMMONS_API, {**base, **cont})
        for page in (res.get("query", {}).get("pages") or {}).values():
            infos = page.get("imageinfo") or []
            if infos:
                out.append((page["title"], infos[0]))
        if "continue" not in res:
            break
        cont = res["continue"]
    return out


def category_files(http: Http, category: str, limit: int) -> list[tuple[str, dict]]:
    return _pages_with_info(http, {
        "generator": "categorymembers", "gcmtitle": f"Category:{category}",
        "gcmtype": "file", "gcmlimit": 50,
    }, limit)


def subcategories(http: Http, category: str) -> list[str]:
    res = http.get(COMMONS_API, {
        "action": "query", "format": "json", "list": "categorymembers",
        "cmtitle": f"Category:{category}", "cmtype": "subcat", "cmlimit": 200,
    })
    names = [m["title"].removeprefix("Category:") for m in res.get("query", {}).get("categorymembers", [])]
    keep = [n for n in names if SUBCAT_KEYWORDS.search(n) and not deny_hit(n)]
    keep.sort(key=lambda n: (0 if re.search(r"campus|quad|lawn|yard|green|mall", n, re.I) else 1, n))
    return keep[:MAX_SUBCATS]


def search_files(http: Http, name: str, limit: int = 40) -> list[tuple[str, dict]]:
    return _pages_with_info(http, {
        "generator": "search", "gsrnamespace": 6, "gsrlimit": 40,
        "gsrsearch": f'"{name}" (quad OR campus OR lawn OR hall)',
    }, limit)


def titles_info(http: Http, titles: list[str]) -> list[tuple[str, dict]]:
    out = []
    for i in range(0, len(titles), 50):
        out += _pages_with_info(http, {"titles": "|".join(titles[i:i + 50])}, 50)
    return out


def wikitexts(http: Http, titles: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for i in range(0, len(titles), 50):
        res = http.get(COMMONS_API, {
            "action": "query", "format": "json", "prop": "revisions", "rvprop": "content",
            "rvslots": "main", "titles": "|".join(titles[i:i + 50]),
        })
        for page in (res.get("query", {}).get("pages") or {}).values():
            revs = page.get("revisions") or []
            if revs:
                out[page["title"]] = revs[0].get("slots", {}).get("main", {}).get("*", "")
    return out


def transcluded_templates(http: Http, titles: list[str]) -> dict[str, list[str]]:
    """Template-namespace pages each file transcludes (resolves user license templates)."""
    out: dict[str, list[str]] = {t: [] for t in titles}
    for i in range(0, len(titles), 50):
        cont: dict = {}
        while True:
            res = http.get(COMMONS_API, {
                "action": "query", "format": "json", "prop": "templates", "tlnamespace": 10,
                "tllimit": "max", "titles": "|".join(titles[i:i + 50]), **cont,
            })
            for page in (res.get("query", {}).get("pages") or {}).values():
                out.setdefault(page["title"], []).extend(t["title"] for t in page.get("templates") or [])
            if "continue" not in res:
                break
            cont = res["continue"]
    return out


def thumb_width_for(width: int, height: int) -> Optional[int]:
    """Smallest standard thumbnail width whose height reaches 640 and whose
    3:2 crop reaches 960 wide; None means use the original file."""
    aspect = width / height
    need = max(960, math.ceil(MIN_HEIGHT * aspect))
    for w in THUMB_WIDTHS:
        if w >= need and w < width:
            return w
    return None


def thumb_url(original_url: str, width: int, height: int) -> str:
    # imageinfo URLs now carry ?utm_source=... tracking parameters.
    original_url = original_url.split("?", 1)[0]
    w = thumb_width_for(width, height)
    if w is None:
        return original_url
    marker = "/wikipedia/commons/"
    head, tail = original_url.split(marker, 1)
    name = tail.rsplit("/", 1)[-1]
    return f"{head}{marker}thumb/{tail}/{w}px-{name}"


def category_anchored(category: str, anchor: str) -> bool:
    """True when a Commons category belongs to ``anchor`` as a whole name:
    the anchor itself, the anchor followed by more words ("X campus"), or
    "... of/at/in X". A substring match is not enough: "East Tennessee State
    University" must not count for "Tennessee State University"."""
    c, a = category.lower().replace("_", " ").strip(), anchor.lower().replace("_", " ").strip()
    if not a:
        return False
    # "X (New Zealand)" and "X of Art and Design" are different schools.
    rest = c[len(a):].split() if c.startswith(a + " ") else []
    longer_name = bool(rest) and (rest[0].startswith("(") or rest[0] in ("of", "for", "and", "&", "at"))
    return (c == a or (bool(rest) and not longer_name) or c.startswith(a + ",")
            or any(c.endswith(f" {p} {a}") or f" {p} {a} " in c or f" {p} {a}," in c for p in ("of", "at", "in")))


def mentions_school(title: str, categories: list[str], school: dict, category: Optional[str]) -> bool:
    """A search hit counts only when one of its categories is anchored on the
    school's Commons category (or, without one, its full name). The title is
    never enough: "Lincoln University" also names a university in New Zealand."""
    anchors = [category] if category else [school["name"]]
    return any(category_anchored(c, a) for c in categories for a in anchors if a)


def harvest_school(http: Http, school: dict, wd: Optional[dict], match: str, out_dir: Path,
                   max_downloads: int = MAX_DOWNLOADS) -> dict:
    slug = school["slug"]
    unitid = school_unitid(school)
    record: dict = {
        "school_id": slug, "ipeds_id": int(unitid) if unitid else None, "school_name": school["name"],
        "location": f"{school.get('city')}, {school.get('state')}",
        "region": school.get("region"), "control": school.get("control"),
        "badges": school.get("badges") or [], "carnegie_basic": school.get("carnegie_basic"),
        "wikidata_match": match, "qid": (wd or {}).get("qid"),
        "commons_category": (wd or {}).get("commons_category"), "p18": (wd or {}).get("p18"),
        "harvested_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "counts": {}, "rejects": {}, "candidates": [],
    }
    seen: dict[str, tuple[dict, str]] = {}
    cat = record["commons_category"]
    if cat:
        for title, info in category_files(http, cat, MAX_FILES_PER_SCHOOL // 2):
            seen.setdefault(title, (info, "category"))
        for sub in subcategories(http, cat):
            for title, info in category_files(http, sub, 300):
                seen.setdefault(title, (info, "subcategory"))
            if len(seen) >= MAX_FILES_PER_SCHOOL:
                break
    if record["p18"]:
        for title, info in titles_info(http, [record["p18"]]):
            seen[title] = (info, "p18")
    for title, info in search_files(http, school["name"]):
        if title not in seen and mentions_school(title, file_categories(info), school, cat):
            seen[title] = (info, "search")
    record["counts"]["raw_files"] = len(seen)

    passing = []
    rejects: dict[str, int] = {}
    for title, (info, origin) in seen.items():
        cats = file_categories(info)
        why = technical_reject(info) or denylist_reject(title, cats)
        if why is None:
            meta = (info.get("extmetadata") or {})
            pre = normalize_short_name((meta.get("LicenseShortName") or {}).get("value"))
            if not pre.ok:
                why = "license:" + pre.reason.split(" ")[0]
        if why:
            key = why.split(" ")[0].split(":")[0] if not why.startswith("license") else "license"
            rejects[key] = rejects.get(key, 0) + 1
            continue
        score = rank_score(title, info, is_p18=(origin == "p18"), from_category=(origin != "search"))
        passing.append((score, title, info, origin))
    record["rejects"] = rejects
    record["counts"]["technical_pass"] = len(passing)

    passing.sort(key=lambda r: (-r[0], r[1]))
    shortlist = passing[:license_shortlist(max_downloads)]
    short_titles = [t for _, t, _, _ in shortlist]
    texts = wikitexts(http, short_titles) if shortlist else {}
    templates = transcluded_templates(http, short_titles) if shortlist else {}
    licensed = []
    for score, title, info, origin in shortlist:
        meta = info.get("extmetadata") or {}
        verdict = verify_license((meta.get("LicenseShortName") or {}).get("value"), texts.get(title), templates.get(title))
        if not verdict.ok:
            record["rejects"]["license_wikitext"] = record["rejects"].get("license_wikitext", 0) + 1
            continue
        author = normalize_author((meta.get("Artist") or {}).get("value"), (meta.get("Credit") or {}).get("value"))
        if not author:
            if verdict.family in ("CC BY", "CC BY-SA"):
                record["rejects"]["no_author"] = record["rejects"].get("no_author", 0) + 1
                continue
            author = "Unknown author"
        licensed.append((score, title, info, origin, verdict, author))
    record["counts"]["license_pass_in_shortlist"] = len(licensed)

    school_dir = out_dir / "candidates" / slug
    school_dir.mkdir(parents=True, exist_ok=True)
    for stale in school_dir.glob("c*.jpg"):
        stale.unlink()  # a re-harvest after a failed run starts clean
    for idx, (score, title, info, origin, verdict, author) in enumerate(licensed[:max_downloads]):
        url = thumb_url(info["url"], int(info["width"]), int(info["height"]))
        data = http.get(url, raw=True, timeout=120)
        local = school_dir / f"c{idx}.jpg"
        local.write_bytes(data)
        meta = info.get("extmetadata") or {}
        record["candidates"].append({
            "index": idx, "commons_file": title,
            "commons_url": info.get("descriptionurl") or f"https://commons.wikimedia.org/wiki/{quote(title.replace(' ', '_'))}",
            "thumb_url": url, "local_path": str(local), "orig_width": int(info["width"]),
            "orig_height": int(info["height"]), "mime": info.get("mime"),
            "license": verdict.label, "license_family": verdict.family,
            "license_url": clean_text((meta.get("LicenseUrl") or {}).get("value")),
            "author": author, "assessments": clean_text((meta.get("Assessments") or {}).get("value")),
            "description": clean_text((meta.get("ImageDescription") or {}).get("value"))[:300],
            "origin": origin, "score": score,
        })
    record["counts"]["downloaded"] = len(record["candidates"])
    # Written last and atomically: --resume treats candidates.json as "done",
    # so a run killed mid-school must not leave a partial one behind.
    tmp = school_dir / "candidates.json.tmp"
    tmp.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n")
    tmp.replace(school_dir / "candidates.json")
    (school_dir / "error.txt").unlink(missing_ok=True)
    return record


def resume_todo(selected: list[dict], out: Path, resume: bool) -> list[dict]:
    """Schools still to harvest: with --resume, skip any whose
    <out>/candidates/<slug>/candidates.json exists."""
    if not resume:
        return list(selected)
    return [s for s in selected if not (out / "candidates" / s["slug"] / "candidates.json").exists()]


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--schools-file", type=Path)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--pilot", type=int, metavar="N")
    mode.add_argument("--slug", help="comma-separated slugs or aliases")
    mode.add_argument("--all-cds", action="store_true")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--resume", action="store_true", help="skip schools with candidates.json")
    ap.add_argument("--max-downloads", type=int, default=MAX_DOWNLOADS, metavar="N",
                    help=f"candidate thumbnails per school (default {MAX_DOWNLOADS}); the license "
                         f"shortlist is max({MIN_LICENSE_SHORTLIST}, 2N)")
    ap.add_argument("--skip-starter", action="store_true",
                    help="skip the 11 homepage starter-set schools (already hand-curated)")
    ap.add_argument("--list-only", action="store_true", help="print the selection and stop")
    args = ap.parse_args(argv)
    if args.max_downloads < 1:
        ap.error("--max-downloads must be at least 1")

    schools = load_schools(args.schools_file or default_schools_file())
    if args.pilot:
        selected = select_pilot(schools, args.pilot)
    elif args.slug:
        selected = list(resolve_slugs(schools, [s.strip() for s in args.slug.split(",") if s.strip()]).values())
    else:
        selected = [s for s in schools if cds_covered(s)]
        selected.sort(key=lambda s: s["slug"])
    if args.skip_starter:
        before = len(selected)
        selected = drop_starter(selected)
        print(f"--skip-starter: dropped {before - len(selected)} starter-set schools")
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "selection.json").write_text(json.dumps(
        [{"slug": s["slug"], "name": s["name"], "region": s.get("region"), "buckets": pilot_bucket(s)} for s in selected],
        indent=2) + "\n")
    print(f"selected {len(selected)} schools -> {args.out / 'selection.json'}")
    if args.list_only:
        for s in selected:
            print(f"  {s['slug']:45s} {REGIONS.get(s.get('region'), '?'):16s} {','.join(pilot_bucket(s))}")
        return 0

    todo = resume_todo(selected, args.out, args.resume)
    print(f"to harvest: {len(todo)} (resume skipped {len(selected) - len(todo)})")
    http = Http()
    started = time.monotonic()
    wd = wikidata_by_unitid(http, [u for u in map(school_unitid, todo) if u])
    for i, school in enumerate(todo, 1):
        unitid = school_unitid(school)
        hit = wd.get(unitid) if unitid else None
        match = "p1771" if hit else "none"
        try:
            if not hit:
                hit = wikidata_by_name(http, school["name"], school.get("state", ""))
                if hit and hit.get("other_unitid") and hit["other_unitid"] != unitid:
                    hit = None
                match = "name" if hit else "none"
            rec = harvest_school(http, school, hit, match, args.out, args.max_downloads)
            c = rec["counts"]
            print(f"[{i}/{len(todo)}] {school['slug']}: {match} cat={rec['commons_category']!r} "
                  f"raw={c['raw_files']} pass={c['technical_pass']} lic={c['license_pass_in_shortlist']} dl={c['downloaded']}")
        except Exception as exc:  # keep going; record the failure
            d = args.out / "candidates" / school["slug"]
            d.mkdir(parents=True, exist_ok=True)
            (d / "error.txt").write_text(repr(exc) + "\n")
            print(f"[{i}/{len(todo)}] {school['slug']}: ERROR {exc!r}")
    print(f"done in {time.monotonic() - started:.0f}s, {http.calls} HTTP calls")
    return 0


if __name__ == "__main__":
    sys.exit(main())
