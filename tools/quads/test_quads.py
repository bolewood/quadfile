"""Unit tests for the campus quad photo pipeline (no network)."""

from __future__ import annotations

import datetime as dt
import hashlib
import io
import json

import pytest
from PIL import Image

from tools.quads import curate_photos as cp
from tools.quads import harvest_commons as hc
from tools.quads import manifest as mf
from tools.quads import upload_quads as uq
from tools.quads.licenses import (
    normalize_author,
    normalize_short_name,
    verify_license,
    verify_wikitext,
)

# ---------------------------------------------------------------- licenses

ALLOWED_SHORT = [
    ("Public domain", "Public Domain", "Public Domain"),
    ("PD-self", "Public Domain", "Public Domain"),
    ("CC0", "CC0 1.0", "CC0"),
    ("CC0 1.0", "CC0 1.0", "CC0"),
    ("CC BY 2.0", "CC BY 2.0", "CC BY"),
    ("CC BY 2.5", "CC BY 2.5", "CC BY"),
    ("CC BY 3.0", "CC BY 3.0", "CC BY"),
    ("CC BY 4.0", "CC BY 4.0", "CC BY"),
    ("CC BY-SA 2.0", "CC BY-SA 2.0", "CC BY-SA"),
    ("CC BY-SA 2.5", "CC BY-SA 2.5", "CC BY-SA"),
    ("CC BY-SA 3.0", "CC BY-SA 3.0", "CC BY-SA"),
    ("CC BY-SA 4.0", "CC BY-SA 4.0", "CC BY-SA"),
    ("CC BY-SA 3.0 de", "CC BY-SA 3.0 DE", "CC BY-SA"),
    ("CC BY-SA 2.5,2.0,1.0", "CC BY-SA 2.5", "CC BY-SA"),
]


@pytest.mark.parametrize("short,label,family", ALLOWED_SHORT)
def test_short_name_allowlist(short, label, family):
    v = normalize_short_name(short)
    assert v.ok, v.reason
    assert (v.label, v.family) == (label, family)


@pytest.mark.parametrize("short", [
    "CC BY-NC 2.0", "CC BY-NC-SA 4.0", "CC BY-ND 4.0", "CC BY-NC-ND 3.0", "GFDL",
    "GFDL 1.2", "CC BY-SA 1.0", "CC BY 1.0", "Copyrighted free use", "Fair use",
    "No restrictions", "Attribution", "", None, "All rights reserved",
])
def test_short_name_rejects(short):
    assert not normalize_short_name(short).ok


ALLOWED_WIKITEXT = [
    ("{{Information|description=x}}\n== License ==\n{{self|cc-by-sa-4.0}}", "CC BY-SA 4.0"),
    ("{{cc-by-2.0}}\n{{Flickrreview|Foo|2010-01-01}}", "CC BY 2.0"),
    ("{{self|GFDL|cc-by-sa-all|migration=redundant}}", "CC BY-SA 3.0"),
    ("{{self|GFDL|cc-by-sa-3.0-migrated}}", "CC BY-SA 3.0"),
    ("{{PD-USGov}}", "PD-USGov"),
    ("{{PD-self}}", "Public domain"),
    ("{{PD-Highsmith}}", "Public domain"),
    ("{{PD-old-100}}", "Public domain"),
    ("{{PD-user|Foo}}", "Public domain"),
    ("{{cc-zero}}", "CC0"),
    ("{{Cc-by-sa-3.0-de}}", "CC BY-SA 3.0 de"),
]


@pytest.mark.parametrize("wikitext,short", ALLOWED_WIKITEXT)
def test_wikitext_and_short_name_agree(wikitext, short):
    assert verify_wikitext(wikitext).ok
    v = verify_license(short, wikitext)
    assert v.ok, v.reason


