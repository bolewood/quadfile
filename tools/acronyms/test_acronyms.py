"""Tests for the search-acronym generator, loader and the shared fixture (issue #680).

Rule tests use small inline inputs. The fixture test reads only committed
files (the search-universe snapshot and data/college-acronyms.json), so it
runs in CI without IPEDS downloads or database credentials.
"""

import json
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import build_acronyms as b  # noqa: E402
import load_acronyms as loader  # noqa: E402
import search_rank  # noqa: E402

ROOT = HERE.parents[1]
FIXTURE = json.loads((ROOT / "data" / "search-acronym-fixture.json").read_text())["queries"]
DATASET = json.loads((ROOT / "data" / "college-acronyms.json").read_text())


def row(ipeds_id, school_id, name, *, url=None, aliases=(), ug=1000, cds=False, degree=3):
    return {
        "ipeds_id": ipeds_id,
        "school_id": school_id,
        "school_name": name,
        "city": "Town",
        "state": "ST",
        "aliases": list(aliases),
        "website_url": url,
        "undergraduate_enrollment": ug,
        "has_cds": cds,
        "coverage_status": "not_checked",
        "predominant_degree": degree,
    }


def curated(add=(), deny_tokens=(), deny_pairs=()):
    return {
        "add": list(add),
        "deny_tokens": {b.compact(t) for t in deny_tokens},
        "deny_pairs": {(i, b.compact(t)) for i, t in deny_pairs},
        "deny_pair_rows": [],
    }


def tokens(result, ipeds_id):
    return [a["token"] for a in result.schools.get(ipeds_id, {}).get("aliases", [])]


def reasons(result, ipeds_id):
    return {d.token: d.reason for d in result.decisions if d.ipeds_id == ipeds_id}


# --------------------------------------------------------------------------
# IALIAS splitting and filters
# --------------------------------------------------------------------------


def test_ialias_splits_on_all_four_separators():
    assert b.split_ialias("Alpha U | Beta Tech, Gamma; Delta/Epsilon") == [
        "Alpha U", "Beta Tech", "Gamma", "Delta", "Epsilon"
    ]
    assert b.split_ialias("   ") == []


def test_the_fragments_long_tokens_and_generic_words_are_dropped():
    rows = [row("100001", "rutgers-new-brunswick", "Rutgers University-New Brunswick")]
    hd = {"100001": {"IALIAS": "Rutgers, the State University of New Jersey|RU NB Campus|Western|"
                     "A Very Long Alias Phrase With Many Words"}}
    r = b.build(rows, hd, curated())
    why = reasons(r, "100001")
    assert why["the state university of new jersey"] == "the_fragment"
    assert why["western"] == "generic_word"
    assert why["a very long alias phrase with many words"] == "too_long"
    assert tokens(r, "100001") == ["ru nb campus"]


def test_smart_quotes_and_periods_are_normalized():
    assert b.clean_token("U.Va.") == "uva"
    assert b.clean_token("St. Mary" + chr(0x2019) + "s") == "st marys"
    assert b.clean_token("A" + chr(0x2013) + "B" + chr(0xA0) + "C") == "a b c"
    assert b.clean_token("W&M") == "w&m"
    assert b.compact("Ole Miss") == "olemiss"


def test_tokens_already_matched_by_own_slug_or_name_are_dropped():
    rows = [row("100002", "harvard", "Harvard University", aliases=["harvard-university"])]
    hd = {"100002": {"IALIAS": "Harvard|Harvard University|Crimson U"}}
    r = b.build(rows, hd, curated())
    why = reasons(r, "100002")
    assert why["harvard"] == "already_matches"
    assert why["harvard university"] == "already_matches"
    assert tokens(r, "100002") == ["crimson u"]


def test_redundant_name_prefix_is_dropped():
    rows = [row("100003", "pace-university-new-york", "Pace University")]
    hd = {"100003": {"IALIAS": "Pace|Pace U"}}
    r = b.build(rows, hd, curated())
    assert reasons(r, "100003")["pace"] == "redundant_prefix"


def test_denylist_tokens_and_pairs():
    rows = [row("100004", "alpha-college", "Alpha College"), row("100005", "beta-college", "Beta College")]
    hd = {"100004": {"IALIAS": "Techy|Gizmo"}, "100005": {"IALIAS": "Gizmo"}}
    r = b.build(rows, hd, curated(deny_tokens=["techy"], deny_pairs=[("100004", "gizmo")]))
    assert reasons(r, "100004") == {"techy": "denied", "gizmo": "denied"}
    assert tokens(r, "100005") == ["gizmo"]


