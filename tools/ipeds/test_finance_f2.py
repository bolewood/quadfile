from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
import re
import tempfile
import unittest
import zipfile
from pathlib import Path

from openpyxl import Workbook

from tools.ipeds import finance_f2 as f2

UNITID = "100001"
# A balanced June filer: revenue 100, expenses 90, net assets 500 to 510.
AMOUNTS = {
    "F2A02": 710, "F2A03": 200, "F2A03A": 50, "F2A04": 210, "F2A05": 300, "F2A06": 510,
    "F2B01": 100, "F2B02": 90, "F2B03": 0, "F2B04": 10, "F2B05": 500, "F2B06": 0, "F2B07": 510,
    "F2D01": 60, "F2D05": 10, "F2D08": 10, "F2D10": 15, "F2D15": 5, "F2D16": 100,
    "F2E011": 50, "F2E021": 10, "F2E061": 20, "F2E121": 10, "F2E131": 90, "F2E136": 4,
    "F2H01": 1000, "F2H02": 1030, "F2H03A": 20, "F2H03B": 50, "F2H03C": -45, "F2H03D": 5,
}
FLAGS = {
    "FORM_F": "2", "PRCH_F": "-2", "PRCHTP_F": "-2", "IDX_F": "-2", "PCF_F": ".",
    "STAT_F": "1", "FYBEG": "072022", "FYEND": "062023",
}
PLACE = {"INSTNM": "Test College", "STABBR": "OH", "F1SYSTYP": "2", "CONTROL": "2", "ICLEVEL": "1", "UGOFFER": "1", "DEGGRANT": "1"}


def row(changes=None, item_flags=None, fy=2023):
    values = {"UNITID": UNITID}
    for code in f2.TITLES:
        if code in f2.UNSUPPORTED.get(fy, ()):
            continue
        values[f"X{code}"] = (item_flags or {}).get(code, "R")
        values[code] = str((changes or {}).get(code, AMOUNTS.get(code, 0)))
    return values


def table(name, values):
    return f2.Table(f"{name}.zip", "0" * 64, f"{name}.csv", "0" * 64, frozenset(values), {UNITID: f2.Record(2, values)})


def year(changes=None, item_flags=None, fy=2023, place=None, **flags):
    return f2.build_year(
        f2.Release(
            fy, table("F", row(changes, item_flags, fy)), table("FLAGS", FLAGS | flags),
            table("HD", PLACE | (place or {})), "D.zip", "0" * 64, "Provisional release",
        ),
        UNITID,
    )


def flows(mode, side):
    return {flow["label"]: flow["value"] for flow in mode[side]}


class SignedFlows(unittest.TestCase):
    def test_toggle_removes_only_investment_return(self):
        result = year()
        self.assertEqual(result["reasons"], {})
        self.assertEqual((result["included"]["revenue"], result["included"]["difference"]), (100, 10))
        self.assertEqual((result["excluded"]["revenue"], result["excluded"]["difference"]), (85, -5))
        self.assertEqual(result["included"]["expenses"], result["excluded"]["expenses"])
        self.assertEqual(flows(result["excluded"], "left")["Difference: expenses above revenue"], -5)

    def test_loss_and_negative_total_revenue(self):
        result = year({"F2D10": -200, "F2D16": -115, "F2B01": -115, "F2B04": -205, "F2B05": 715})
        mode = result["included"]
        self.assertEqual(result["reasons"], {})
        self.assertEqual((mode["revenue"], mode["difference"], mode["width"]), (-115, -205, 290))
        self.assertEqual(flows(mode, "right")["Investment return (revenue reduction)"], -200)
        self.assertNotIn("Investment return", flows(mode, "left"))

    def test_opposite_signs_split_before_grouping(self):
        result = year({"F2E021": 30, "F2E031": -20, "F2D05": 25, "F2D03": -15})
        mode = result["included"]
        self.assertEqual(flows(mode, "right")["Research and public service"], 30)
        self.assertEqual(flows(mode, "left")["Research and public service (expense credit)"], -20)
        self.assertEqual(flows(mode, "left")["Government support"], 25)
        self.assertEqual(flows(mode, "right")["Government support (revenue reduction)"], -15)
        self.assertEqual(mode["width"], 135)

    def test_all_zero_amounts_hold_the_drawing(self):
        result = year(dict.fromkeys(f2.EXHIBITS["diagram"], 0))
        self.assertIsNone(result["included"])
        self.assertIn("diagram", result["reasons"])