@pytest.mark.parametrize("wikitext", [
    "{{cc-by-nc-2.0}}",
    "{{cc-by-nd-4.0}}",
    "{{cc-by-nc-sa-2.0}}",
    "{{self|GFDL}}",  # GFDL only
    "{{GFDL-self}}",
    "{{Non-free fair use}}",
    "{{Copyrighted free use}}",
    "{{self|cc-by-sa-4.0}}\n{{cc-by-nc-2.0}}",  # any NC template poisons the file
    "{{cc-by-sa-1.0}}",
    "{{Information|description=campus}}",  # no license at all
    "",
])
def test_wikitext_rejects(wikitext):
    assert not verify_license("CC BY-SA 4.0", wikitext).ok


def test_user_license_template_resolved_through_transcluded_templates():
    text = "== {{int:license-header}} ==\n{{User:Michael Barera/License}}"
    assert not verify_license("CC BY-SA 4.0", text).ok
    ok = verify_license("CC BY-SA 4.0", text, ["Template:Cc-by-sa-4.0", "Template:Cc-by-sa-layout"])
    assert ok.ok and ok.label == "CC BY-SA 4.0"
    # A forbidden license reached through a user template is still rejected.
    assert not verify_license("CC BY-SA 4.0", text, ["Template:Cc-by-sa-4.0", "Template:Cc-by-nc-2.0"]).ok


def test_short_name_must_be_backed_by_matching_wikitext_family():
    # Short name says CC BY but only a BY-SA template is present.
    assert not verify_license("CC BY 4.0", "{{self|cc-by-sa-4.0}}").ok
    # Short name is fine but the wikitext is GFDL-only.
    assert not verify_license("CC BY-SA 3.0", "{{self|GFDL}}").ok


def test_normalize_author_strips_html_and_whitespace():
    raw = '<a href="//commons.wikimedia.org/wiki/User:Foo" title="User:Foo">Foo  Bar</a>\n (talk)'
    assert normalize_author(raw) == "Foo Bar"
    assert normalize_author("", "<span>Photo by  Ann &amp; Co</span>") == "Photo by Ann & Co"
    assert normalize_author(None) == ""
    assert normalize_author("Pubdog ( talk )") == "Pubdog"


# ---------------------------------------------------------------- filters


@pytest.mark.parametrize("title", [
    "File:Foo University logo.png", "File:Foo_University_seal.jpg", "File:Campus map 2019.jpg",
    "File:Foo Stadium aerial.jpg", "File:Foo-Arena.jpg", "File:Foo football game.jpg",
    "File:Library interior.jpg", "File:Historical marker Foo.jpg", "File:Parking lot B.jpg",
    "File:Flag of Foo.jpg", "File:Portrait of President Foo.jpg", "File:Foo Hall floor plan.png",
    "File:Coat of arms of Foo.jpg", "File:Foo Hall sign.jpg",
])
def test_filename_denylist(title):
    assert hc.denylist_reject(title, []) is not None


@pytest.mark.parametrize("title", [
    "File:Main Quad at Foo University.jpg", "File:Old Main, Foo College.jpg",
    "File:Carillon tower in autumn.jpg", "File:Foo Hall from the lawn.jpg",
    "File:Planetarium dome.jpg", "File:Signal Hill campus walk.jpg",
])
def test_filename_denylist_keeps_campus_shots(title):
    assert hc.denylist_reject(title, ["Foo University campus"]) is None


@pytest.mark.parametrize("title", [
    "File:Jamie Merisotis press conference.jpg", "File:Bill Signing at Bowie State - 51000467370.jpg",
    "File:Governor visits campus.jpg", "File:Commencement 2019.jpg",
])
def test_event_photos_denied(title):
    assert hc.denylist_reject(title, []) is not None


