from __future__ import annotations

import contextlib
import csv
import hashlib
import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

from tools.ipeds import finance_f2 as f2
from tools.ipeds import finance_preview as preview
from tools.ipeds import finance_refresh as refresh
from tools.ipeds import test_finance_f2 as fixtures

# Twenty colleges, one more left out of FY2019 and two peers, so each has 22 peers. One closes in December.
OMITTED = "palm-beach-atlantic-university"
ROSTER = dict([*preview.SCHOOLS.items()][:20]) | {OMITTED: preview.SCHOOLS[OMITTED]}
IDS = [*ROSTER.values(), "999001", "999002"]
FIRST, DECEMBER, PEER = IDS[0], IDS[1], IDS[-1]


class Sources:
    """A small NCES folder. Balances run on from year to year."""

    def __init__(self, folder: Path):
        self.root, self.digests = folder, {}
        folder.mkdir()
        self.make = fixtures.SourceFiles()
        self.make.root, self.make.digests = folder, {}

    def add(self, fy, *, amounts=None, place=None, flags=None, label="Provisional release", coded_year=None):
        """Overrides are {UNITID: {name: value}}."""
        stem = f"F{(fy - 1) % 100:02}{fy % 100:02}_F2"
        finance, reporting, directory = [], [], []
        for n, unitid in enumerate(IDS):
            opening = 1000 + n + 30 * (fy - 2019)
            values = {"F2H01": opening, "F2H02": opening + 30} | (amounts or {}).get(unitid, {})
            finance.append(fixtures.row(values, fy=fy) | {"UNITID": unitid})
            begin, end = (f"01{fy - 1}", f"12{fy - 1}") if unitid == DECEMBER else (f"07{fy - 1}", f"06{fy}")
            reporting.append({"UNITID": unitid} | fixtures.FLAGS | {"FYBEG": begin, "FYEND": end} | (flags or {}).get(unitid, {}))
            campus = {"INSTNM": f"College {n}", "F1SYSTYP": "1" if fy == 2019 and unitid == ROSTER[OMITTED] else "2"}
            directory.append({"UNITID": unitid} | fixtures.PLACE | campus | (place or {}).get(unitid, {}))
        titles = {code: title for code, title in f2.TITLES.items() if code not in f2.UNSUPPORTED.get(fy, ())}
        self.pack(f"{stem}.zip", f"{stem}.csv", self.csv(finance))
        self.pack(f"{stem}_Dict.zip", f"{stem}.xlsx", self.make.save({
            "Introduction": [["About"], [f"({label})"], ["Filename", stem]],
            "varlist": [["varname", "varTitle"], *titles.items()],
            "imputation values": [["CodeValue", "ValueLabel"], *f2.FLAG_LABELS.items()],
        }))
        for family, rows in (("FLAGS", reporting), ("HD", directory)):
            self.pack(f"{family}{fy}.zip", f"{family}{fy}.csv", self.csv(rows))
            self.pack(f"{family}{fy}_Dict.zip", f"{family}{fy}.xlsx", self.make.codebook(family, coded_year or fy))

    def pack(self, name, member, content):
        self.make.pack(name, {member: content})

    def csv(self, rows):
        stream = io.StringIO()
        writer = csv.DictWriter(stream, rows[0])
        writer.writeheader()
        writer.writerows(rows)
        return stream.getvalue().encode()

    def cpi(self, skip=(), **changes):
        rows = [f"{y}-{m:02}-01,{changes.get(f'm{y}{m:02}', f'{y - 1800}.{m:02}0')}" for y in range(2018, 2023) for m in range(1, 13)]
        rows = [row if row[:7] not in skip else row[:11] for row in rows]
        (self.root / "cpi.csv").write_text("\n".join(["observation_date,CPIAUCNS", *rows]) + "\n")