class ItemRules(unittest.TestCase):
    def test_flags(self):
        for flag, raw, value in (
            ("R", "0", 0), ("R", "-7", -7), ("Z", "0", 0), ("Z", "3", None), ("Z", "", None), ("R", "", None),
            ("R", ".", None), ("R", "1.5", None), ("G", "3", None), ("", "3", None), ("Q", "3", None),
            *((flag, "3", None) for flag in "ABCDHJKLNP"),
        ):
            with self.subTest(flag=flag, raw=raw):
                item = f2.read_item({"F2D05": raw, "XF2D05": flag}, "F2D05")
                self.assertEqual((item["value"], item["raw"], item["flag"]), (value, raw, flag))
                self.assertEqual("reason" in item, value is None)

    def test_generated_line_needs_a_formula_that_holds(self):
        self.assertTrue(year(item_flags={"F2H03D": "G"})["endowment"])
        self.assertIsNone(year({"F2H03D": 6}, {"F2H03D": "G"})["items"]["F2H03D"]["value"])
        self.assertIsNone(year(item_flags={"F2H03D": "G", "F2H03A": "P"})["items"]["F2H03D"]["value"])
        self.assertIn("residual", year()["items"]["F2H03D"]["label"])


class Independence(unittest.TestCase):
    def test_each_bad_input_holds_only_its_exhibits(self):
        for changes, item_flags, held in (
            ({"F2D05": ""}, {}, {"diagram"}),
            ({"F2D05": 11}, {}, {"diagram"}),
            ({"F2A04": 211}, {}, {"position"}),
            ({}, {"F2A05": "P"}, {"position"}),
            ({"F2B05": 499}, {}, {"bridge"}),
            ({"F2A06": 511}, {}, {"position", "bridge"}),
            ({"F2B01": 101, "F2B03": -1}, {}, {"bridge"}),
            ({"F2H03A": 21}, {}, {"endowment"}),
            (dict.fromkeys(f2.EXHIBITS["endowment"], ""), dict.fromkeys(f2.EXHIBITS["endowment"], "A"), {"endowment"}),
            ({}, {"F2A03A": "P", "F2E136": "P"}, set()),
        ):
            with self.subTest(changes=changes, item_flags=item_flags):
                result = year(changes, item_flags)
                self.assertEqual(set(result["reasons"]), held)
                f2.validate_finance({"name": "x", "years": [result]})

    def test_scope_withholds_amounts_as_well_as_exhibits(self):
        every = set(f2.EXHIBITS)
        for changes, status, held in (
            ({"PRCH_F": "1"}, "parent", every),
            ({"PRCH_F": "2", "IDX_F": "100002"}, "child", every),
            ({"PRCH_F": "3", "IDX_F": "100002"}, "partial child", every - {"diagram"}),
            ({"PRCH_F": "5"}, "unresolved", every),
            ({"PRCHTP_F": "2"}, "unresolved", every),
            ({"PCF_F": "1.00"}, "unresolved", every),
            ({"FORM_F": "3"}, "unresolved", every),
            ({"STAT_F": "2"}, "unresolved", every),
            ({"place": {"F1SYSTYP": "1"}}, "standalone", every),
            ({"place": {"F1SYSTYP": "-1"}}, "standalone", every),
            ({"place": {"CONTROL": "1"}}, "unresolved", every),
            ({"FYEND": "-1    "}, "standalone", every),
            ({"FYBEG": "072021", "FYEND": "062022"}, "standalone", every),
        ):
            with self.subTest(changes=changes):
                result = year(**changes)
                self.assertEqual((result["reporter"]["status"], set(result["reasons"])), (status, held))
                self.assertIsNone(result["items"]["F2H02"]["value"])
                self.assertEqual(result["items"]["F2H02"]["raw"], "1030")
                self.assertIsNone(result["ratios"]["distribution"]["value"])

    def test_withdrawal_rebuilds_only_dependent_exhibits(self):
        filing = f2.Release(2023, table("F", row()), table("FLAGS", FLAGS), table("HD", PLACE),
                            "D.zip", "0" * 64, "Provisional release")
        baseline = f2.build_year(filing, UNITID)
        held = f2.build_year(filing, UNITID, withdrawn={"F2E051": "Under review"})
        self.assertEqual(set(held["reasons"]), {"diagram"})
        self.assertIsNone(held["included"])
        self.assertIsNone(held["excluded"])
        self.assertEqual(held["items"]["F2E051"]["raw"], "")
        self.assertEqual(held["items"]["F2E131"], baseline["items"]["F2E131"])
        self.assertEqual(held["ratios"], baseline["ratios"])
        self.assertEqual(f2.build_year(filing, UNITID), baseline)
        for invalid in ({"F2D10": ""}, {"unknown": "Review"}):
            with self.assertRaises(f2.SourceError):
                f2.build_year(filing, UNITID, withdrawn=invalid)

    def test_withdrawal_cannot_release_a_figure_held_for_disagreement(self):
        for changes, code, exhibit in (
            ({"F2B01": 101, "F2B03": -1}, "F2D16", "bridge"),
            ({"F2H03D": 6}, "F2H02", "endowment"),
        ):
            with self.subTest(code=code):
                filing = f2.Release(2023, table("F", row(changes)), table("FLAGS", FLAGS), table("HD", PLACE),
                                    "D.zip", "0" * 64, "Provisional release")
                held = f2.build_year(filing, UNITID, withdrawn={code: "Under review"})
                self.assertIn(exhibit, held["reasons"])
                self.assertFalse(held[exhibit])
                if exhibit == "endowment":
                    self.assertEqual({ratio["value"] for ratio in held["ratios"].values()}, {None})
                f2.validate_finance({"name": "x", "years": [held]})

    def test_uncollected_components_are_neither_blank_nor_zero(self):
        period = {"FYBEG": "072018", "FYEND": "062019"}
        result = year(fy=2019, **period)
        self.assertEqual(set(result["reasons"]), {"endowment"})
        self.assertIn("Not collected on the FY2019 form", result["reasons"]["endowment"])
        self.assertEqual((result["items"]["F2H01"]["value"], result["items"]["F2H02"]["value"]), (1000, 1030))
        for code in f2.UNSUPPORTED[2019]:
            item = result["items"][code]
            self.assertEqual((item["value"], item["raw"], item["flag"], item["unsupported"]), (None, "", "", True))
        self.assertTrue(all("Not collected" in ratio["reason"] for ratio in result["ratios"].values()))
        f2.validate_finance({"name": "x", "years": [result]})
        # A blank in a year that did ask stays an ordinary hold.
        self.assertNotIn("unsupported", year({"F2H03A": ""})["items"]["F2H03A"])
        parent = year(fy=2019, PRCH_F="1", **period)
        self.assertIn("Not collected", parent["items"]["F2H03A"]["reason"])
        self.assertIn("other campuses", parent["items"]["F2H02"]["reason"])
        filing = f2.Release(2019, table("F", row(fy=2019)), table("FLAGS", FLAGS | period), table("HD", PLACE),
                            "D.zip", "0" * 64, "Final release")
        with self.assertRaises(f2.SourceError):
            f2.build_year(filing, UNITID, withdrawn={"F2H03A": "Under review"})

    def test_ratios_have_their_own_eligibility(self):
        positive = year({"F2H03C": 45, "F2H03D": -85})
        self.assertFalse(positive["endowment"])
        self.assertIsNone(positive["ratios"]["distribution"]["value"])
        self.assertEqual(positive["ratios"]["investmentReturn"]["value"], 0.05)
        self.assertEqual(positive["items"]["F2H02"]["value"], 1030)
        residual_held = year(item_flags={"F2H03D": "P"})
        self.assertFalse(residual_held["endowment"])
        self.assertEqual(residual_held["ratios"]["distribution"]["value"], 0.045)
        empty = year({"F2H01": 0, "F2H03D": 1005})
        self.assertTrue(empty["endowment"])
        self.assertIsNone(empty["ratios"]["investmentReturn"]["value"])


