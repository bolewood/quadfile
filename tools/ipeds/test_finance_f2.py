from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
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


def row(changes=None, item_flags=None):
    values = {"UNITID": UNITID}
    for code in f2.TITLES:
        values[f"X{code}"] = (item_flags or {}).get(code, "R")
        values[code] = str((changes or {}).get(code, AMOUNTS.get(code, 0)))
    return values


def table(name, values):
    return f2.Table(f"{name}.zip", "0" * 64, f"{name}.csv", "0" * 64, frozenset(values), {UNITID: f2.Record(2, values)})


def year(changes=None, item_flags=None, fy=2023, place=None, **flags):
    return f2.build_year(
        f2.Release(
            fy, table("F", row(changes, item_flags)), table("FLAGS", FLAGS | flags),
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

    def csv(self, values):
        return ("\ufeff" + ",".join(values) + " \n" + ",".join(f'"{value}"' for value in values.values()) + "\n").encode()

    def workbook(self, titles=f2.TITLES):
        book = Workbook()
        sheets = {
            "Introduction": [["About"], ["(Provisional release)"], ["Filename", "F2223_F2"]],
            "varlist": [["varname", "varTitle"], *titles.items()],
            "imputation values": [["CodeValue", "ValueLabel"], *f2.FLAG_LABELS.items()],
        }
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


@unittest.skipUnless(os.environ.get("IPEDS_FINANCE_SOURCE_DIR"), "set IPEDS_FINANCE_SOURCE_DIR to the pinned NCES ZIPs")
class PublishedControls(unittest.TestCase):
    """PRD 056 historical fixtures, read from the pinned NCES files."""

    @classmethod
    def setUpClass(cls):
        digests = f2.load_digests(f2.DEFAULT_DIGESTS)
        source = Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"])
        cls.releases = [f2.load_release(source, digests, fy) for fy in (2022, 2023)]

    def school(self, unitid):
        finance = f2.build_finance(self.releases, unitid)
        f2.validate_finance(finance)
        return finance

    def test_reviewed_twenty_school_build(self):
        from tools.ipeds.finance_preview import build

        data = build(Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"]))
        self.assertEqual(len(data), 20)
        self.assertEqual(len({school["unitid"] for school in data.values()}), 20)
        for slug, school in data.items():
            self.assertEqual([year["fy"] for year in school["years"]], [2022, 2023])
            for year in school["years"]:
                with self.subTest(slug=slug, fy=year["fy"]):
                    self.assertFalse(year["reasons"])
                    self.assertTrue(year["end"].endswith("-08" if slug == "stanford" else "-06"))
                    self.assertEqual(year["source"]["status"], "Final release, December 2024"
                                     if year["fy"] == 2022 else "Provisional release, January 2026")
                    for group in ("byBand", "broader"):
                        for result in year["peers"][group].values():
                            self.assertEqual(result["count"] + sum(result["excluded"].values()),
                                             1782 if year["fy"] == 2022 else 1766)
                            self.assertEqual(result["count"], sum(result["ends"].values()))
                            self.assertEqual(result["median"] is None, result["count"] < 20)
        revised = data["santa-clara-university"]["years"][1]
        self.assertEqual(revised["source"]["member"], "f2223_f2_rv.csv")
        for code, value in (("F2E051", 79_695_000), ("F2E121", 0)):
            self.assertEqual((revised["items"][code]["value"], revised["items"][code]["flag"]), (value, "R"))
        august = data["stanford"]["years"][1]
        self.assertEqual(august["peers"]["byBand"]["investmentReturn"]["count"], 2)
        self.assertEqual(august["peers"]["broader"]["investmentReturn"]["ends"], {"2023-08": 25})
        self.assertEqual((august["power"]["cpiStart"], august["power"]["cpiEnd"]), (296.171, 307.026))
        power = data["georgetown"]["years"][1]["power"]
        self.assertAlmostEqual(power["nominal"], 0.02770595433)
        self.assertAlmostEqual(power["real"], -0.00192855984)
        self.assertLess(data["pomona-college"]["years"][0]["included"]["revenue"], 0)
        self.assertLess(data["duke"]["years"][1]["items"]["F2D10"]["value"], 0)
        self.assertLess(data["washington-university-in-st-louis"]["years"][1]["excluded"]["difference"], 0)

    def test_snapshot_hold_reaches_filing_transition_and_peer_pool(self):
        from tools.ipeds.finance_preview import build

        path = Path(os.environ["IPEDS_FINANCE_SOURCE_DIR"])
        with self.assertRaises(f2.SourceError):
            build(path, withdrawals={"wrong version": {}})
        key = self.releases[1].finance.sha256
        base = build(path)
        data = build(path, withdrawals={key: {"131496": {"F2H01": "Under review"}}})
        held = data["georgetown"]["years"][1]
        self.assertNotIn("power", held)
        self.assertNotIn("peers", held)
        self.assertFalse(held["items"]["F2H01"]["raw"])
        self.assertEqual(held["included"], base["georgetown"]["years"][1]["included"])
        for group in ("byBand", "broader"):
            for metric in ("investmentReturn", "distribution"):
                def count(rows):
                    return rows["duke"]["years"][1]["peers"][group][metric]["count"]
                self.assertEqual(count(data), count(base) - 1)

    def test_georgetown_reverses_in_both_directions(self):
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
        for unitid, loss in (("150455", -25_272_402), ("156295", -151_756_041), ("204501", -71_161_629), ("218238", -373_474)):
            result = self.school(unitid)["years"][0]
            self.assertEqual(flows(result["included"], "right")["Investment return (revenue reduction)"], loss)
            self.assertIsNotNone(result["excluded"])
            if unitid == "156295":
                self.assertLess(result["included"]["revenue"], 0)

    def test_fy2023_controls(self):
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
