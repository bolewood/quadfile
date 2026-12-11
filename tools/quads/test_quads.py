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


@pytest.mark.parametrize("raw, clean", [
    ("Unknown author Unknown author or not provided", "Unknown author"),
    ("Unknown author Unknown author", "Unknown author"),
    ("Unknown author Unknown author Self-scanned", "Unknown author"),
    ("Unknown artist Unknown artist", "Unknown artist"),
    ("unknown photographer", "Unknown photographer"),
    ("The original uploader was Imagine at English Wikipedia .", "Imagine"),
    ("The original uploader was Ld at English Wikipedia.", "Ld"),
    ("Original uploader was Jamesontai at en.wikipedia", "Jamesontai"),
    ("The original uploader was Mary Ann Smith at the English Wikipedia", "Mary Ann Smith"),
    ("Tim Zink. Original uploader was Twzink at en.wikipedia", "Tim Zink"),
    ("No machine-readable author provided. Rmj12345~commonswiki assumed (based on copyright claims).", "Rmj12345"),
    ("No machine-readable author provided. Owupix assumed (based on copyright claims).", "Owupix"),
    # left alone: real names and the "X at English Wikipedia" credit form
    ("Pmoreno at English Wikipedia", "Pmoreno at English Wikipedia"),
    ("Warren LeMay from Cincinnati, OH, United States", "Warren LeMay from Cincinnati, OH, United States"),
    ("Unknownmortal", "Unknownmortal"),
])
def test_normalize_author_cleans_commons_boilerplate(raw, clean):
    assert normalize_author(raw) == clean
    assert normalize_author(clean) == clean  # idempotent on stored credits


def test_apply_renormalizes_stored_author(tmp_path):
    d = tmp_path / "candidates" / "foo-college"
    d.mkdir(parents=True)
    Image.new("RGB", (1920, 1280), (90, 120, 60)).save(d / "c0.jpg")
    (d / "candidates.json").write_text(json.dumps({
        "school_id": "foo-college", "ipeds_id": 123456, "school_name": "Foo College", "location": "X, OH",
        "candidates": [{"index": 0, "local_path": "/elsewhere/c0.jpg", "commons_file": "File:Foo.jpg",
                        "commons_url": "https://commons.wikimedia.org/wiki/File:Foo.jpg", "orig_width": 1920,
                        "orig_height": 1280, "license": "Public Domain", "license_family": "Public Domain",
                        "author": "Unknown author Unknown author or not provided"}]}))
    rows = cp.apply_decisions(tmp_path, {"foo-college": {"pick": 0, "quality_score": 3, "homepage_eligible": False,
                                                         "place_name": "Old Main", "alt": "Brick hall"}})
    assert rows[0]["author"] == "Unknown author"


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


# ---------------------------------------------------------------- full-run scaling


def test_school_unitid_reads_unitid_or_ipeds_id():
    assert hc.school_unitid({"unitid": 100654}) == "100654"
    assert hc.school_unitid({"ipeds_id": 126182}) == "126182"
    assert hc.school_unitid({"slug": "x"}) is None


def test_license_shortlist_scales_with_max_downloads():
    assert hc.license_shortlist(4) == 10  # pilot behaviour unchanged
    assert hc.license_shortlist(8) == 16
    assert hc.license_shortlist(1) == 10


def _harvest_fakes(monkeypatch, n_files):
    files = [(f"File:Campus quad {i}.jpg", {
        "url": f"https://upload.wikimedia.org/wikipedia/commons/a/ab/Campus_quad_{i}.jpg",
        "descriptionurl": f"https://commons.wikimedia.org/wiki/File:Campus_quad_{i}.jpg",
        "width": 4000 - i, "height": 2600, "mime": "image/jpeg",
        "extmetadata": {"LicenseShortName": {"value": "CC BY-SA 4.0"}, "Artist": {"value": f"Author {i}"}},
    }) for i in range(n_files)]
    checked: list[list[str]] = []
    monkeypatch.setattr(hc, "category_files", lambda http, cat, limit: files)
    monkeypatch.setattr(hc, "subcategories", lambda http, cat: [])
    monkeypatch.setattr(hc, "titles_info", lambda http, titles: [])
    monkeypatch.setattr(hc, "search_files", lambda http, name: [])

    def texts(http, titles):
        checked.append(list(titles))
        return {t: "{{cc-by-sa-4.0}}" for t in titles}

    monkeypatch.setattr(hc, "wikitexts", texts)
    monkeypatch.setattr(hc, "transcluded_templates", lambda http, titles: {t: [] for t in titles})

    class Http:
        def get(self, url, params=None, raw=False, timeout=60):
            return b"jpegbytes"

    return Http(), checked