class EndowmentSeries(unittest.TestCase):
    def test_growth_requires_an_exact_continuous_series(self):
        before = {"fy": 2022, "FYBEG": "072021", "FYEND": "062022"}
        previous = year({"F2H02": 1000, "F2H03D": -25}, **before)
        self.assertEqual(f2.endowment_transition(previous, year())["status"], "continuous")
        self.assertAlmostEqual(f2.endowment_transition(previous, year())["growth"], 0.03)
        broken = f2.endowment_transition(year({"F2H02": 1001, "F2H03D": -24}, **before), year())
        self.assertEqual((broken["status"], broken["gap"], broken["growth"]), ("break", -1, None))
        self.assertEqual((broken["previousClose"], broken["opening"]), (1001, 1000))
        for current in (year(FYBEG="082022"), year(item_flags={"F2H01": "P"}), year(PRCH_F="1")):
            self.assertEqual(f2.endowment_transition(previous, current)["status"], "unavailable")


class SourceFiles(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.digests = {}
        self.pack("F2223_F2.zip", {"f2223_f2.csv": self.csv(row())})
        self.pack("FLAGS2023.zip", {"Flags2023.csv": self.csv({"UNITID": UNITID} | FLAGS)})
        self.pack("HD2023.zip", {"HD2023.csv": self.csv({"UNITID": UNITID} | PLACE)})
        self.pack("F2223_F2_Dict.zip", {"f2223_f2.xlsx": self.workbook()})
        self.pack("FLAGS2023_Dict.zip", {"flags2023.xlsx": self.codebook("FLAGS")})
        self.pack("HD2023_Dict.zip", {"hd2023.xlsx": self.codebook("HD")})

    def csv(self, values):
        return ("\ufeff" + ",".join(values) + " \n" + ",".join(f'"{value}"' for value in values.values()) + "\n").encode()

    def codebook(self, family, fy=2023, **changes):
        rows = [[name, code, changes.get(name, label)] for (name, code), label in f2.CODES[family].items()]
        return self.save({
            "Introduction": [["Filename", f"{family}{fy}"]],
            "frequencies": [["varname", "codevalue", "valuelabel"], *rows],
        })

    def workbook(self, titles=f2.TITLES):
        return self.save({
            "Introduction": [["About"], ["(Provisional release)"], ["Filename", "F2223_F2"]],
            "varlist": [["varname", "varTitle"], *titles.items()],
            "imputation values": [["CodeValue", "ValueLabel"], *f2.FLAG_LABELS.items()],
        })

    def save(self, sheets):
        book = Workbook()
        for name, rows in sheets.items():
            sheet = book.create_sheet(name)
            for values in rows:
                sheet.append(list(values))
        stream = io.BytesIO()
        book.save(stream)
        return stream.getvalue()

    def pack(self, name, members):
        with zipfile.ZipFile(self.root / name, "w") as archive:
            for member, content in members.items():
                archive.writestr(member, content)
        self.digests[name] = hashlib.sha256((self.root / name).read_bytes()).hexdigest()

    def run_cli(self):
        pins = self.root / "pins"
        pins.write_text("".join(f"{digest}  {name}\n" for name, digest in self.digests.items()))
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors), contextlib.redirect_stdout(io.StringIO()):
            code = f2.main([
                "--source-dir", str(self.root), "--sha256", str(pins), "--unitid", UNITID,
                "--years", "2023", "--out", str(self.root / "out.json"),
            ])
        return code, errors.getvalue()

    def test_output_is_reproducible_and_carries_provenance(self):
        self.assertEqual(self.run_cli(), (0, ""))
        first = (self.root / "out.json").read_bytes()
        self.run_cli()
        self.assertEqual((self.root / "out.json").read_bytes(), first)
        source = json.loads(first)["years"][0]["source"]
        self.assertEqual((source["record"], source["status"]), (2, "Provisional release"))
        self.assertEqual(source["sha256"], self.digests["F2223_F2.zip"])

    def test_revised_member_is_preferred(self):
        self.pack("F2223_F2.zip", {"f2223_f2.csv": self.csv(row()), "f2223_f2_rv.csv": self.csv(row({"F2A03A": 51}))})
        self.assertEqual(self.run_cli()[0], 0)
        result = json.loads((self.root / "out.json").read_text())["years"][0]
        self.assertEqual(result["items"]["F2A03A"]["value"], 51)
        # This dictionary labels only the first file, so the revision stays unverified.
        self.assertEqual(result["source"]["status"], "Revised CSV, release status unverified")

    def test_untrusted_sources_fail_without_replacing_output(self):
        header = self.csv(row()).decode()
        cases = {
            "pinned digest": lambda: self.digests.update({"HD2023.zip": "0" * 64}),
            "missing": lambda: (self.root / "FLAGS2023.zip").unlink(),
            "repeats UNITID": lambda: self.pack("F2223_F2.zip", {"f2223_f2.csv": (header + header.split("\n")[1] + "\n").encode()}),
            "columns": lambda: self.pack("F2223_F2.zip", {"f2223_f2.csv": header.replace('"710",', "").encode()}),
            "is empty": lambda: self.pack("F2223_F2.zip", {"f2223_f2.csv": header.split("\n")[0].encode()}),
            "codes need review for STAT_F 1": lambda: self.pack(
                "FLAGS2023_Dict.zip", {"flags2023.xlsx": self.codebook("FLAGS", STAT_F="Other")}
            ),
            "FLAGS2023_Dict.zip does not describe FLAGS2023": lambda: self.pack(
                "FLAGS2023_Dict.zip", {"flags2023.xlsx": self.codebook("FLAGS", 2022)}
            ),
            "HD2023_Dict.zip does not describe HD2023": lambda: self.pack(
                "HD2023_Dict.zip", {"hd2023.xlsx": self.codebook("HD", 2022)}
            ),
            "titles need review": lambda: self.pack(
                "F2223_F2_Dict.zip", {"f2223_f2.xlsx": self.workbook(f2.TITLES | {"F2H03C": "Other"})}
            ),
        }
        for message, damage in cases.items():
            with self.subTest(message):
                self.setUp()
                (self.root / "out.json").write_text("previous")
                damage()
                code, errors = self.run_cli()
                self.assertEqual(code, 1)
                self.assertIn(message, errors)
                self.assertEqual((self.root / "out.json").read_text(), "previous")

    def test_release_status_follows_the_dictionary(self):
        final = [
            ["About"], ["(Final/revised release)"], ["Filename", "F2122_F2"], ["Provisional release:", "January 2024"],
            ["Filename", "F2122_F2_RV"], ["Final release:", "December 2024"],
        ]
        self.assertEqual(f2.release_status(final, "f2122_f2_rv.csv"), "Final release, December 2024")
        self.assertEqual(f2.release_status(final, "f2122_f2.csv"), "Provisional release, January 2024")
        final[-1] = ["Final/revised release:", "December 2023"]
        self.assertEqual(f2.release_status(final, "f2122_f2_rv.csv"), "Final release, December 2023")
        self.assertIn("unverified", f2.release_status(final, "f2021_f2_rv.csv"))
        self.assertIn("unverified", f2.release_status([], "f2122_f2_rv.csv"))
        self.assertIsNone(f2.status_conflict(final, "Final release, December 2023"))
        self.assertIn("'Final/revised release'", f2.status_conflict(final, "Provisional release, January 2026"))
        self.assertIsNone(f2.status_conflict([], "Published CSV, release status unverified"))

    def test_dictionary_must_agree_on_uncollected_lines(self):
        absent = f2.UNSUPPORTED[2019]
        sheets = {
            "varlist": [["varname", "vartitle"], *map(list, f2.TITLES.items())],
            "imputation values": [list(pair) for pair in f2.FLAG_LABELS.items()],
        }
        f2.check_dictionary(sheets)
        with self.assertRaises(f2.SourceError):
            f2.check_dictionary(sheets, absent)
        sheets["varlist"] = [line for line in sheets["varlist"] if line[0] not in absent]
        f2.check_dictionary(sheets, absent)
        with self.assertRaises(f2.SourceError):
            f2.check_dictionary(sheets)