def test_search_hits_need_anchored_category():
    tsu = {"name": "Tennessee State University"}
    cat = "Tennessee State University"
    assert not hc.mentions_school("File:ETSU Campus Quad.JPG", ["East Tennessee State University"], tsu, cat)
    assert not hc.mentions_school("File:Tennessee State University quad.jpg", ["Nashville"], tsu, cat)
    assert hc.mentions_school("File:X.jpg", ["Tennessee State University"], tsu, cat)
    assert hc.mentions_school("File:X.jpg", ["Buildings of Tennessee State University"], tsu, cat)
    assert hc.mentions_school("File:X.jpg", ["Tennessee State University campus"], tsu, cat)
    assert not hc.mentions_school("File:X.jpg", ["Buildings of East Tennessee State University"], tsu, cat)
    linc = {"name": "Lincoln University"}
    assert not hc.mentions_school("File:Burns Building, Lincoln University Campus, New Zealand.jpg",
                                  ["Lincoln University (New Zealand)"], linc, "Lincoln University (Pennsylvania)")
    assert not hc.mentions_school("File:X.jpg", ["Lincoln University (New Zealand)"], linc, None)
    assert hc.mentions_school("File:X.jpg", ["Lincoln University campus"], linc, None)
    rmc = {"name": "Rocky Mountain College"}
    assert not hc.mentions_school("File:RMCAD Campus 030.jpg", ["Rocky Mountain College of Art and Design"], rmc, None)
    assert hc.mentions_school("File:X.jpg", ["Rocky Mountain College buildings"], rmc, None)


def test_category_denylist():
    assert hc.denylist_reject("File:DSC_0001.jpg", ["Interiors of Foo Hall"]) == "category:interiors"


def _info(w, h, mime="image/jpeg"):
    return {"width": w, "height": h, "mime": mime}


@pytest.mark.parametrize("info,ok", [
    (_info(3000, 2000), True),
    (_info(1200, 1000), True),  # aspect 1.20 boundary
    (_info(2200, 1000), True),  # aspect 2.20 boundary
    (_info(1199, 800), False),  # too narrow
    (_info(1600, 600), False),  # too short for a 640px-tall crop
    (_info(2000, 2000), False),  # square
    (_info(2000, 3000), False),  # portrait
    (_info(4000, 1500), False),  # panorama
    (_info(3000, 2000, "image/svg+xml"), False),
    (_info(3000, 2000, "image/tiff"), False),
    (_info(3000, 2000, "image/gif"), False),
    (_info(3000, 2000, "image/png"), True),
])
def test_technical_filter(info, ok):
    assert (hc.technical_reject(info) is None) == ok


def test_thumb_width_uses_standard_steps():
    assert hc.thumb_width_for(4000, 3000) == 1280
    assert hc.thumb_width_for(4400, 2000) == 1920  # aspect 2.2 needs >= 1408 wide
    assert hc.thumb_width_for(1250, 800) is None  # original is smaller than a step
    url = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Old_Main.jpg"
    assert hc.thumb_url(url, 4000, 3000) == (
        "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Old_Main.jpg/1280px-Old_Main.jpg")
    assert hc.thumb_url(url, 1250, 800) == url
    tracked = url + "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original"
    assert hc.thumb_url(tracked, 4000, 3000).endswith("/a/ab/Old_Main.jpg/1280px-Old_Main.jpg")
    assert hc.thumb_url(tracked, 1250, 800) == url


def test_rank_prefers_featured_and_quad():
    base = {"width": 3000, "height": 2000, "extmetadata": {}}
    featured = {**base, "extmetadata": {"Assessments": {"value": "featured|quality"}}}
    a = hc.rank_score("File:DSC001.jpg", base, is_p18=False, from_category=True)
    b = hc.rank_score("File:Main Quad.jpg", base, is_p18=False, from_category=True)
    c = hc.rank_score("File:DSC001.jpg", featured, is_p18=False, from_category=True)
    assert c > b > a


# ---------------------------------------------------------------- Wikidata


def test_parse_sparql_prefers_item_with_category_then_lowest_qid():
    payload = {"results": {"bindings": [
        {"unitid": {"value": "100654"}, "item": {"value": "http://www.wikidata.org/entity/Q9"}},
        {"unitid": {"value": "100654"}, "item": {"value": "http://www.wikidata.org/entity/Q1551044"},
         "cat": {"value": "Alabama A&M University"},
         "img": {"value": "http://commons.wikimedia.org/wiki/Special:FilePath/Old%20Main%20AAMU.jpg"}},
        {"unitid": {"value": "198419"}, "item": {"value": "http://www.wikidata.org/entity/Q168751"},
         "cat": {"value": "Duke University"}},
        {"unitid": {"value": "198419"}, "item": {"value": "http://www.wikidata.org/entity/Q200000"},
         "cat": {"value": "Duke dup"}},
    ]}}
    out = hc.parse_sparql(payload)
    assert out["100654"] == {"qid": "Q1551044", "commons_category": "Alabama A&M University",
                             "p18": "File:Old Main AAMU.jpg"}
    assert out["198419"]["qid"] == "Q168751"
    assert out["198419"]["p18"] is None