@pytest.mark.parametrize("max_downloads, shortlist", [(4, 10), (8, 16)])
def test_harvest_school_honours_max_downloads(tmp_path, monkeypatch, max_downloads, shortlist):
    http, checked = _harvest_fakes(monkeypatch, 30)
    school = {"slug": "foo-college", "name": "Foo College", "ipeds_id": 123456, "city": "X", "state": "OH"}
    wd = {"qid": "Q1", "commons_category": "Foo College", "p18": None}
    rec = hc.harvest_school(http, school, wd, "p1771", tmp_path, max_downloads)
    assert len(checked[0]) == shortlist
    assert [c["index"] for c in rec["candidates"]] == list(range(max_downloads))
    assert rec["ipeds_id"] == 123456
    d = tmp_path / "candidates" / "foo-college"
    assert sorted(p.name for p in d.glob("c*.jpg")) == [f"c{i}.jpg" for i in range(max_downloads)]
    assert not (d / "candidates.json.tmp").exists()


def test_harvest_school_default_is_four_downloads(tmp_path, monkeypatch):
    http, _ = _harvest_fakes(monkeypatch, 30)
    school = {"slug": "foo-college", "name": "Foo College", "unitid": 1, "city": "X", "state": "OH"}
    rec = hc.harvest_school(http, school, {"commons_category": "Foo College"}, "p1771", tmp_path)
    assert rec["counts"]["downloaded"] == 4


def test_cli_max_downloads_default_and_skip_starter(tmp_path):
    schools = [_school(s, 5) for s in hc.STARTER_SET] + [_school("alpha-u", 1), _school("beta-u", 2)]
    schools.append(_school("renamed-u", 3, aliases=["unc"]))  # a starter reached through an alias
    sf = tmp_path / "schools.json"
    sf.write_text(json.dumps({"schools": schools}))
    assert hc.main(["--schools-file", str(sf), "--all-cds", "--skip-starter", "--list-only", "--out", str(tmp_path)]) == 0
    assert [s["slug"] for s in json.loads((tmp_path / "selection.json").read_text())] == ["alpha-u", "beta-u"]
    assert hc.main(["--schools-file", str(sf), "--all-cds", "--list-only", "--out", str(tmp_path)]) == 0
    assert len(json.loads((tmp_path / "selection.json").read_text())) == len(schools)
    with pytest.raises(SystemExit):
        hc.main(["--schools-file", str(sf), "--all-cds", "--max-downloads", "0", "--out", str(tmp_path)])


def test_resume_skips_only_finished_schools(tmp_path):
    schools = [_school(s, 1) for s in ("done-u", "failed-u", "new-u")]
    (tmp_path / "candidates" / "done-u").mkdir(parents=True)
    (tmp_path / "candidates" / "done-u" / "candidates.json").write_text("{}")
    (tmp_path / "candidates" / "failed-u").mkdir()
    (tmp_path / "candidates" / "failed-u" / "error.txt").write_text("boom")
    assert [s["slug"] for s in hc.resume_todo(schools, tmp_path, True)] == ["failed-u", "new-u"]
    assert len(hc.resume_todo(schools, tmp_path, False)) == 3


# ---------------------------------------------------------------- vision


def _vision_tree(tmp_path, slugs, n=2):
    for slug in slugs:
        d = tmp_path / "candidates" / slug
        d.mkdir(parents=True)
        cands = [{"index": i, "commons_file": f"File:{slug} lawn {i}.jpg", "author": f"User{i}",
                  "license": "CC BY-SA 4.0", "orig_width": 3000, "orig_height": 2000,
                  "local_path": f"/elsewhere/c{i}.jpg"} for i in range(n)]
        (d / "candidates.json").write_text(json.dumps({
            "school_id": slug, "school_name": slug.title(), "location": "Town, ST", "candidates": cands}))


class _Resp:
    def __init__(self, status, body=None, text=""):
        self.status_code, self._body, self.text = status, body, text

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


def _answer(content, cost=0.001):
    return _Resp(200, {"choices": [{"message": {"content": content}}],
                       "usage": {"prompt_tokens": 100, "completion_tokens": 20, "cost": cost}})