class ReleasedFiles(unittest.TestCase):
    """The committed roster and the release step. No source files needed."""

    def test_roster_matches_the_school_directory(self):
        from tools.ipeds import finance_preview as preview

        text = (Path(__file__).resolve().parents[1] / "finder" / "schools.yaml").read_text(encoding="utf-8")
        listed = dict(re.findall(r"^- id: (\S+)\n(?:  .*\n)*?  ipeds_id: '(\d{6})'", text, re.MULTILINE))
        self.assertEqual({slug: listed.get(slug) for slug in preview.SCHOOLS}, preview.SCHOOLS)
        self.assertEqual(len(set(preview.SCHOOLS.values())), 169)
        for slug, unitid in preview.SCHOOLS.items():
            filing = json.loads((preview.RELEASED / f"{slug}.json").read_text(encoding="utf-8"))
            self.assertEqual(filing["unitid"], unitid, slug)

    def test_release_needs_the_reviewed_draft_and_never_changes_it(self):
        from tools.ipeds import finance_preview as preview

        with tempfile.TemporaryDirectory() as folder:
            draft, released, manifest = (Path(folder) / name for name in ("draft", "released", "digests.ts"))
            paths = {"draft": draft, "released": released, "manifest": manifest}

            def refused(rows, message):
                before = (preview.digests(draft), preview.digests(released), manifest.exists() and manifest.read_text())
                for _ in range(2):  # an identical retry must not approve itself
                    with self.assertRaisesRegex(f2.SourceError, message):
                        preview.release(rows, **paths)
                    after = (preview.digests(draft), preview.digests(released), manifest.exists() and manifest.read_text())
                    self.assertEqual(after, before)

            refused({}, "Empty release")
            refused({"alpha": 1, "beta": 2}, "differs from the draft")
            self.assertFalse(draft.exists() or released.exists())
            preview.write_draft({"alpha": 1, "beta": 2}, draft)
            preview.release({"alpha": 1, "beta": 2}, **paths)
            refused({"alpha": 3}, "differs from the draft")
            preview.write_draft({"alpha": 3}, draft)
            # A file nobody listed stops the release and stays where it is.
            for name in ("notes.txt", "gamma.json"):
                (released / name).write_text("keep")
                refused({"alpha": 3}, f"Unexpected files.*{name}")
                self.assertEqual((released / name).read_text(), "keep")
                (released / name).unlink()
            # A withdrawn school leaves both the folder and the digests.
            preview.release({"alpha": 3}, **paths)
            self.assertEqual([path.name for path in released.iterdir()], ["alpha.json"])
            self.assertIn(f'"alpha": "{preview.digests(released)["alpha"]}",\n}};', manifest.read_text())
            self.assertNotIn("beta", manifest.read_text())
            self.assertNotIn("linfield", manifest.read_text())

    def test_page_reasons_come_from_the_reviewed_omissions(self):
        from tools.ipeds import finance_preview as preview

        text = preview.MANIFEST.read_text(encoding="utf-8").split("FINANCE_OUT_OF_SCOPE", 1)[1]
        listed = {slug: set(json.loads(years)) for slug, years in re.findall(r'"([a-z0-9-]+)": (\[.*?\])', text)}
        self.assertEqual(listed, {slug: set(years) for slug, years in preview.OUT_OF_SCOPE.items()})