class Opener:
    """Serves a folder at the official addresses and 404s the rest."""

    def __init__(self, folder: Path, listed=2020, **errors):
        self.folder, self.errors, self.urls, self.agents = folder, errors, [], {}
        self.page = "".join(f'<a href="/IPEDS_{y}-{y - 1999}_Provisional.zip"></a><a href="/IPEDS{y}{y - 1999}Tablesdoc.xlsx"></a>'
                            for y in range(2019, listed + 1))

    def open(self, request, timeout=None):
        url = request.full_url
        self.urls.append(url)
        self.agents[url] = request.get_header("User-agent")
        name = "cpi.csv" if url == refresh.CPI_URL else url.rsplit("/", 1)[1]
        if url == refresh.NCES_IPEDS_ACCESS_PAGE:
            return io.BytesIO(self.page.encode())
        answer = self.errors.get(name.removesuffix(".zip"), 200)
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, bytes):
            return io.BytesIO(answer)
        if answer != 200 or not (self.folder / name).exists():
            raise urllib.error.HTTPError(url, 404 if answer == 200 else answer, "error", {}, None)
        return io.BytesIO((self.folder / name).read_bytes())


class Refresh(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for shared, value in ((preview.SCHOOLS, ROSTER), (preview.OUT_OF_SCOPE, {OMITTED: {2019: ("College 20", "OH")}})):
            patch = mock.patch.dict(shared, value, clear=True)
            patch.start()
            self.addCleanup(patch.stop)
        self.top = Path(folder.name)
        self.root, self.evidence = self.top / "repo", self.top / "evidence"
        self.source = Sources(self.top / "input")
        self.source.add(2019, label="Final release")
        self.source.add(2020)
        self.source.cpi()
        pins = {name: refresh.sha256_file(self.source.root / name) for name in preview.source_files([2019, 2020])}
        cpi = refresh.extend_cpi({}, preview.load_cpi(self.source.root / "cpi.csv"), range(2019, 2021))
        data = preview.build(self.source.root, pins=pins, cpi={month: float(value) for month, value in cpi.items()})
        for name in (refresh.PINS, refresh.MANIFEST):
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
        (self.root / refresh.PINS).write_text("".join(f"{digest}  {name}\n" for name, digest in pins.items()))
        (self.root / refresh.CPI_ROWS).write_text("observation_date,CPIAUCNS\n" + "".join(f"{m}-01,{v}\n" for m, v in cpi.items()))
        listed = preview.write_schools(self.root / refresh.RELEASED, data)
        (self.root / refresh.MANIFEST).write_text(preview.manifest_text(listed))

    def published(self):
        return {slug: json.loads((self.root / refresh.RELEASED / f"{slug}.json").read_text()) for slug in ROSTER}

    def files(self):
        return {str(p.relative_to(self.root)): p.read_bytes() for p in sorted(self.root.rglob("*")) if p.is_file()}

    def run_cli(self, *extra, source=None, opener=None):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            code = refresh.main([str(source or self.source.root), "--evidence", str(self.evidence), *extra], root=self.root, opener=opener)
        return code, json.loads((self.evidence / "summary.json").read_text())

    def assert_blocked(self, message, **options):
        before = self.files()
        (self.evidence / "summary.json").parent.mkdir(exist_ok=True)
        (self.evidence / "summary.json").write_text('{"status": "changed"}')
        code, result = self.run_cli(*options.pop("extra", ()), **options)
        self.assertEqual((code, result["status"]), (1, "blocked"))
        self.assertIn(message, result["reason"])
        self.assertIn(message, (self.evidence / "summary.md").read_text())
        self.assertEqual(self.files(), before)

    def test_unchanged_sources_write_nothing(self):
        before = self.files()
        self.source.cpi(skip=("2020-10",))  # A gap outside the months in use is not a change.
        code, result = self.run_cli()
        self.assertEqual((code, result["status"], result["years"]), (0, "unchanged", [2019, 2020]))
        self.assertEqual(self.files(), before)

    def test_new_year_updates_every_file_then_settles(self):
        self.source.add(2021)
        original = self.files()
        code, result = self.run_cli()
        evidence = [(self.evidence / name).read_bytes() for name in ("summary.json", "summary.md")]
        after = self.files()
        self.assertEqual((code, result["status"], result["new_years"], result["revised_years"]), (0, "changed", [2021], []))
        self.assertEqual({name for name in after if after[name] != original[name]},
                         {refresh.PINS, refresh.CPI_ROWS, refresh.MANIFEST, *(f"{refresh.RELEASED}/{slug}.json" for slug in ROSTER)})
        self.assertEqual(hashlib.sha256(after[refresh.MANIFEST]).hexdigest(), result["snapshot_sha256"])
        self.assertEqual(after[refresh.MANIFEST].decode(), preview.manifest_text(preview.digests(self.root / refresh.RELEASED)))
        self.assertIn(b"2021-09-01,221.090\n", after[refresh.CPI_ROWS])
        school = self.published()["georgetown"]
        self.assertEqual([year["fy"] for year in school["years"]], [2019, 2020, 2021])
        self.assertEqual(school["years"][2]["peers"]["byBand"]["distribution"]["count"], 22)
        self.assertEqual([year["fy"] for year in self.published()[OMITTED]["years"]], [2020, 2021])
        self.assertEqual((len(result["annual"]), result["differences"]), (21, []))
        for pool in result["exclusions"]["2021"].values():
            self.assertEqual(sum(pool.values()), len(IDS))
        # A December close has no CPI row. The gap is stated, never filled from a nearby month.
        self.assertIn([2021, "bates", "Real growth withheld: no CPI-U row for 2019-12 or 2020-12"], result["exceptions"])
        self.assertEqual(self.run_cli()[1]["status"], "unchanged")
        self.assertEqual(self.files(), after)
        for name, content in original.items():
            (self.root / name).write_bytes(content)
        self.run_cli()
        self.assertEqual(self.files(), after)
        self.assertEqual([(self.evidence / name).read_bytes() for name in ("summary.json", "summary.md")], evidence)

    def test_same_year_revision_is_a_historical_difference(self):
        self.source.add(2020, amounts={FIRST: {"F2E011": 49, "F2E021": 11}}, label="Final release")
        code, result = self.run_cli()
        self.assertEqual((code, result["new_years"], result["revised_years"]), (0, [], [2020]))
        self.assertEqual(result["differences"], [
            [2020, "georgetown", "F2E011", "$50 (flag R)", "$49 (flag R)"],
            [2020, "georgetown", "F2E021", "$10 (flag R)", "$11 (flag R)"],
        ])

    def test_another_filers_revision_shows_as_a_peer_change(self):
        # Quartiles are compared unrounded, so a small shift is still listed.
        self.source.add(2020, amounts={PEER: {"F2H01": 100, "F2H02": 130}})
        result = self.run_cli()[1]
        self.assertTrue(result["differences"])
        self.assertTrue(all("peers" in row[2] for row in result["differences"]))
        old, new = self.published(), self.published()
        new["duke"]["years"][1]["peers"]["broader"]["distribution"]["median"] += 1e-9
        row, = refresh.find_differences(old, new)
        self.assertEqual((row[:3], row[3]), ([2020, "duke", "Distribution peers (broader)"], row[4]))

    def test_reviewed_rename_keeps_historical_identity(self):
        old = self.published()
        old["duke"]["years"][-1]["reporter"]["INSTNM"] = "Reviewed new name"
        refresh.check_sources(old, old)
        new = json.loads(json.dumps(old))
        new["duke"]["years"][0]["reporter"]["INSTNM"] = "Reviewed new name"
        with self.assertRaisesRegex(f2.SourceError, "identity"):
            refresh.check_sources(old, new)

    def test_revision_surfaces_next_year_comparisons(self):
        self.source.add(2019, label="Final release", amounts={FIRST: {"F2H02": 1035}})
        result = self.run_cli()[1]
        self.assertEqual(result["revised_years"], [2019])
        changes = [r[2] for r in result["differences"] if r[:2] == [2020, "georgetown"]]
        self.assertIn("Endowment growth", changes)
        self.assertIn("Purchasing power", changes)
        # The report covers the revised year without the school left out of it.
        self.assertEqual({row[1] for row in result["annual"]}, set(ROSTER) - {OMITTED})
        self.assertEqual([release[0] for release in result["releases"]], [2019, 2020])
        self.assertIn(f"{OMITTED} FY2019.", (self.evidence / "summary.md").read_text())

    def test_unsafe_inputs_block_and_change_nothing(self):
        source = self.source
        cases = {
            "Missing source files: FLAGS2020.zip": lambda: (source.root / "FLAGS2020.zip").unlink(),
            "Missing source files: F2021_F2_Dict.zip": lambda: source.pack("F2021_F2.zip", "f2021_f2.csv", b"x"),
            "CPI-U has no value for 2021-08": lambda: (source.add(2021), source.cpi(skip=("2021-08",))),
            "CPI-U changed or is missing for reviewed months: 2019-06": lambda: source.cpi(m201906="1.000"),
            "HD2021_Dict.zip does not describe HD2021": lambda: (
                source.add(2021), source.pack("HD2021_Dict.zip", "hd.xlsx", source.make.codebook("HD", 2020))),
            "FLAGS2021_Dict.zip does not describe FLAGS2021": lambda: source.add(2021, coded_year=2020),
            "status unverified": lambda: source.add(2020, label="Preliminary release"),
            "F1819_F2.zip went back": lambda: source.add(2019),
            "Review georgetown identity for FY2021: INSTNM": lambda: source.add(2021, place={FIRST: {"INSTNM": "Other College"}}),
            "Review georgetown identity for FY2019: STABBR": lambda: source.add(
                2019, label="Final release", place={FIRST: {"STABBR": "PA"}}),
            "Review georgetown reporting period and entity for FY2021": lambda: source.add(
                2021, flags={FIRST: {"FYBEG": "072019", "FYEND": "062020"}}),
            "Review georgetown fiscal period for FY2021: begin": lambda: source.add(
                2021, flags={FIRST: {"FYBEG": "092020", "FYEND": "082021"}}),
            "Review georgetown fiscal period for FY2020: begin": lambda: source.add(
                2020, flags={FIRST: {"FYBEG": "062019", "FYEND": "052020"}}),
            f"Review {OMITTED} identity for omitted FY2019": lambda: source.add(
                2019, label="Final release", place={ROSTER[OMITTED]: {"INSTNM": "Another University"}}),
            f"Review the omission of {OMITTED} for FY2019": lambda: source.add(
                2019, label="Final release", place={ROSTER[OMITTED]: {"F1SYSTYP": "2"}}),
            f"Review {OMITTED} reporting period and entity for FY2021": lambda: source.add(
                2021, place={ROSTER[OMITTED]: {"F1SYSTYP": "1"}}),
            "is not in": lambda: source.pack("HD2020.zip", "hd2020.csv", source.csv([{"UNITID": "1"} | fixtures.PLACE])),
            "does not match the committed school files": lambda: (self.root / refresh.RELEASED / "duke.json").write_text("{}"),
            "not exactly the reviewed roster": lambda: (self.root / refresh.RELEASED / "duke.json").unlink(),
            "The committed duke file does not match its federal ID": lambda: preview.SCHOOLS.update(duke="999001"),
        }
        for message, damage in cases.items():
            with self.subTest(message):
                self.setUp()
                source = self.source
                damage()
                self.assert_blocked(message)

    def test_active_withdrawal_needs_review_when_its_file_is_replaced(self):
        digest = refresh.sha256_file(self.source.root / "F1920_F2.zip")
        self.source.add(2020, amounts={FIRST: {"F2E136": 5}})
        with mock.patch.dict(preview.WITHDRAWALS, {digest: {FIRST: {"F2H02": "Under review"}}}):
            self.assert_blocked("Withdrawal does not match this snapshot")

    def test_reviewed_holds_survive_a_new_year(self):
        pins = f2.load_digests(self.root / refresh.PINS)
        holds = {pins["F1920_F2.zip"]: {FIRST: {"F2H02": "Under review"}, PEER: {"F2H03C": "Under review"}}}
        with mock.patch.dict(preview.WITHDRAWALS, holds):
            cpi = {month: float(value) for month, value in preview.load_cpi(self.root / refresh.CPI_ROWS).items()}
            listed = preview.write_schools(self.root / refresh.RELEASED, preview.build(self.source.root, pins=pins, cpi=cpi))
            (self.root / refresh.MANIFEST).write_text(preview.manifest_text(listed))
            self.assertEqual(self.run_cli()[1]["status"], "unchanged")
            before = self.published()
            self.source.add(2021)
            code, result = self.run_cli()
        self.assertEqual((code, result["new_years"], result["differences"]), (0, [2021], []))
        after = self.published()
        self.assertEqual({slug: school["years"][:-1] for slug, school in after.items()},
                         {slug: school["years"] for slug, school in before.items()})
        self.assertEqual(after["georgetown"]["years"][1]["items"]["F2H02"]["reason"], "Under review")
        # The held peer leaves the 2020 pool only. A held close does not touch an opening-value ratio.
        counts = [year["peers"]["broader"]["distribution"]["count"] for year in after["duke"]["years"][1:]]
        self.assertEqual(counts, [21, 22])

    def test_code_changes_cannot_pass_as_source_changes(self):
        def altered(*args, **options):
            data = preview.build(*args, **options)
            data["duke"]["years"][0]["items"]["F2B02"]["value"] += 1
            return data

        with mock.patch.object(refresh, "build", altered):
            self.assert_blocked("do not rebuild")
            self.source.add(2021)
            self.assert_blocked("duke FY2019 changed although its source files did not")

    def test_failed_write_restores_every_file(self):
        self.source.add(2021)
        write, calls = Path.write_bytes, []

        def fail_once(path, content):
            calls.append(path)
            if len(calls) == 3:
                raise OSError("disk full")
            return write(path, content)

        with mock.patch.object(Path, "write_bytes", fail_once):
            self.assert_blocked("disk full")

    def test_fetch_finds_a_new_year_at_the_official_addresses(self):
        self.source.add(2021)
        opener = Opener(self.source.root, listed=2021)
        code, result = self.run_cli("--fetch", source=self.top / "fetched", opener=opener)
        self.assertEqual((code, result["new_years"]), (0, [2021]))
        self.assertIn(f2.LEGACY_FILES + "F2021_F2.zip", opener.urls)
        self.assertEqual(f2.files_url(2025), f2.COMPLETE_FILES)

    def test_fetch_failures_block(self):
        cases = {
            "NCES lists fiscal 2021 but F2021_F2.zip": Opener(self.source.root, listed=2021),
            "lists no releases": Opener(self.source.root, listed=2018),
            "F2021_F2.zip: HTTP Error 503": Opener(self.source.root, F2021_F2=503),
            "FLAGS2019.zip: HTTP Error 404": Opener(self.source.root, FLAGS2019=404),
        }
        for n, (message, opener) in enumerate(cases.items()):
            with self.subTest(case=n, reason=message), mock.patch.object(refresh.time, "sleep"):
                self.assert_blocked(message, extra=["--fetch"], source=self.top / f"fetched{n}", opener=opener)
        self.source.add(2021)
        page = Opener(self.source.root, listed=2021, F2021_F2=b"<html>Not found</html>")
        self.assert_blocked("F2021_F2.zip is not a readable ZIP", extra=["--fetch"], source=self.top / "page", opener=page)
        self.assertTrue(page.urls[-1].endswith("/F2021_F2.zip"))
        self.assert_blocked("needs an empty folder", extra=["--fetch"], opener=page)
        request = mock.Mock(full_url="https://nces.ed.gov/a.zip")
        with self.assertRaises(f2.SourceError):
            refresh.SameHost().redirect_request(request, None, 302, "", {}, "https://example.org/a.zip")

    def test_only_the_cpi_request_adds_the_project_url(self):
        opener = Opener(self.source.root)
        self.assertEqual(self.run_cli("--fetch", source=self.top / "fetched", opener=opener)[0], 0)
        self.assertEqual(opener.agents.pop(refresh.CPI_URL), "quadfile-ipeds-loader/1.0 (+https://www.quadfile.org)")
        self.assertEqual(set(opener.agents.values()), {"quadfile-ipeds-loader/1.0"})

    def test_bad_cpi_download_blocks(self):
        # (answer, reason, requests made). Each case follows a new year, so there is a change to withhold.
        self.source.add(2021)
        good = (self.source.root / "cpi.csv").read_bytes()
        cases = [
            (TimeoutError("The read operation timed out"), "timed out", 3),
            (urllib.error.HTTPError(refresh.CPI_URL, 503, "Unavailable", {}, None), "HTTP Error 503", 3),
            (urllib.error.HTTPError(refresh.CPI_URL, 403, "Forbidden", {}, None), "HTTP Error 403", 1),
            (b"<html>Access denied</html>", "cpi.csv is not the CPIAUCNS series", 1),
            (good.replace(b"CPIAUCNS", b"CPIAUCSL", 1), "cpi.csv is not the CPIAUCNS series", 1),
            (good.replace(b"2019-06-01,219.060", b"2019-06-01,219.061"), "reviewed months: 2019-06", 1),
            (good.partition(b"2021-09-01")[0], "CPI-U has no value for 2021-09", 1),
        ]
        for n, (answer, message, requests) in enumerate(cases):
            with self.subTest(case=n, reason=message), mock.patch.object(refresh.time, "sleep"):
                opener = Opener(self.source.root, listed=2021, **{"cpi.csv": answer})
                self.assert_blocked(message, extra=["--fetch"], source=self.top / f"fetched{n}", opener=opener)
                self.assertEqual(opener.urls.count(refresh.CPI_URL), requests)

    def test_report_cannot_carry_markup(self):
        text = "\n".join(refresh.table(["A"], [["@team <b> [x](y) | `z`\n# h"]]))
        self.assertNotRegex(text, r"@team|(?<!\\)[<\[`#]")


class CommittedFiles(unittest.TestCase):
    def test_pins_index_snapshot_and_readers_agree(self):
        pins = f2.load_digests(f2.DEFAULT_DIGESTS)
        years = preview.pinned_years(pins)
        self.assertGreaterEqual(years[-1], 2024)
        self.assertEqual([*preview.CPI], [f"{fy}-{month:02}" for fy in years for month in range(5, 10)])
        folder = refresh.ROOT / refresh.RELEASED
        listed = preview.digests(folder)
        self.assertEqual(set(listed), set(preview.SCHOOLS))
        self.assertEqual((refresh.ROOT / refresh.MANIFEST).read_text(), preview.manifest_text(listed))
        self.assertEqual(sum(map(len, preview.OUT_OF_SCOPE.values())), 4)
        for slug in listed:
            school = json.loads((folder / f"{slug}.json").read_text())
            self.assertEqual([year["fy"] for year in school["years"]],
                             [fy for fy in years if fy not in preview.OUT_OF_SCOPE.get(slug, ())], slug)
            for fy, year in refresh.by_year(school).items():
                sources = (year["source"], year["source"]["flags"], year["source"]["directory"])
                self.assertEqual({s["sha256"] for s in sources} | {s["dictionarySha256"] for s in sources},
                                 {pins[name] for name in preview.source_files([fy])})


if __name__ == "__main__":
    unittest.main()