GOOD = json.dumps({"pick": 1, "quality_score": 4, "homepage_eligible": True, "place_name": "Old Main",
                   "alt": "Brick hall on a lawn", "crop_y": 0.9})


def test_vision_prompt_lists_each_candidate_author_before_its_image(tmp_path):
    _vision_tree(tmp_path, ["a-u"], n=2)
    rec = cp.load_harvest(tmp_path)[0]
    parts = cp.vision_content(tmp_path, rec, encode=lambda p: "B64")
    kinds = [p["type"] for p in parts]
    assert kinds == ["text", "text", "image_url", "text", "image_url", "text"]
    assert 'author "User0"' in parts[1]["text"] and 'file "a-u lawn 0.jpg"' in parts[1]["text"]
    assert "Candidate #1" in parts[3]["text"] and "CC BY-SA 4.0" in parts[3]["text"] and "3000x2000" in parts[3]["text"]
    assert "inappropriate" in parts[0]["text"] and "crop_y" in parts[-1]["text"]


def test_parse_vision_reply_normalizes_and_rejects():
    dec = cp.parse_vision_reply("```json\n" + GOOD + "\n```", {0, 1})
    assert dec == {"pick": 1, "quality_score": 4, "homepage_eligible": True, "place_name": "Old Main",
                   "alt": "Brick hall on a lawn", "crop_y": 0.7}
    low = cp.parse_vision_reply(json.dumps({"pick": 0, "quality_score": 3, "homepage_eligible": True,
                                            "place_name": "Quad", "alt": "x"}), {0})
    assert low["homepage_eligible"] is False and low["crop_y"] == 0.5
    assert cp.parse_vision_reply('{"pick": null, "reject_reason": "cars"}', {0})["pick"] is None
    for bad in ("not json", '{"pick": 5, "quality_score": 4, "place_name": "a", "alt": "b"}',
                '{"pick": 0, "quality_score": 9, "place_name": "a", "alt": "b"}',
                '{"pick": 0, "quality_score": 4, "place_name": "", "alt": "b"}', '{"quality_score": 4}'):
        with pytest.raises(cp.VisionRetry):
            cp.parse_vision_reply(bad, {0, 1})


def test_vision_retries_then_records_parse_error_without_crashing(tmp_path):
    _vision_tree(tmp_path, ["a-u", "b-u"])
    calls = []

    def post(url, **kw):
        calls.append(kw["json"]["messages"][0]["content"][1]["text"])
        if len(calls) == 1:
            return _Resp(429)
        if len(calls) == 2:
            raise ConnectionError("reset")
        if len(calls) == 3:
            return _answer(GOOD)  # a-u succeeds on the third attempt
        return _answer("garbage")  # b-u never parses
    decs = cp.run_vision(tmp_path, "m", 5.0, "k", post=post, sleep=lambda s: None, encode=lambda p: "B64")
    assert decs["a-u"]["pick"] == 1
    assert decs["b-u"] == {"pick": None, "reject_reason": cp.VISION_ERROR, "detail": decs["b-u"]["detail"]}
    assert len(calls) == 6
    spend = json.loads((tmp_path / "vision-spend.json").read_text())
    assert spend["calls"] == 4 and spend["usd"] == pytest.approx(0.004)  # failed parses are billed too


def test_vision_auth_failure_stops_the_run_but_keeps_checkpoint(tmp_path):
    _vision_tree(tmp_path, ["a-u", "b-u"])
    answers = iter([_answer(GOOD), _Resp(402, text="no credit")])
    with pytest.raises(SystemExit):
        cp.run_vision(tmp_path, "m", 5.0, "k", post=lambda u, **k: next(answers), sleep=lambda s: None,
                      encode=lambda p: "B64")
    assert json.loads((tmp_path / "decisions-vision.json").read_text())["a-u"]["pick"] == 1