class _FakeHttp:
    def __init__(self, search_hits, claims):
        self.search_hits, self.claims = search_hits, claims

    def get(self, url, params=None, **kw):
        if params["action"] == "wbsearchentities":
            return {"search": self.search_hits}
        qid = params["ids"]
        return {"entities": {qid: {"claims": self.claims.get(qid, {})}}}


def test_name_fallback_requires_matching_state():
    hits = [
        {"id": "Q1", "label": "Lincoln University", "description": "university in Lincoln, New Zealand"},
        {"id": "Q2", "label": "Lincoln University", "description": "public university in Jefferson City, Missouri"},
        {"id": "Q3", "label": "Lincoln University", "description": "historically black university in Pennsylvania, United States"},
    ]
    claims = {"Q3": {"P373": [{"mainsnak": {"datavalue": {"value": "Lincoln University (Pennsylvania)"}}}]}}
    got = hc.wikidata_by_name(_FakeHttp(hits, claims), "Lincoln University", "PA")
    assert got["qid"] == "Q3" and got["commons_category"] == "Lincoln University (Pennsylvania)"
    assert hc.wikidata_by_name(_FakeHttp(hits[:2], claims), "Lincoln University", "PA") is None
    assert not hc.names_state("university in Morgantown, West Virginia", "VA")
    assert hc.names_state("college in Lexington, VA", "VA")


def test_sparql_query_quotes_unitids_as_strings():
    q = hc.sparql_query(["100654", "198419"])
    assert 'VALUES ?unitid { "100654" "198419" }' in q
    assert "wdt:P1771" in q and "wdt:P373" in q and "wdt:P18" in q


# ---------------------------------------------------------------- selection


def _school(slug, region, **kw):
    return {"slug": slug, "aliases": [], "name": slug, "region": region, "unitid": 1,
            "cds": {"admissions": {"x": 1}}, "badges": [], "control": 1, "carnegie_basic": 18,
            "admit": {"rate_pct": 60.0}, **kw}


def test_pilot_selection_is_deterministic_diverse_and_excludes_starter_set():
    schools = [_school(s, 5) for s in hc.STARTER_SET]
    for i in range(400):
        region = 1 + i % 8
        kw = {}
        if i % 9 == 0:
            kw["badges"] = ["hbcu"]
        elif i % 9 == 1:
            kw["badges"] = ["hsi"]
        elif i % 9 == 2:
            kw.update(carnegie_basic=21, control=2)
        elif i % 9 == 3:
            kw.update(carnegie_basic=15)
        elif i % 9 == 4:
            kw["admit"] = {"rate_pct": 5.0}  # elite proxy, excluded
        schools.append(_school(f"s{i:03d}", region, **kw))
    schools.append(_school("no-cds", 3, cds={"admissions": None}))
    schools.append(_school("guam-u", 9))
    a = hc.select_pilot(schools, 50)
    b = hc.select_pilot(list(reversed(schools)), 50)
    assert [s["slug"] for s in a] == [s["slug"] for s in b]
    slugs = {s["slug"] for s in a}
    assert len(slugs) == 50
    assert not slugs & set(hc.STARTER_SET)
    assert "no-cds" not in slugs and "guam-u" not in slugs
    assert all(not hc.is_elite(s) for s in a)
    regions = [s["region"] for s in a]
    assert set(regions) == set(range(1, 9))
    assert max(regions.count(r) for r in range(1, 9)) - min(regions.count(r) for r in range(1, 9)) <= 1
    assert sum("hbcu" in s["badges"] for s in a) >= 6
    assert sum(s["carnegie_basic"] == 21 for s in a) >= 8