# --------------------------------------------------------------------------
# .edu roots
# --------------------------------------------------------------------------


def test_edu_root_parsing():
    assert b.edu_root("https://www.nd.edu/") == "nd"
    assert b.edu_root("https://umich.edu/") == "umich"
    assert b.edu_root("bloomington.iu.edu/admissions") == "iu"
    assert b.edu_root("www.example.com") is None
    assert b.edu_root("https://someone@college.edu/") == "college"
    assert b.strip_userinfo("https://someone@college.edu/x") == "https://college.edu/x"
    assert b.strip_userinfo("college.edu/a@b") == "college.edu/a@b"
    assert b.edu_root(None) is None


def test_edu_root_emitted_only_for_a_single_owner():
    rows = [
        row("100010", "solo-university", "Solo University", url="https://www.soloville.edu/"),
        row("100011", "big-state-main", "Big State University-Main", url="https://www.bsys.edu/"),
        row("100012", "big-state-branch", "Big State University-Branch", url="https://branch.bsys.edu/"),
    ]
    r = b.build(rows, {}, curated())
    assert tokens(r, "100010") == ["soloville"]
    assert tokens(r, "100011") == [] and tokens(r, "100012") == []
    assert r.shared_roots == {"bsys": ["big-state-main", "big-state-branch"]}
    assert reasons(r, "100011")["bsys"] == "shared_root"


# --------------------------------------------------------------------------
# Short-token gate and collision guard
# --------------------------------------------------------------------------


def test_short_tokens_wait_for_review_unless_curated_for_that_school():
    rows = [
        row("100020", "boston-college", "Boston College", url="https://www.bc.edu/", cds=True),
        row("100021", "broward-college", "Broward College", url="https://www.broward.edu/", ug=25000),
    ]
    hd = {"100021": {"IALIAS": "BC"}}
    r = b.build(rows, hd, curated())
    assert reasons(r, "100020")["bc"] == "short_unreviewed"
    assert reasons(r, "100021")["bc"] == "short_unreviewed"
    approved = curated(add=[{"ipeds_id": "100020", "school_id": "boston-college", "aliases": ["bc"]}])
    r = b.build(rows, hd, approved)
    # Approval is per (token, school): Broward's IALIAS "BC" still waits.
    assert tokens(r, "100020") == ["bc"]
    assert "bc" not in tokens(r, "100021")
    assert [a["source"] for a in r.schools["100020"]["aliases"]] == ["curated"]


def test_token_equal_to_another_schools_slug_or_alias_is_dropped_unless_curated():
    rows = [
        row("100030", "rpi", "Rensselaer Polytechnic Institute"),
        row("100031", "rose-hulman", "Rose-Hulman Institute of Technology"),
        row("100032", "upenn", "University of Pennsylvania", aliases=["penn"]),
        row("100033", "keystone-college", "Keystone College"),
    ]
    hd = {"100031": {"IALIAS": "RPI"}, "100033": {"IALIAS": "Penn"}}
    r = b.build(rows, hd, curated())
    assert reasons(r, "100031")["rpi"] == "other_school_slug"
    assert reasons(r, "100033")["penn"] == "other_school_slug"
    shared = curated(add=[{"ipeds_id": "100031", "school_id": "rose-hulman", "aliases": ["rpi"]}])
    assert tokens(b.build(rows, hd, shared), "100031") == ["rpi"]


def test_curated_entry_must_name_the_current_slug():
    rows = [row("100040", "alpha-college", "Alpha College")]
    bad = curated(add=[{"ipeds_id": "100040", "school_id": "old-slug", "aliases": ["ac"]}])
    with pytest.raises(ValueError, match="not old-slug"):
        b.build(rows, {}, bad)
    missing = curated(add=[{"ipeds_id": "999999", "school_id": "x", "aliases": ["x"]}])
    with pytest.raises(ValueError, match="not an in-scope school"):
        b.build(rows, {}, missing)


# --------------------------------------------------------------------------
# Determinism and committed files
# --------------------------------------------------------------------------