def test_vision_resume_skip_decisions_and_checkpoints(tmp_path, monkeypatch):
    slugs = [f"s{i:02d}" for i in range(45)]
    _vision_tree(tmp_path, slugs + ["manual-ok", "manual-rejected"])
    skip = tmp_path / "manual.json"
    skip.write_text(json.dumps({"manual-ok": {"pick": 0}, "manual-rejected": {"pick": None, "reject_reason": "x"}}))
    writes = []
    real = cp._write_json_atomic

    def spy(path, data):
        if path.name == "decisions-vision.json":
            writes.append(len(data))
        real(path, data)

    monkeypatch.setattr(cp, "_write_json_atomic", spy)
    asked = []

    def post(url, **kw):
        asked.append(kw["json"]["messages"][0]["content"][0]["text"])
        return _answer(GOOD)

    kw = dict(post=post, sleep=lambda s: None, encode=lambda p: "B64")
    cp.run_vision(tmp_path, "m", 5.0, "k", skip_decisions=skip, limit=30, **kw)
    assert len(asked) == 30 and writes[:1] == [20]  # checkpoint after 20 schools, final write on exit
    saved = json.loads((tmp_path / "decisions-vision.json").read_text())
    assert len(saved) == 30 and "manual-ok" not in saved
    saved["s05"] = {"pick": None, "reject_reason": cp.VISION_ERROR}
    (tmp_path / "decisions-vision.json").write_text(json.dumps(saved))

    asked.clear()
    decs = cp.run_vision(tmp_path, "m", 5.0, "k", skip_decisions=skip, resume=True, **kw)
    # 47 schools - 1 approved manual - 29 already decided = 17 asked (s05 retried, manual-rejected re-curated)
    assert len(asked) == 17 and decs["s05"]["pick"] == 1 and decs["manual-rejected"]["pick"] == 1
    assert "manual-ok" not in decs and len(decs) == 46
    spend = json.loads((tmp_path / "vision-spend.json").read_text())
    assert spend["calls"] == 47  # spend carried across the resume


def test_vision_spend_cap_counts_previous_runs(tmp_path):
    _vision_tree(tmp_path, ["a-u", "b-u"])
    (tmp_path / "vision-spend.json").write_text(json.dumps({"model": "m", "calls": 9, "prompt_tokens": 0,
                                                             "completion_tokens": 0, "usd": 3.5}))
    decs = cp.run_vision(tmp_path, "m", 3.5, "k", resume=True, post=lambda u, **k: pytest.fail("over cap"),
                         sleep=lambda s: None, encode=lambda p: "B64")
    assert decs == {}


@pytest.mark.parametrize("author, flagged", [
    ("Jane Smith", None), ("Middlesex University", None), ("Kenji Matsushita", None), ("Grapevine Photo", None),
    ("John Hancock", None), ("Emily Dickinson", None), ("E. E. Cummings", None), ("Penistone Archive", None),
    ("xXsexyXx", "sexy"), ("Dick Rochester from Lafayette", None), ("Cock Lane", "cock"), ("PornStarCampus", "porn"), ("shit happens", "shit"),
])
def test_author_flag(author, flagged):
    assert cp.author_flag(author) == flagged


def test_contact_sheets_prefix_and_homepage_only(tmp_path):
    rows = []
    for i, hp in enumerate((True, False, True)):
        jpg = tmp_path / f"r{i}.jpg"
        Image.new("RGB", (960, 640), (90, 90, 90)).save(jpg)
        rows.append({"school_name": f"S{i}", "place_name": "Quad", "location": "X, ST", "quality_score": 4 if hp else 3,
                     "license": "CC BY 4.0", "author": "A", "homepage_eligible": hp, "local_jpg": str(jpg)})
    paths = cp.render_contact_sheets(tmp_path, rows, per_sheet=1, prefix="full-homepage-contact-sheet", homepage_only=True)
    assert [p.name for p in paths] == ["full-homepage-contact-sheet-1.jpg", "full-homepage-contact-sheet-2.jpg"]
    assert [p.name for p in cp.render_contact_sheets(tmp_path, rows)] == ["pilot-contact-sheet.jpg"]


def test_vision_retired_model_stops_and_reasoning_effort_is_sent(tmp_path):
    _vision_tree(tmp_path, ["a-u"])
    with pytest.raises(SystemExit):
        cp.run_vision(tmp_path, "gone/model", 1.0, "k", post=lambda u, **k: _Resp(404, text="no provider"),
                      sleep=lambda s: None, encode=lambda p: "B64")
    sent = []

    def post(url, **kw):
        sent.append(kw["json"])
        return _answer(GOOD)

    cp.run_vision(tmp_path, "m", 1.0, "k", resume=True, post=post, sleep=lambda s: None, encode=lambda p: "B64",
                  reasoning_effort="minimal")
    assert sent[0]["reasoning"] == {"effort": "minimal"}
    cp.ask_vision(post, "k", "m", [], {1}, {"calls": 0, "prompt_tokens": 0, "completion_tokens": 0, "usd": 0.0})
    assert "reasoning" not in sent[-1]