def test_resolve_slugs_fails_on_typo():
    with pytest.raises(ValueError):
        hc.resolve_slugs([_school("unc", 5)], ["unc", "uncc-typo"])


# ---------------------------------------------------------------- imaging


def _photo(tmp_path, w=1920, h=1080, exif=True):
    img = Image.new("RGB", (w, h), (40, 120, 60))
    for x in range(0, w, 40):
        img.paste((200, 30, 30), (x, 0, x + 10, h))
    path = tmp_path / "c0.jpg"
    if exif:
        ex = Image.Exif()
        ex[0x010F] = "SecretCam"  # Make
        ex[0x8825] = {2: (1.0, 2.0, 3.0)}  # GPS
        img.save(path, "JPEG", exif=ex.tobytes())
    else:
        img.save(path, "JPEG")
    return path


@pytest.mark.parametrize("w,h", [(1920, 1080), (1280, 1024), (1920, 873)])
def test_optimize_outputs_exif_free_960x640(tmp_path, w, h):
    src = _photo(tmp_path, w, h)
    with Image.open(src) as im:
        assert im.getexif().get(0x010F) == "SecretCam"
    webp, jpg = cp.optimize(src)
    for data, fmt in ((webp, "WEBP"), (jpg, "JPEG")):
        with Image.open(io.BytesIO(data)) as im:
            assert im.format == fmt
            assert im.size == (960, 640)
            assert len(im.getexif()) == 0
            assert "exif" not in im.info and "xmp" not in im.info
        assert b"SecretCam" not in data
    assert len(webp) < 200_000 and len(jpg) < 300_000


def test_crop_3x2_vertical_bias():
    img = Image.new("RGB", (1500, 1200))
    img.paste((255, 255, 255), (0, 1000, 1500, 1200))  # white band at the bottom
    assert cp.crop_3x2(img, 0.0).size == (1500, 1000)
    assert cp.crop_3x2(img, 0.0).getbbox() is None  # top crop: all black
    assert cp.crop_3x2(img, 1.0).getbbox() is not None  # bottom crop keeps the band
    wide = Image.new("RGB", (2200, 1000))
    assert cp.crop_3x2(wide).size == (1500, 1000)


# ---------------------------------------------------------------- manifest


def _row(slug="foo-college", **kw):
    sha = hashlib.sha256(slug.encode()).hexdigest()
    webp, jpg = mf.object_paths(slug, sha)
    row = {
        "school_id": slug, "ipeds_id": 123456, "school_name": "Foo College", "place_name": "Main Quad",
        "location": "Foo, OH", "alt": "Brick hall across a green lawn", "author": "Jane Roe",
        "license": "CC BY-SA 4.0", "license_url": "https://creativecommons.org/licenses/by-sa/4.0/",
        "commons_file": "File:Foo.jpg",
        "commons_url": "https://commons.wikimedia.org/wiki/File:Foo.jpg", "orig_width": 4000,
        "orig_height": 3000, "quality_score": 4, "homepage_eligible": True, "sha256": sha,
        "webp_path": webp, "jpg_path": jpg,
    }
    row.update(kw)
    return row


def test_manifest_builds_sorted_and_valid():
    m = mf.build_manifest([_row("zeta-u"), _row("alpha-u", local_webp="/tmp/x")])
    assert [p["school_id"] for p in m["photos"]] == ["alpha-u", "zeta-u"]
    assert "local_webp" not in m["photos"][0]
    assert mf.validate_manifest(m) == []
    assert m["photos"][0]["webp_path"].startswith("quads/alpha-u.") and m["photos"][0]["webp_path"].endswith(".webp")


@pytest.mark.parametrize("bad", [
    {"license": "CC BY-NC 4.0"},
    {"license_url": ""},  # CC needs its deed link
    {"license_url": "https://creativecommons.org/licenses/by/4.0/"},  # wrong license
    {"quality_score": 3, "homepage_eligible": True},
    {"quality_score": 6},
    {"sha256": "abc"},
    {"webp_path": "quads/foo-college.deadbeef.webp"},
    {"commons_url": "https://example.com/x.jpg"},
    {"ipeds_id": "123456"},
    {"homepage_eligible": "yes"},
    {"alt": "  "},
])
def test_manifest_rejects_bad_rows(bad):
    assert mf.validate_record(_row(**bad))