def test_output_is_deterministic():
    rows = [
        row("100051", "beta-university", "Beta University", url="https://bversity.edu/"),
        row("100050", "alpha-college", "Alpha College", url="https://alphac.edu/"),
    ]
    hd = {"100050": {"IALIAS": "Zed Alpha|Ace College"}}
    inputs = {"hd2024_sha256": "0" * 64, "snapshot_fetched_at_utc": "2026-01-01T00:00:00Z"}
    one = b.render_dataset(b.dataset(b.build(rows, hd, curated()), inputs))
    two = b.render_dataset(b.dataset(b.build(list(reversed(rows)), hd, curated()), inputs))
    assert one == two
    assert list(json.loads(one)["schools"]) == ["100050", "100051"]


def test_committed_snapshot_has_no_url_userinfo():
    for r in b.read_snapshot(b.SNAPSHOT_PATH)["rows"]:
        assert "@" not in (r["website_url"] or ""), r["school_id"]


def test_committed_dataset_is_valid_for_the_loader():
    rows = loader.rows_from_dataset(DATASET)
    assert len(rows) == DATASET["counts"]["aliases"]
    snapshot = {r["ipeds_id"]: r for r in b.read_snapshot(b.SNAPSHOT_PATH)["rows"]}
    for ipeds_id, school in DATASET["schools"].items():
        assert snapshot[ipeds_id]["school_id"] == school["school_id"]
    # Short tokens only come from curated approvals.
    for school in DATASET["schools"].values():
        for a in school["aliases"]:
            if len(b.compact(a["token"])) <= b.SHORT_MAX:
                assert a["source"] == "curated", a


def nickname_tokens():
    import yaml

    data = yaml.safe_load((ROOT / "data" / "search_nicknames.yaml").read_text())
    return {b.compact(a) for n in data["nicknames"] for a in n["aliases"]}


def test_every_curated_addition_is_in_the_dataset():
    snapshot = {r["ipeds_id"]: r for r in b.read_snapshot(b.SNAPSHOT_PATH)["rows"]}
    for entry in b.load_curated(b.CURATED_PATH)["add"]:
        ipeds_id = str(entry["ipeds_id"])
        have = {b.compact(a["token"]) for a in DATASET["schools"].get(ipeds_id, {}).get("aliases", [])}
        already = {b.compact(a) for a in snapshot[ipeds_id]["aliases"]} | {b.compact(entry["school_id"])}
        for alias in entry["aliases"]:
            c = b.compact(str(alias))
            assert c in have or c in already, f"{alias} missing for {entry['school_id']}"


def test_snapshot_aliases_are_crosswalk_only():
    """The snapshot must not carry search aliases back in.

    If --refresh-snapshot ever read institution_cds_coverage.aliases after a
    load, every token would look already present, the build would empty the
    dataset and the fixture would still pass on the snapshot's copies. Curated
    tokens may only appear there when they are also crosswalk nicknames.
    """
    snapshot = {r["ipeds_id"]: r for r in b.read_snapshot(b.SNAPSHOT_PATH)["rows"]}
    nicknames = nickname_tokens()
    for entry in b.load_curated(b.CURATED_PATH)["add"]:
        crosswalk = {b.compact(a) for a in snapshot[str(entry["ipeds_id"])]["aliases"]}
        leaked = [a for a in entry["aliases"] if b.compact(str(a)) in crosswalk - nicknames]
        assert not leaked, f"snapshot aliases for {entry['school_id']} carry search aliases {leaked}"


def test_committed_dataset_matches_generator_when_hd2024_is_present():
    """Drift check; skipped where the IPEDS file is not cached (CI)."""
    if not b.DEFAULT_HD_ZIP.exists():
        pytest.skip("HD2024.zip not cached")
    snap = b.read_snapshot(b.SNAPSHOT_PATH)
    result = b.build(snap["rows"], b.read_hd(b.DEFAULT_HD_ZIP), b.load_curated(b.CURATED_PATH))
    assert result.schools == DATASET["schools"]


def test_loader_rejects_bad_rows():
    with pytest.raises(loader.InvalidDataset):
        loader.rows_from_dataset({"schools": {"12": {"school_id": "x", "aliases": [{"token": "ok", "source": "edu"}]}}})
    with pytest.raises(loader.InvalidDataset):
        loader.rows_from_dataset({"schools": {"123456": {"school_id": "x", "aliases": [{"token": "BAD!", "source": "edu"}]}}})
    with pytest.raises(loader.InvalidDataset):
        loader.rows_from_dataset({"schools": {"123456": {"school_id": "x", "aliases": [{"token": "ok", "source": "wiki"}]}}})


