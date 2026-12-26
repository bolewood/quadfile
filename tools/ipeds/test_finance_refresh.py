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

# The 20 colleges plus two peers, so each college has 21 peers. One closes in December.
IDS = [*preview.SCHOOLS.values(), "999001", "999002"]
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
            directory.append({"UNITID": unitid} | fixtures.PLACE | {"INSTNM": f"College {n}"} | (place or {}).get(unitid, {}))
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
        self.folder, self.errors, self.urls = folder, errors, []
        self.page = "".join(f'<a href="/IPEDS_{y}-{y - 1999}_Provisional.zip"></a><a href="/IPEDS{y}{y - 1999}Tablesdoc.xlsx"></a>'
                            for y in range(2019, listed + 1))

    def open(self, request, timeout=None):
        url = request.full_url
        self.urls.append(url)
        name = "cpi.csv" if url == refresh.CPI_URL else url.rsplit("/", 1)[1]
        if url == refresh.NCES_IPEDS_ACCESS_PAGE:
            return io.BytesIO(self.page.encode())
        answer = self.errors.get(name.removesuffix(".zip"), 200)
        if isinstance(answer, bytes):
            return io.BytesIO(answer)
        if answer != 200 or not (self.folder / name).exists():
            raise urllib.error.HTTPError(url, 404 if answer == 200 else answer, "error", {}, None)
        return io.BytesIO((self.folder / name).read_bytes())


class Refresh(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.top = Path(folder.name)
        self.root, self.evidence = self.top / "repo", self.top / "evidence"
        self.source = Sources(self.top / "input")
        self.source.add(2019, label="Final release")
        self.source.add(2020)
        self.source.cpi()
        pins = {name: refresh.sha256_file(self.source.root / name) for name in preview.source_files([2019, 2020])}
        cpi = refresh.extend_cpi({}, preview.load_cpi(self.source.root / "cpi.csv"), range(2019, 2021))
        data = preview.build(self.source.root, pins=pins, cpi={month: float(value) for month, value in cpi.items()})
        for name in (refresh.PINS, refresh.SNAPSHOT, *refresh.READERS):
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
        (self.root / refresh.PINS).write_text("".join(f"{digest}  {name}\n" for name, digest in pins.items()))
        (self.root / refresh.CPI_ROWS).write_text("observation_date,CPIAUCNS\n" + "".join(f"{m}-01,{v}\n" for m, v in cpi.items()))
        f2.write_json(self.root / refresh.SNAPSHOT, data)
        digest = refresh.sha256_file(self.root / refresh.SNAPSHOT)
        for name, constant in refresh.READERS.items():
            (self.root / name).write_text(f'// Reader\n{constant} = "{digest}";\n')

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
                         {refresh.PINS, refresh.CPI_ROWS, refresh.SNAPSHOT, *refresh.READERS})
        digest = hashlib.sha256(after[refresh.SNAPSHOT]).hexdigest()
        self.assertEqual(digest, result["snapshot_sha256"])
        for name, constant in refresh.READERS.items():
            self.assertEqual(after[name].decode(), f'// Reader\n{constant} = "{digest}";\n')
        self.assertIn(b"2021-09-01,221.090\n", after[refresh.CPI_ROWS])
        school = json.loads(after[refresh.SNAPSHOT])["georgetown"]
        self.assertEqual([year["fy"] for year in school["years"]], [2019, 2020, 2021])
        self.assertEqual(school["years"][2]["peers"]["byBand"]["distribution"]["count"], 21)
        self.assertEqual((len(result["annual"]), result["differences"]), (20, []))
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
        old = json.loads((self.root / refresh.SNAPSHOT).read_text())
        new = json.loads((self.root / refresh.SNAPSHOT).read_text())
        new["duke"]["years"][1]["peers"]["broader"]["distribution"]["median"] += 1e-9
        row, = refresh.find_differences(old, new)
        self.assertEqual((row[:3], row[3]), ([2020, "duke", "Distribution peers (broader)"], row[4]))

    def test_reviewed_rename_keeps_historical_identity(self):
        old = json.loads((self.root / refresh.SNAPSHOT).read_text())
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
            "is not in": lambda: source.pack("HD2020.zip", "hd2020.csv", source.csv([{"UNITID": "1"} | fixtures.PLACE])),
            "does not pin the committed snapshot": lambda: (self.root / refresh.SNAPSHOT).write_text("{}"),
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

    def test_code_changes_cannot_pass_as_source_changes(self):
        def altered(*args, **options):
            data = preview.build(*args, **options)
            data["duke"]["years"][0]["items"]["F2B02"]["value"] += 1
            return data

        with mock.patch.object(refresh, "build", altered):
            self.assert_blocked("does not rebuild")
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
            with self.subTest(message), mock.patch.object(refresh.time, "sleep"):
                self.assert_blocked(message, extra=["--fetch"], source=self.top / f"fetched{n}", opener=opener)
        self.source.add(2021)
        page = Opener(self.source.root, listed=2021, F2021_F2=b"<html>Not found</html>")
        self.assert_blocked("F2021_F2.zip is not a readable ZIP", extra=["--fetch"], source=self.top / "page", opener=page)
        self.assertTrue(page.urls[-1].endswith("/F2021_F2.zip"))
        self.assert_blocked("needs an empty folder", extra=["--fetch"], opener=page)
        request = mock.Mock(full_url="https://nces.ed.gov/a.zip")
        with self.assertRaises(f2.SourceError):
            refresh.SameHost().redirect_request(request, None, 302, "", {}, "https://example.org/a.zip")

    def test_report_cannot_carry_markup(self):
        text = "\n".join(refresh.table(["A"], [["@team <b> [x](y) | `z`\n# h"]]))
        self.assertNotRegex(text, r"@team|(?<!\\)[<\[`#]")


class CommittedFiles(unittest.TestCase):
    def test_pins_index_snapshot_and_readers_agree(self):
        pins = f2.load_digests(f2.DEFAULT_DIGESTS)
        years = preview.pinned_years(pins)
        self.assertGreaterEqual(years[-1], 2024)
        self.assertEqual([*preview.CPI], [f"{fy}-{month:02}" for fy in years for month in range(5, 10)])
        content = (refresh.ROOT / refresh.SNAPSHOT).read_bytes()
        for name, constant in refresh.READERS.items():
            self.assertIn(f'{constant} = "{hashlib.sha256(content).hexdigest()}";', (refresh.ROOT / name).read_text())
        for school in json.loads(content).values():
            for fy, year in refresh.by_year(school).items():
                sources = (year["source"], year["source"]["flags"], year["source"]["directory"])
                self.assertEqual({s["sha256"] for s in sources} | {s["dictionarySha256"] for s in sources},
                                 {pins[name] for name in preview.source_files([fy])})


if __name__ == "__main__":
    unittest.main()