@pytest.mark.parametrize("label,url", [
    ("Public Domain", ""),
    ("CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/"),
    ("CC BY 2.0", "https://creativecommons.org/licenses/by/2.0/"),
    ("CC BY-SA 3.0 DE", "https://creativecommons.org/licenses/by-sa/3.0/de/"),
])
def test_license_url_per_label(label, url):
    from tools.quads.licenses import license_url_for

    assert license_url_for(label) == url
    assert mf.validate_record(_row(license=label, license_url=url)) == []


def test_manifest_rejects_unsorted_and_duplicates():
    m = {"schema_version": 1, "bucket": "campus-photos", "photos": [_row("b-u"), _row("a-u")]}
    assert "photos not sorted by school_id" in mf.validate_manifest(m)
    m = {"schema_version": 1, "bucket": "campus-photos", "photos": [_row("a-u"), _row("a-u")]}
    assert "duplicate school_id" in mf.validate_manifest(m)


def test_merge_manifest_replaces_same_school_and_keeps_others():
    old = mf.build_manifest([_row("a-u"), _row("b-u")])
    new = _row("b-u", place_name="Old Main")
    merged = uq.merge_manifest(old, [new])
    assert [p["school_id"] for p in merged["photos"]] == ["a-u", "b-u"]
    assert merged["photos"][1]["place_name"] == "Old Main"


def test_daily_order_is_deterministic_and_rotates():
    m = mf.build_manifest([_row(f"s{i:02d}-u") for i in range(20)] + [_row("low-u", quality_score=3, homepage_eligible=False)])
    d1, d2 = dt.date(2026, 12, 11), dt.date(2026, 12, 12)
    assert mf.daily_order(m, d1) == mf.daily_order(json.loads(json.dumps(m)), d1)
    assert mf.daily_order(m, d1) != mf.daily_order(m, d2)
    assert "low-u" not in mf.daily_order(m, d1)
    assert "low-u" in mf.daily_order(m, d1, homepage_only=False)
    assert sorted(mf.daily_order(m, d1)) == sorted(mf.daily_order(m, d2))


# ---------------------------------------------------------------- upload


def test_upload_dry_run_touches_nothing(tmp_path, monkeypatch):
    webp, jpg = tmp_path / "a.webp", tmp_path / "a.jpg"
    webp.write_bytes(b"x" * 10)
    jpg.write_bytes(b"y" * 10)
    row = _row("a-u", local_webp=str(webp), local_jpg=str(jpg))
    (tmp_path / "approved.json").write_text(json.dumps([row]))
    repo_manifest = tmp_path / "repo-campus-quads.json"
    monkeypatch.setattr(uq, "MANIFEST_PATH", repo_manifest)
    web_manifest = tmp_path / "web-campus-quads.json"
    monkeypatch.setattr(uq, "WEB_MANIFEST_PATH", web_manifest)

    def boom(*a, **k):
        raise AssertionError("network used in dry run")

    import requests

    monkeypatch.setattr(requests.Session, "request", boom)
    assert uq.main(["--out", str(tmp_path)]) == 0
    assert not repo_manifest.exists()
    assert not web_manifest.exists()
    dry = json.loads((tmp_path / "campus-quads.dryrun.json").read_text())
    assert mf.validate_manifest(dry) == []
    plan = uq.plan_uploads([row])
    assert [p[1] for p in plan] == sorted([row["jpg_path"], row["webp_path"]])
    assert {p[2] for p in plan} == {"image/webp", "image/jpeg"}


def test_upload_user_agent_is_internal_pipeline_token():
    from tools.api_usage import classify

    assert uq.USER_AGENT.startswith("quadfile-pipeline/")
    assert classify.ua_is_internal(uq.USER_AGENT)