def test_loader_diff():
    cur = [{"ipeds_id": "1", "alias": "a", "source": "edu"}, {"ipeds_id": "1", "alias": "b", "source": "edu"}]
    new = [{"ipeds_id": "1", "alias": "b", "source": "curated"}, {"ipeds_id": "2", "alias": "c", "source": "edu"}]
    d = loader.diff(cur, new)
    assert d == {"added": [("2", "c")], "removed": [("1", "a")], "source_changed": [("1", "b")]}


def test_offline_dry_run_writes_nothing(capsys, monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("QUADFILE_DATABASE_URL", raising=False)
    monkeypatch.delenv("PGHOST", raising=False)
    assert loader.main([]) == 0
    assert "dry run (offline)" in capsys.readouterr().out
    assert loader.main(["--apply"]) == 2


# --------------------------------------------------------------------------
# The shared fixture against the search_institutions ranking
# --------------------------------------------------------------------------


def test_fixture_has_the_key_traps():
    queries = {c["query"] for c in FIXTURE}
    assert len(queries) == len(FIXTURE), "a query is listed twice"
    assert len(FIXTURE) >= 50
    assert {"nd", "bc", "ut", "osu", "usc", "psu", "umich", "vt", "tamu", "uiuc", "cmu"} <= queries


@pytest.mark.parametrize("case", FIXTURE, ids=lambda c: c["query"])
def test_search_institutions_ranking_meets_fixture(case):
    rows = b.coverage_rows_with_aliases(b.read_snapshot(b.SNAPSHOT_PATH)["rows"], DATASET["schools"])
    [check] = search_rank.check_fixture(rows, [case])
    assert check["ok"], f"{case['query']}: {check['reason']} (top 3: {check['got']})"


def test_rank_sorts_zero_enrollment_ahead_of_missing():
    rows = [
        row("1", "alpha-a", "Alpha A", aliases=["zz"], ug=None),
        row("2", "alpha-b", "Alpha B", aliases=["zz"], ug=0),
    ]
    assert [r["school_id"] for r in search_rank.search(rows, "zz")] == ["alpha-b", "alpha-a"]


# --------------------------------------------------------------------------
# Round 2 guards: URL parsing, name prefix, curated file shape
# --------------------------------------------------------------------------


def test_userinfo_and_fragments_do_not_reach_the_root():
    assert b.strip_userinfo("https://college.edu/?next=a@b") == "https://college.edu/?next=a@b"
    assert b.strip_userinfo("https://college.edu#x@y") == "https://college.edu#x@y"
    assert b.edu_root("https://www.college.edu#top") == "college"
    assert b.edu_root("college.edu?x=1") == "college"


def test_spaceless_root_is_not_a_name_prefix():
    """saintmarys.edu does not already match "Saint Mary's College" by word prefix."""
    rows = [row("100060", "smc-indiana", "Saint Mary's College", url="https://www.saintmarys.edu/")]
    r = b.build(rows, {}, curated())
    assert tokens(r, "100060") == ["saintmarys"]


def test_deny_pairs_must_name_the_current_slug():
    rows = [row("100070", "alpha-college", "Alpha College")]
    bad = curated()
    bad["deny_pair_rows"] = [{"ipeds_id": "100070", "school_id": "wrong-slug", "token": "x"}]
    with pytest.raises(ValueError, match="not wrong-slug"):
        b.build(rows, {}, bad)
    gone = curated()
    gone["deny_pair_rows"] = [{"ipeds_id": "999999", "school_id": "x", "token": "x"}]
    with pytest.raises(ValueError, match="not an in-scope school"):
        b.build(rows, {}, gone)


def test_curated_school_has_one_add_line():
    rows = [row("100080", "alpha-college", "Alpha College")]
    twice = curated(add=[
        {"ipeds_id": "100080", "school_id": "alpha-college", "aliases": ["ac"]},
        {"ipeds_id": "100080", "school_id": "alpha-college", "aliases": ["alc"]},
    ])
    with pytest.raises(ValueError, match="two add lines"):
        b.build(rows, {}, twice)


def test_committed_dataset_has_no_denied_tokens():
    data = b.load_curated(b.CURATED_PATH)
    for ipeds_id, school in DATASET["schools"].items():
        for a in school["aliases"]:
            c = b.compact(a["token"])
            assert c not in data["deny_tokens"], (school["school_id"], a)
            assert (ipeds_id, c) not in data["deny_pairs"], (school["school_id"], a)


# --------------------------------------------------------------------------
# Loader guards
# --------------------------------------------------------------------------


def test_database_url_precedence():
    env = {"PGHOST": "pooler.example", "DATABASE_URL": "postgresql://direct/db", "QUADFILE_DATABASE_URL": "postgresql://q/db"}
    assert loader.database_url("postgresql://cli/db", env) == "postgresql://cli/db"
    # An exported PGHOST beats a URL sourced from .env.
    assert loader.database_url(None, env) == ""
    assert loader.database_url(None, {"QUADFILE_DATABASE_URL": "postgresql://q/db", "DATABASE_URL": "postgresql://d/db"}) == "postgresql://q/db"
    assert loader.database_url(None, {"DATABASE_URL": "postgresql://d/db"}) == "postgresql://d/db"
    assert loader.database_url(None, {}) is None


def test_empty_dataset_is_refused_unless_allowed():
    with pytest.raises(loader.InvalidDataset, match="no aliases"):
        loader.rows_from_dataset({"schools": {}})
    assert loader.rows_from_dataset({"schools": {}}, allow_empty=True) == []
    with pytest.raises(loader.InvalidDataset, match="must be an object"):
        loader.rows_from_dataset({"schools": []})
    with pytest.raises(loader.InvalidDataset, match="must be an object"):
        loader.rows_from_dataset({})


def test_shrink_over_20_percent_is_refused_unless_allowed():
    assert loader.shrink_problem(0, 0) is None
    assert loader.shrink_problem(100, 20) is None
    assert "would remove 21 of 100" in loader.shrink_problem(100, 21)
    assert loader.shrink_problem(100, 100, allow_shrink=True) is None


def test_empty_file_is_refused_by_the_cli(tmp_path, capsys, monkeypatch):
    for var in ("DATABASE_URL", "QUADFILE_DATABASE_URL", "PGHOST"):
        monkeypatch.delenv(var, raising=False)
    empty = tmp_path / "empty.json"
    empty.write_text(json.dumps({"schools": {}}))
    assert loader.main(["--data", str(empty)]) == 1
    assert "no aliases" in capsys.readouterr().err
    assert loader.main(["--data", str(empty), "--allow-empty"]) == 0


# --------------------------------------------------------------------------
# Copy-forward and Discovery drift
# --------------------------------------------------------------------------


def test_newest_coverage_refresh_keeps_search_aliases_and_earlier_fixes():
    """A later migration that redefines the refresh must copy this one forward."""
    marker = "create or replace function public.refresh_institution_cds_coverage()"
    defining = [p for p in sorted((ROOT / "supabase" / "migrations").glob("*.sql")) if marker in p.read_text().lower()]
    newest = defining[-1].read_text()
    for needle in ("institution_search_alias", "removed_at is null", "cds_freshness_floor", "institution_slug_crosswalk"):
        assert needle in newest, f"{defining[-1].name} lost {needle}"


def test_discovery_aliases_match_nicknames_plus_acronyms():
    sys.path.insert(0, str(ROOT / "tools" / "discovery_v2"))
    import build_discovery_dataset as dd

    nicknames = dd.load_nicknames(dd.NICKNAMES_PATH)
    acronyms = dd.load_acronyms(dd.ACRONYMS_PATH)
    data_dir = ROOT / "web" / "public" / "data" / "discovery" / "v1"
    manifest = json.loads((data_dir / "manifest.json").read_text())
    checked = 0
    for key in ("core", "extended"):
        for school in json.loads((data_dir / manifest["files"][key]["file"]).read_text())["schools"]:
            want = dd.merge_aliases(nicknames.get(school["slug"] or "", []), acronyms.get(school["unitid"], []))
            assert school["aliases"] == want, (school["slug"], school["aliases"], want)
            checked += 1
    assert checked > 2000


def test_rank_tiers_match_the_sql():
    rows = [
        row("1", "boston-college", "Boston College", aliases=["bc"], ug=10000, cds=True),
        row("2", "broward-college", "Broward College", aliases=["bc"], ug=25000, degree=2),
        row("3", "bcd-university", "BCD University", ug=50000, cds=True),
        row("4", "abc-college", "ABC College", ug=90000, cds=True),
    ]
    # Exact alias (tier 0) beats a prefix (tier 1); CDS beats enrollment within a tier.
    assert [r["school_id"] for r in search_rank.search(rows, "bc")] == ["boston-college", "broward-college", "bcd-university"]
    assert [r["school_id"] for r in search_rank.search(rows, "B&C")] == ["boston-college", "broward-college", "bcd-university"]
    assert search_rank.search(rows, "  ") == []