@unittest.skipUnless(os.environ.get("IPEDS_FINANCE_SOURCE_DIR"), "set IPEDS_FINANCE_SOURCE_DIR to the pinned NCES ZIPs")
class PublishedControls(unittest.TestCase):
    """PRD 056 historical fixtures, read from the pinned NCES files.

    Exact figures hold for the reviewed files only. After a refresh replaces a
    year's files, its fixtures skip by name until someone reviews them again.
    """

    # SHA-256 over a year's six pinned digests, in source_files order.
    REVIEWED = {
        2019: "42b5b7cbb1c3e73e1435145d9e2a7cc04012e58346d775373060ea287788e85b",
        2020: "bdb3f680646b32143d70f7cbbf3a5e5c10d52088d715f557c50231931378f326",
        2021: "ce0875bf4c7e14eb285f99e48d96a13ca62aa959cce7b67f8eba994786947977",
        2022: "1ba536399c7da7328af8e789ac6d4f0a418abb653a21362de3c52a9a881ab42e",
        2023: "ea9eeed3d23fbd8d2267900eaa1204d6b057ff7c7a8e5bbd53d4b4b099cb3542",
        2024: "12c7389c3b2137020322bad9f5a73b36d9540f2cf8b14bb80332070409a8f61f",
    }

    def need(self, *years):
        replaced = [fy for fy in years if fy not in self.reviewed]
        if replaced:
            self.skipTest(f"Source files replaced for {replaced}. Review these exact figures again")

    @classmethod
    def setUpClass(cls):
        from tools.ipeds.finance_preview import pinned_years, source_files

        digests = f2.load_digests(f2.DEFAULT_DIGESTS)
        source = Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"])
        cls.years = pinned_years(digests)
        cls.reviewed = {
            fy for fy, digest in cls.REVIEWED.items()
            if hashlib.sha256("".join(digests[name] for name in source_files([fy])).encode()).hexdigest() == digest
        }
        cls.releases = [f2.load_release(source, digests, fy) for fy in (2022, 2023)]

    def school(self, unitid):
        finance = f2.build_finance(self.releases, unitid)
        f2.validate_finance(finance)
        return finance

    # Fiscal year: member read, its digest, release status and number of F2 filers.
    MEMBERS = {
        2019: ("f1819_f2_rv.csv", "5735317d0fc9358c3fbc21af32f480d091f01c7ca13a9601599dfb9b8bd84f38",
               "Final release, November 2021", 1_836),
        2020: ("f1920_f2_rv.csv", "fa202c6d33085b43a83a90f6a17625be3c97449d253b133e7ad37f423bf31ba5",
               "Final release, November 2022", 1_819),
        2021: ("f2021_f2_rv.csv", "32da4bbc4d70cf0ad46e4c673c6d4864a0e48edfbc5a3086929e3a80db686626",
               "Final release, December 2023", 1_805),
        2022: ("f2122_f2_rv.csv", "3b586ef310972ab58dc22708f2fa7ae94bbdabfd21e41882481a1268aa25add4",
               "Final release, December 2024", 1_782),
        2023: ("f2223_f2_rv.csv", "9cfc6a0fe1473547f338cc160442020d45ddba69875c0a589f2a4938ff771bf7",
               "Provisional release, January 2026", 1_766),
        2024: ("f2324_f2.csv", "40a5cb8c79ad823f3e0d0e33017726e6e43e333216353795d376779bcd0caa97",
               "Provisional release", 1_750),
    }

    def test_committed_files_are_this_build(self):
        from tools.ipeds import finance_preview as preview

        data = preview.build(Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"]))
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(preview.write_schools(Path(folder), data), preview.digests(preview.RELEASED))

    def test_omitted_years_must_stay_out_of_scope(self):
        from unittest.mock import patch
        from tools.ipeds import finance_preview as preview

        path = Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"])
        for school, years in (("bates", {2019}), ("bates", {2018}), ("linfield-university", {2019, 2020})):
            omissions = {**preview.OUT_OF_SCOPE, school: {fy: preview.OUT_OF_SCOPE.get(school, {}).get(fy) for fy in years}}
            with patch.dict(preview.OUT_OF_SCOPE, omissions), self.assertRaisesRegex(f2.SourceError, school):
                preview.build(path)

    def test_reviewed_twenty_school_build(self):
        from tools.ipeds.finance_preview import WITHDRAWALS, build

        everyone = build(Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"]))
        self.assertEqual(len(everyone), 169)
        # The first pilot's 20 schools, unchanged by adding the others.
        data = dict(list(everyone.items())[:20])
        if not WITHDRAWALS and set(self.years) == self.reviewed:
            text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
            self.assertEqual(hashlib.sha256(text.encode()).hexdigest(),
                             "eae27bfbf90f0215a76771d4dd3b2233ac171c5ff7f833f951019245d8d23c2a")
        self.assertEqual(len(data), 20)
        self.assertEqual(len({school["unitid"] for school in data.values()}), 20)
        breaks = {}
        for slug, school in data.items():
            self.assertEqual([year["fy"] for year in school["years"]], list(self.years))
            for step in school["series"]["endowment"]:
                if {step["from"], step["to"]} <= self.reviewed and step["status"] != "continuous":
                    breaks[slug, step["to"]] = (step["status"], step["gap"], step["growth"])
            for year in school["years"]:
                fy, source = year["fy"], year["source"]
                if fy not in self.reviewed:
                    self.assertRegex(source["status"], "^(Provisional|Final) release")
                    continue
                with self.subTest(slug=slug, fy=fy):
                    member, digest, status, filers = self.MEMBERS[fy]
                    self.assertEqual((source["member"], source["memberSha256"], source["status"]), (member, digest, status))
                    self.assertEqual("statusNote" in source, fy == 2023)
                    for name, family in (("flags", "FLAGS"), ("directory", "HD")):
                        self.assertTrue(source[name]["dictionary"].endswith(f"/{family}{fy}_Dict.zip"))
                    self.assertTrue(year["end"].endswith("-08" if slug == "stanford" else "-06"))
                    self.assertEqual(set(year["reasons"]), {"endowment"} if fy == 2019 else set())
                    self.assertIsNotNone(year["items"]["F2H02"]["value"])
                    if fy - 1 in self.reviewed or fy == 2019:
                        self.assertEqual("power" in year, fy > 2019 and (slug, fy) not in breaks)
                    self.assertEqual("peers" in year, fy > 2019)
                    for group in ("byBand", "broader") if fy > 2019 else ():
                        for result in year["peers"][group].values():
                            self.assertEqual(result["count"] + sum(result["excluded"].values()), filers)
                            self.assertEqual(result["count"], sum(result["ends"].values()))
                            self.assertEqual(result["median"] is None, result["count"] < 20)
        self.assertEqual(breaks, {
            ("boston-university", 2020): ("break", -18_851_000, None),
            ("washington-university-in-st-louis", 2020): ("break", -121_558_000, None),
        } if {2019, 2020} <= self.reviewed else {})
        self.need(2022, 2023)
        revised = data["santa-clara-university"]["years"][4]
        for code, value in (("F2E051", 79_695_000), ("F2E121", 0)):
            self.assertEqual((revised["items"][code]["value"], revised["items"][code]["flag"]), (value, "R"))
        august = data["stanford"]["years"][4]
        self.assertEqual(august["peers"]["byBand"]["investmentReturn"]["count"], 2)
        self.assertEqual(august["peers"]["broader"]["investmentReturn"]["ends"], {"2023-08": 25})
        self.assertEqual((august["power"]["cpiStart"], august["power"]["cpiEnd"]), (296.171, 307.026))
        power = data["georgetown"]["years"][4]["power"]
        self.assertAlmostEqual(power["nominal"], 0.02770595433)
        self.assertAlmostEqual(power["real"], -0.00192855984)
        self.assertLess(data["pomona-college"]["years"][3]["included"]["revenue"], 0)
        self.assertLess(data["duke"]["years"][4]["items"]["F2D10"]["value"], 0)
        self.assertLess(data["washington-university-in-st-louis"]["years"][4]["excluded"]["difference"], 0)

    def test_cpi_matches_the_local_series(self):
        import csv
        from tools.ipeds.finance_preview import CPI

        path = Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"]) / "cpi.csv"
        if not path.exists():
            self.skipTest("cpi.csv is not in the source folder")
        with path.open(newline="") as stream:
            series = {row["observation_date"][:7]: row["CPIAUCNS"] for row in csv.DictReader(stream)}
        self.assertEqual(len(CPI), 5 * len(self.years))
        self.assertEqual(CPI, {month: float(series[month]) for month in CPI})

    def test_snapshot_hold_reaches_filing_transition_and_peer_pool(self):
        from tools.ipeds.finance_preview import build

        self.need(2021, 2022, 2023)
        path = Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"])
        with self.assertRaises(f2.SourceError):
            build(path, withdrawals={"wrong version": {}})
        key = self.releases[0].finance.sha256
        base = build(path)
        from unittest.mock import patch
        from tools.ipeds import finance_preview

        # The ordinary build and ad hoc previews both retain reviewed withdrawals.
        with patch.dict(finance_preview.WITHDRAWALS, {key: {"131496": {"F2H01": "Under review"}}}):
            self.assertIsNone(build(path)["georgetown"]["years"][3]["items"]["F2H01"]["value"])
            data = build(path, withdrawals={key: {"131496": {"F2H02": "Under review"}}})
        before, held, after = data["georgetown"]["years"][2:5]
        for name in ("power", "peers"):
            self.assertNotIn(name, held)
        self.assertNotIn("power", after)
        self.assertFalse(after["peers"]["bandChanged"])
        self.assertEqual(before, base["georgetown"]["years"][2])
        self.assertEqual(held["included"], base["georgetown"]["years"][3]["included"])
        self.assertEqual({ratio["value"] for ratio in held["ratios"].values()}, {None})
        # Neither withdrawn amount may survive anywhere in the school's record,
        # apart from the neighbouring filings' own copies.
        steps = data["georgetown"]["series"]["endowment"]
        self.assertEqual([(s["status"], s["gap"], s["growth"]) for s in steps[2:4]], [("unavailable", None, None)] * 2)
        self.assertEqual((steps[2]["opening"], steps[3]["previousClose"]), (None, None))
        for code in ("F2H01", "F2H02"):
            amount = str(base["georgetown"]["years"][3]["items"][code]["value"])
            self.assertNotIn(amount, json.dumps(held))
        for group in ("byBand", "broader"):
            for metric in ("investmentReturn", "distribution"):
                def count(rows, at=3):
                    return rows["duke"]["years"][at]["peers"][group][metric]["count"]
                self.assertEqual(count(data), count(base) - 1)
                self.assertEqual(count(data, 4), count(base, 4))

    def test_georgetown_reverses_in_both_directions(self):
        self.need(2022, 2023)
        years = self.school("131496")["years"]
        for year, (record, investment, included, excluded) in zip(years, (
            (185, -106_954_000, -34_570_000, 72_384_000),
            (184, 161_656_000, 67_363_000, -94_293_000),
        ), strict=True):
            self.assertEqual(year["source"]["record"], record)
            self.assertEqual(year["items"]["F2D10"]["value"], investment)
            self.assertEqual(year["included"]["difference"], included)
            self.assertEqual(year["excluded"]["difference"], excluded)
            self.assertEqual(year["included"]["expenses"], year["excluded"]["expenses"])
            self.assertNotEqual(year["items"]["F2H03B"]["value"], investment)

    def test_fy2022_losses_draw_as_reductions(self):
        self.need(2022)
        for unitid, loss in (("150455", -25_272_402), ("156295", -151_756_041), ("204501", -71_161_629), ("218238", -373_474)):
            result = self.school(unitid)["years"][0]
            self.assertEqual(flows(result["included"], "right")["Investment return (revenue reduction)"], loss)
            self.assertIsNotNone(result["excluded"])
            if unitid == "156295":
                self.assertLess(result["included"]["revenue"], 0)

    def test_fy2023_controls(self):
        self.need(2022, 2023)
        berea = self.school("156295")["years"][1]
        self.assertEqual((berea["included"]["revenue"], berea["included"]["expenses"]), (243_468_645, 132_668_241))
        self.assertEqual((berea["included"]["difference"], berea["excluded"]["difference"]), (110_800_404, -5_834_356))
        self.assertEqual(berea["items"]["F2H03C"]["value"], -72_212_957)
        earlham = self.school("150455")["years"][1]
        self.assertTrue(earlham["endowment"])
        self.assertEqual(round(earlham["ratios"]["distribution"]["value"], 3), 0.085)
        limestone = self.school("218238")["years"][1]
        self.assertTrue(limestone["bridge"])
        self.assertEqual(limestone["items"]["F2B04"]["value"], -14_772_276)
        self.assertEqual(limestone["items"]["F2H03D"]["value"], -3_173_192)
        self.assertEqual(round(limestone["ratios"]["distribution"]["value"], 3), 0.424)
        from tools.ipeds.finance_preview import purchasing_power

        oberlin = self.school("204501")
        step = oberlin["series"]["endowment"][0]
        self.assertIsNone(purchasing_power(*oberlin["years"], step))
        self.assertEqual((step["status"], step["gap"], step["growth"]), ("break", -61_647_070, None))


if __name__ == "__main__":
    unittest.main()
