"""Tests for Scorecard release validation (PRD 050, checks 1-5) run through the
loader's command line, on rows cut from the June 2026 files.

The fixtures have a few dozen rows, so these tests lower ``min_rows`` (the
command line cannot). ``test_default_minimum_rows`` covers the real floor.

Run from repo root:
    python -m unittest tools.scorecard.test_validate
"""

from __future__ import annotations

import contextlib
import csv
import datetime as dt
import hashlib
import io
import re
import sys
import tempfile
import unittest
import zipfile
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.scorecard import refresh_summary as loader  # noqa: E402
from tools.scorecard import validate  # noqa: E402
from tools.scorecard.columns import COLUMNS  # noqa: E402
from tools.scorecard.scorecard_fixtures import (  # noqa: E402
    CSV_NAME, FIXTURES, cohort_map, june_rows, write_csv, write_dictionary)

NET_PRICE = [v for c in COLUMNS if c.name.startswith(("avg_net", "net_price")) for v in c.variables]
EARNINGS = [c.variables[0] for c in COLUMNS if c.name.startswith("earnings")]


def scaled(rows, variables, factor=Decimal("1.1")):
    for row in rows:
        for v in variables:
            if not validate.is_null(row[v]):
                row[v] = str(int(Decimal(row[v]) * factor))
    return rows


def public_in(rows, states):
    return [r for r in rows if r["STABBR"] in states and r["CONTROL"] == "1"]


class LoaderCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)

    def previous_dir(self, rows=None, cohorts=None, released=dt.date(2026, 6, 10)):
        directory = self.tmp / "previous"
        directory.mkdir()
        write_csv(directory / CSV_NAME, rows or june_rows())
        write_dictionary(directory / "dictionary.xlsx", cohorts or cohort_map(), released)
        return directory

    def load(self, rows=None, cohorts=None, released=dt.date(2026, 6, 10),
             csv_name=CSV_NAME, release_date="2026-06-10", merged=FIXTURES,
             extra=(), min_rows=5):
        """Run a dry run; returns (exit code, stdout + stderr)."""
        path = write_csv(self.tmp / csv_name, rows or june_rows())
        dictionary = write_dictionary(self.tmp / "dictionary.xlsx", cohorts or cohort_map(), released)
        argv = ["--csv", str(path), "--dictionary", str(dictionary),
                "--release-date", release_date, "--merged-zip", str(merged),
                "--data-year", "2022-23", "--dry-run", *extra]
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = loader.main(argv, min_rows=min_rows)
        return code, out.getvalue()

    def assert_fails(self, expected, **kwargs):
        code, out = self.load(**kwargs)
        self.assertEqual(code, 1, out)
        self.assertRegex(out, expected)
        return out

    def assert_passes(self, **kwargs):
        code, out = self.load(**kwargs)
        self.assertEqual(code, 0, out)
        return out


class PositiveTests(LoaderCase):
    def test_june_inputs_pass_every_check(self):
        out = self.assert_passes()
        for n in range(1, 6):
            self.assertIn(f"check {n} PASS", out)

    def test_fixture_has_the_cases_that_matter(self):
        rows = {r["UNITID"]: r for r in june_rows()}
        self.assertLessEqual({"112686", "188003"}, set(rows))
        self.assertTrue(any(r["GRAD_DEBT_MDN"] == "PS" for r in rows.values()))
        self.assertTrue(public_in(rows.values(), ("AK", "HI")))
        out = self.assert_passes()
        self.assertRegex(out, r"roll-ups [1-9]\d* numeric, [1-9]\d* suppressed")
        self.assertRegex(out, r"[1-9]\d* missing values explained by a new OPEID")

    def test_zipped_inputs_with_a_differently_dated_folder(self):
        csv_zip = self.tmp / "Most-Recent-Cohorts-Institution_06102026.zip"
        with zipfile.ZipFile(csv_zip, "w") as z:
            z.write(FIXTURES / CSV_NAME, "Most-Recent-Cohorts-Institution.csv")
            z.writestr("__MACOSX/._Most-Recent-Cohorts-Institution.csv", "junk")
        raw_zip = self.tmp / "College_Scorecard_Raw_Data_06102026.zip"
        with zipfile.ZipFile(raw_zip, "w") as z:
            for path in FIXTURES.glob("MERGED*.csv"):
                z.write(path, f"College_Scorecard_Raw_Data_06032026/{path.name}")
        dictionary = write_dictionary(self.tmp / "d.xlsx", cohort_map())
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = loader.main(
                ["--csv", str(csv_zip), "--dictionary", str(dictionary), "--release-date",
                 "2026-06-10", "--merged-zip", str(raw_zip), "--data-year", "2022-23"],
                min_rows=5)
        self.assertEqual(code, 0)
        member = hashlib.sha256((FIXTURES / CSV_NAME).read_bytes()).hexdigest()
        zipped = hashlib.sha256(csv_zip.read_bytes()).hexdigest()
        self.assertNotEqual(member, zipped)
        printed = out.getvalue()
        self.assertIn(f"csv_zip_sha256 ({csv_zip.name}): {zipped}", printed)
        self.assertIn(f"csv_sha256 (the CSV inside it): {member}", printed)
        self.assertIn("merged_zip_sha256 (College_Scorecard_Raw_Data_06102026.zip): "
                      + hashlib.sha256(raw_zip.read_bytes()).hexdigest(), printed)


class Check1Tests(LoaderCase):
    def test_variable_missing_from_the_map(self):
        cohorts = cohort_map()
        del cohorts["MD_EARN_WNE_P10"]
        self.assert_fails("check 1: MD_EARN_WNE_P10: not in", cohorts=cohorts)

    def test_unparsed_phrase(self):
        cohorts = cohort_map()
        cohorts["RET_FT4"] = ("Students retained from fall 2023", "2024_25")
        self.assert_fails("check 1: RET_FT4: no parser", cohorts=cohorts)

    def test_na_text_over_values(self):
        cohorts = cohort_map()
        cohorts["CDR3"] = ("NA", "2024_25")
        self.assert_fails("check 1: CDR3: no parser for cohort map text 'NA'", cohorts=cohorts)

    def test_public_and_private_years_differ(self):
        cohorts = cohort_map()
        cohorts["NPT4_PRIV"] = ("AcadYr 2022-23, reported in IPEDS DCY2024-25", "2024_25")
        self.assert_fails("check 1: NPT4_PUB and NPT4_PRIV", cohorts=cohorts)

    def test_brackets_must_share_a_period(self):
        cohorts = cohort_map()
        for v in ("NPT43_PUB", "NPT43_PRIV"):
            cohorts[v] = ("AcadYr 2022-23, reported in IPEDS DCY2024-25", "2024_25")
        self.assert_fails("check 1: .*NPT43_PUB.*one period", cohorts=cohorts)


class Check2Tests(LoaderCase):
    November = dict(csv_name="Most-Recent-Cohorts-Institution_11022026.csv",
                    release_date="2026-11-02")

    def test_all_null_identity_field_is_blocked_even_with_valid_period(self):
        previous = self.previous_dir()
        rows = june_rows()
        for row in rows:
            row["HSI"] = "NA"
        self.assert_fails("check 2: hispanic_serving: lost", rows=rows,
                          extra=["--previous-release", str(previous)], **self.November)

    def test_designation_exception_rejects_different_files(self):
        previous = self.previous_dir()
        self.assert_fails("designation exception requires", **self.November,
                          extra=["--previous-release", str(previous),
                                 "--accept-november-2026-designation-loss"])

    def test_reviewed_unavailable_designations_never_borrow_a_year(self):
        cohorts = cohort_map()
        cohorts["PBI"] = cohorts["HSI"] = ("NA", "")
        dictionary = loader.read_dictionary(write_dictionary(
            self.tmp / "reviewed.xlsx", cohorts, dt.date(2026, 10, 15)))
        args = SimpleNamespace(accept_november_2026_designation_loss=True,
                               release_date=dt.date(2026, 11, 2), csv=None, dictionary=None)
        before = dict(june_rows()[0], PBI="0", HSI="1")
        after = dict(before, PBI="NA", HSI="NA")
        previous = validate.Previous(dt.date(2026, 6, 10),
                                     {str(i): before for i in range(5801)}, dictionary)
        rows = {i: after for i in previous.rows}
        with patch.object(validate, "csv_sha256", return_value=loader.NOVEMBER_2026_CSV_SHA256), \
                patch.object(loader, "sha256", return_value=loader.NOVEMBER_2026_DICTIONARY_SHA256), \
                contextlib.redirect_stdout(io.StringIO()):
            columns, failures = loader.review_coverage(args, rows, dictionary, previous)
            self.assertFalse(failures)
            periods, failures = validate.check1(dictionary, columns)
            self.assertFalse(failures)
            for name in ("predominantly_black", "hispanic_serving"):
                self.assertEqual(periods[name].period.kind, "unverified")
                self.assertEqual(periods[name].period.label, "")
                self.assertIsNone(loader.build_row(after, "2022-23", "2026-11-02")[name])
            rows["0"] = before
            with self.assertRaises(validate.InputError):
                loader.review_coverage(args, rows, dictionary, previous)

    def test_coverage_counts_false_split_sources_and_returning_schools(self):
        row = dict.fromkeys([v for c in COLUMNS for v in c.variables], "NA")
        before = {i: dict(row, HSI="0", NPT4_PUB="500") for i in ("A", "B", "C")}
        after = {"A": dict(row, NPT4_PRIV="500"), "B": before["B"], "D": before["C"]}
        self.assertEqual(validate.coverage_losses(after, before), {"hispanic_serving": (1, 2, 0)})

    def test_stale_dictionary_on_new_values(self):
        previous = self.previous_dir()
        rows = scaled(june_rows(), NET_PRICE + EARNINGS)
        out = self.assert_fails("check 2: NPT4_PUB: values changed", rows=rows,
                                extra=["--previous-release", str(previous)], **self.November)
        self.assertIn("check 2: MD_EARN_WNE_P10: values changed", out)
        self.assertIn("check 4: NPT4_PUB: ", out)
        self.assertIn("check 4: MD_EARN_WNE_P10: ", out)

    def test_restated_period_override(self):
        previous = self.previous_dir()
        rows = scaled(june_rows(), ["UGDS"], Decimal(2))
        extra = ["--previous-release", str(previous)]
        out = self.assert_fails("check 2: UGDS: values changed", rows=rows, extra=extra, **self.November)
        _, out = self.load(rows=rows, extra=[*extra, "--restated-period", "enrollment", "corrected"],
                           **self.November)
        self.assertNotIn("check 2: UGDS", out)

    def test_map_text_moved_but_values_did_not(self):
        previous = self.previous_dir()
        cohorts = cohort_map()
        cohorts["RET_FT4"] = ("Fall 2024 bachelor's-seeking cohort, reported in IPEDS DCY2025-26",
                              "2024_25")
        self.assert_fails("check 2: RET_FT4: cohort map text moved", cohorts=cohorts,
                          extra=["--previous-release", str(previous)], **self.November)

    def test_dry_run_against_itself_as_previous_passes(self):
        previous = self.previous_dir()
        out = self.assert_passes(extra=["--previous-release", str(previous)])
        self.assertIn("39 variables compared, 6 identity variables exempt", out)

    def test_release_date_must_match_the_file_stamp(self):
        self.assert_fails("check 2: --release-date 2026-06-11 is not", release_date="2026-06-11")

    def test_undated_file_name(self):
        self.assert_fails("check 2: .*no _MMDDYYYY date stamp",
                          csv_name="Most-Recent-Cohorts-Institution.csv")

    def test_later_dictionary_needs_an_errata_reason(self):
        later = dt.date(2026, 6, 20)
        self.assert_fails("check 2: dictionary released 2026-06-20, after", released=later)
        self.assert_passes(released=later, extra=["--errata-dictionary", "federal errata"])

    def test_dictionary_older_than_previous_load(self):
        previous = self.previous_dir()
        self.assert_fails("older than the previous", released=dt.date(2026, 5, 1),
                          extra=["--previous-release", str(previous)])


class Check3And4Tests(LoaderCase):
    def test_bracket_average_redefined(self):
        rows = june_rows()
        for row in rows:
            for v in ("NPT41_PUB", "NPT41_PRIV"):
                if not validate.is_null(row[v]):
                    row[v] = str(int(row[v]) + 5000)
        self.assert_fails("check 3: NPT4: ", rows=rows)

    def test_wrong_merged_file(self):
        cohorts = cohort_map()
        for v in ("NPT4_PUB", "NPT4_PRIV"):
            cohorts[v] = (cohorts[v][0], "2022_23")
        out = self.assert_fails("check 4: NPT4_PUB: .*unexplained by MERGED2022_23", cohorts=cohorts)
        self.assertRegex(out, "check 4: NPT4_PRIV: .*unexplained by MERGED2022_23")

    def test_thousand_dollars_on_a_small_group(self):
        rows = june_rows()
        group = public_in(rows, ("AK", "HI"))
        for row in group:
            row["NPT4_PUB"] = str(int(row["NPT4_PUB"]) + 1000)
        self.assert_fails(rf"check 4: NPT4_PUB: {len(group)} values unexplained.*control 1/preddeg",
                          rows=rows)

    def test_blanked_values(self):
        rows = june_rows()
        group = public_in(rows, ("AK", "HI"))
        for row in group:
            row["NPT4_PUB"] = ""
        self.assert_fails(f"check 4: NPT4_PUB: {len(group)} values unexplained", rows=rows)

    def test_roll_up_does_not_apply_to_other_columns(self):
        rows = june_rows()
        pima = [r for r in rows if r["INSTNM"].startswith("Pima Medical")]
        self.assertTrue(pima)
        for row in pima:
            row["MD_EARN_WNE_P10"] = "1"
        self.assert_fails("check 4: MD_EARN_WNE_P10: .*unexplained", rows=rows)

    def test_a_sibling_campus_value_does_not_explain_net_price(self):
        with open(FIXTURES / "MERGED2024_25_PP.csv", newline="") as handle:
            federal = {r["UNITID"]: r for r in csv.DictReader(handle)}
        rows = june_rows()
        pima = next(r for r in rows if r["INSTNM"].startswith("Pima Medical"))
        pima["NPT4_PRIV"] = next(
            r["NPT4_PRIV"] for u, r in federal.items()
            if u != pima["UNITID"] and r["OPEID6"] == pima["OPEID6"]
            and not validate.is_null(r["NPT4_PRIV"])
            and r["NPT4_PRIV"] != pima["NPT4_PRIV"])
        self.assert_fails("check 4: NPT4_PRIV: 1 values unexplained", rows=rows)

    def test_default_minimum_rows(self):
        out = self.assert_fails("check 4: C150_4: only .* comparable .needs 100", min_rows=validate.MIN_ROWS)
        self.assertIn("check 3: NPT4: only", out)

    def test_under_minimum_rows_in_check_2(self):
        previous = self.previous_dir()
        self.assert_fails("check 2: RET_FT4: only .* rows comparable", min_rows=validate.MIN_ROWS,
                          extra=["--previous-release", str(previous)])


class Check5Tests(LoaderCase):
    def test_loader_that_stores_ps_as_a_number(self):
        real = loader._coerce
        with patch.object(loader, "_coerce",
                          lambda value, column: 0 if value == "PS" else real(value, column)):
            self.assert_fails("check 5: GRAD_DEBT_MDN ")

    def test_half_rounds_up(self):
        half = next(r for r in june_rows() if re.fullmatch(r"\d*[02468]\.5", r["MD_FAMINC"]))
        row = loader.build_row(half, "2022-23", "2026-06-10")
        # An even whole part: round() and truncation would both give one less.
        self.assertEqual(row["median_family_income"], int(Decimal(half["MD_FAMINC"])) + 1)

    def test_loader_that_truncates_fails(self):
        def truncating(value, column):
            if column.name == "median_family_income" and not validate.is_null(value):
                return int(float(value))
            return real(value, column)

        real = loader._coerce
        rows = june_rows()
        rows[0]["MD_FAMINC"] = "20000.5"
        rows[0]["OPEID6"] = "none"  # its own OPEID, so only check 5 is under test
        with patch.object(loader, "_coerce", truncating):
            _, out = self.load(rows=rows)
        self.assertRegex(out, "check 5: MD_FAMINC ")

    def test_value_that_overflows_its_column(self):
        rows = june_rows()
        next(r for r in rows if not validate.is_null(r["FEMALE"]))["FEMALE"] = "9.99999"
        self.assert_fails(r"check 5: FEMALE \(female_share\): 1 CSV values overflow numeric\(5,4\)",
                          rows=rows)

    def test_suppressed_and_missing_are_both_missing(self):
        column = next(c for c in COLUMNS if c.name == "median_debt_completers")
        for raw in ("PS", "PrivacySuppressed", "NULL", "NA", ""):
            expected = {"000001": {"GRAD_DEBT_MDN": raw}}
            self.assertEqual(
                validate.check5(expected, {"000001": {column.name: None}}, (column,))[0], [])
            self.assertTrue(
                validate.check5(expected, {"000001": {column.name: 0}}, (column,))[0])

    def test_row_not_stored(self):
        failures, _ = validate.check5({"000001": {}}, {}, ())
        self.assertIn("1 rows were not stored", failures[0])


class ConversionChangeTests(unittest.TestCase):
    def test_only_half_values_in_int_columns_change_and_by_one(self):
        raw = {r["UNITID"]: r for r in june_rows()}
        rows = {u: loader.build_row(r, "2022-23", "2026-06-10") for u, r in raw.items()}
        changes = loader.conversion_changes(rows, raw)
        self.assertLessEqual(set(changes), {"median_family_income", "cumulative_debt_p90"})
        self.assertTrue(changes)
        for deltas in changes.values():
            self.assertEqual(set(deltas), {1})


class ApplyInputTests(LoaderCase):
    def test_apply_refuses_files_it_cannot_archive_or_cite(self):
        dictionary = write_dictionary(self.tmp / "d.xlsx", cohort_map())
        csv_zip = self.tmp / "Most-Recent-Cohorts-Institution_06102026.zip"
        raw_zip = self.tmp / "raw.zip"
        for path, member in ((csv_zip, CSV_NAME), (raw_zip, "MERGED2024_25_PP.csv")):
            with zipfile.ZipFile(path, "w") as z:
                z.write(FIXTURES / member, member)
        base = ["--dictionary", str(dictionary), "--release-date", "2026-06-10",
                "--data-year", "2022-23", "--apply", "--merged-zip", str(raw_zip)]
        for extra, message in (
            (["--csv", str(FIXTURES / CSV_NAME), "--merged-url", "https://x.gov/a.zip"],
             "needs the CSV release .zip"),
            (["--csv", str(csv_zip)], "https:// URL for --merged-url"),
        ):
            out = io.StringIO()
            with contextlib.redirect_stderr(out):
                self.assertEqual(loader.main(base + extra), 1)
            self.assertIn(message, out.getvalue())


class ColumnTypeTests(unittest.TestCase):
    def test_types_match_the_table_definition(self):
        sql = (loader.REPO_ROOT / "supabase/migrations/20260420170100_scorecard_summary.sql").read_text()
        for column in COLUMNS:
            declared = re.search(rf"^\s+{column.name}\s+(numeric\(\d, \d\)|\w+)", sql, re.M)[1]
            declared = declared.replace(" ", "")
            expected = column.sql_type or ("boolean" if column.name in validate.BOOL_COLUMNS else "text")
            self.assertEqual(declared, expected, column.name)


class NpcLinkTests(unittest.TestCase):
    def test_links(self):
        cases = {
            "www.school.edu/aid/npc": ("https://www.school.edu/aid/npc", "prefixed"),
            "school.edu": ("https://school.edu", "prefixed"),
            "http://www.school.edu/npc": ("http://www.school.edu/npc", "kept"),
            "https://school.edu:9091/": ("https://school.edu:9091/", "kept"),
            "javascript:alert(1)": (None, "rejected"),
            "mailto:aid@school.edu": (None, "rejected"),
            "ftp://www.school.edu/npc.pdf": (None, "rejected"),
            "file://server.school.edu/npc.html": (None, "rejected"),
            "Contact the financial aid office": (None, "rejected"),
            "calculator": (None, "rejected"),
            "www.school.edu/net price.html": (None, "rejected"),
            "https://user:pw@school.edu/": (None, "rejected"),
            "aid@school.edu": (None, "rejected"),
            "https://localhost/npc": (None, "rejected"),
            "https://school.edu/\x07": (None, "rejected"),
            "ltc.edu/file:///C:/Users/x y": (None, "rejected"),
            "NULL": (None, "empty"),
        }
        for raw, expected in cases.items():
            with self.subTest(raw):
                self.assertEqual(loader.npc_link(raw), expected)

    def test_dry_run_reports_counts_and_rejects(self):
        rows = june_rows()
        rows[0]["NPCURL"] = "javascript:alert(1)"
        rows[1]["NPCURL"] = "www.school.edu/npc"
        case = LoaderCase("run")
        case.setUp()
        self.addCleanup(case.doCleanups)
        _, out = case.load(rows=rows)
        self.assertRegex(out, r"NPCURL: \d+ stored \(\d+ as written, [1-9]\d* with https:// added\), "
                              r"[1-9]\d* rejected, \d+ empty")
        self.assertIn("rejected " + rows[0]["UNITID"], out)


class _Cursor:
    def __init__(self, conn):
        self.conn = conn
        self.result = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        conn = self.conn
        conn.statements.append(sql)
        self.result = []
        if sql.startswith("select") and "where is_current" in sql:
            self.result = [conn.current] if conn.current else []
        elif sql.startswith("insert into public.scorecard_releases"):
            conn.releases[params["release_id"]] = dict(params)
        elif "from public.scorecard_history" in sql:
            self.result = self.conn.history.get(params[0], [])
        elif sql.startswith("select ipeds_id, npc_url"):
            names = [c.name for c in COLUMNS]
            self.result = [(r["ipeds_id"], r["npc_url"], *[conn.stored(r, n) for n in names])
                           for r in conn.table.values() if r["release_id"] == params[0]]
        elif sql.startswith("select ipeds_id from public.scorecard_summary"):
            self.result = [(i,) for i in conn.table]
        elif sql.startswith("update public.scorecard_summary set is_current_release"):
            for row in conn.table.values():
                row["is_current_release"] = row["release_id"] == params[0]
            conn.after_marking(conn.table)
        elif sql.startswith("select release_id from public.scorecard_releases"):
            self.result = [(r,) for r in conn.releases]
        elif sql.startswith("select release_id, is_current_release"):
            self.result = [(r["release_id"], r["is_current_release"]) for r in conn.table.values()]

    def executemany(self, sql, params):
        self.conn.statements.append(sql)
        if sql.startswith("insert into public.scorecard_history"):
            self.conn.history[params[0]["release_id"]] = [
                tuple(row[k] for k in loader.HISTORY_COLUMNS) for row in params]
        if not sql.startswith("insert into public.scorecard_summary"):
            return
        updated = re.findall(r"(\w+) = excluded\.", sql)
        for row in params:
            existing = self.conn.table.get(row["ipeds_id"])
            if existing is None:
                self.conn.table[row["ipeds_id"]] = {"is_current_release": False, **row}
            else:
                existing.update({k: row[k] for k in updated})

    def fetchone(self):
        return self.result[0] if self.result else None

    def fetchall(self):
        return self.result


class _Conn:
    """Just enough of psycopg to hold scorecard_summary and see whether the
    transaction commits. ``after_marking`` stands in for anything that changes
    rows between the write and the inventory assertion."""

    def __init__(self, current=None, stored=lambda row, name: row[name], table=(),
                 after_marking=lambda table: None):
        self.current, self.stored, self.after_marking = current, stored, after_marking
        self.table = {r["ipeds_id"]: dict(r) for r in table}
        self.history = {}
        self.releases = {}
        self.statements, self.committed = [], False

    @contextlib.contextmanager
    def transaction(self):
        yield
        self.committed = True

    def cursor(self):
        return _Cursor(self)


class WriteReleaseTests(unittest.TestCase):
    def inputs(self):
        raw = {r["UNITID"]: r for r in june_rows()}
        rows = {u: loader.build_row(r, "2022-23", "2026-06-10") for u, r in raw.items()}
        release = {"release_id": "2026-06-10", "restated_columns": None}
        expected = {rows[u]["ipeds_id"]: raw[u] for u in rows}
        return release, [{"release_id": "2026-06-10"}], list(rows.values()), expected

    def write(self, conn, baseline=None):
        with contextlib.redirect_stderr(io.StringIO()):
            loader.write_release(conn, *self.inputs(), baseline)

    def test_clean_read_back_commits_and_flips_current_last(self):
        conn = _Conn()
        self.write(conn)
        self.assertTrue(conn.committed)
        flip = next(i for i, s in enumerate(conn.statements) if "set is_current = true" in s)
        read_back = max(i for i, s in enumerate(conn.statements)
                        if s.startswith("select ipeds_id, npc_url"))
        self.assertGreater(flip, read_back)

    def test_bad_read_back_rolls_back(self):
        conn = _Conn(stored=lambda row, name: 0 if name == "locale" else row[name])
        with self.assertRaisesRegex(validate.InputError, "check 5: LOCALE"):
            self.write(conn)
        self.assertFalse(conn.committed)
        self.assertFalse(any("set is_current" in s for s in conn.statements))

    def test_a_current_release_requires_it_as_previous(self):
        conn = _Conn(current=("2026-03-23", "a", "b"))
        with self.assertRaisesRegex(validate.InputError, "must be the current load"):
            self.write(conn)
        self.assertFalse(conn.committed)


class RetainedRowTests(unittest.TestCase):
    """The database holds the March rows; the June file drops DROPPED of them and
    has ADDED that March did not."""

    DROPPED, ADDED = 4, 3

    def setUp(self):
        everyone = june_rows()
        old_raw = everyone[: -self.ADDED]
        new_raw = everyone[self.DROPPED:]
        old = [loader.build_row(r, "2022-23", "2026-03-23") for r in old_raw]
        self.new_rows = [loader.build_row(r, "2022-23", "2026-06-10") for r in new_raw]
        self.new_expected = {row["ipeds_id"]: r for row, r in zip(self.new_rows, new_raw)}
        self.dropped = [row["ipeds_id"] for row in old[: self.DROPPED]]
        self.retained = loader.Retained(
            {"release_id": "2026-03-23"}, [{"release_id": "2026-03-23"}],
            old[: self.DROPPED],
            {row["ipeds_id"]: r for row, r in zip(old[: self.DROPPED], old_raw)},
            old, {row["ipeds_id"] for row in old})
        # As production is before the first load: March values, no release_id.
        self.table = [{**row, "release_id": None, "is_current_release": False,
                       "refreshed_at": "2026-04-21"} for row in old]
        self.total = len(everyone)

    def write(self, conn, retained=True):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            loader.write_release(
                conn, {"release_id": "2026-06-10"}, [{"release_id": "2026-06-10"}],
                self.new_rows, self.new_expected, None, self.retained if retained else None)
        return err.getvalue()

    def assert_rolls_back(self, conn, message, **kw):
        with self.assertRaisesRegex(validate.InputError, message):
            self.write(conn, **kw)
        self.assertFalse(conn.committed)

    def test_dropped_rows_are_retained_and_not_current(self):
        conn = _Conn(table=self.table)
        out = self.write(conn)
        self.assertTrue(conn.committed)
        self.assertIn("Inventory assertion passed.", out)
        for ipeds_id in self.dropped:
            row = conn.table[ipeds_id]
            self.assertEqual((row["release_id"], row["is_current_release"],
                              row["refreshed_at"]), ("2026-03-23", False, "2026-04-21"))
        self.assertEqual(sum(r["is_current_release"] for r in conn.table.values()),
                         len(self.new_rows))

    def test_arithmetic_when_a_release_drops_and_adds_rows(self):
        new = set(self.new_expected)
        counts = loader.inventory(new, self.retained.all_ids)
        self.assertEqual(counts, {
            "in_both": len(new) - self.ADDED, "added": self.ADDED, "retained": self.DROPPED,
            "total": self.total, "current": self.total - self.DROPPED})
        conn = _Conn(table=self.table)
        self.write(conn)
        stored = [(r["release_id"], r["is_current_release"]) for r in conn.table.values()]
        failures, read_back = loader.check_inventory(
            stored, "2026-06-10", len(new), {"2026-03-23", "2026-06-10"},
            {"2026-03-23": self.DROPPED})
        self.assertEqual(failures, [])
        self.assertEqual({k: read_back[k] for k in ("retained", "total", "current")},
                         {k: counts[k] for k in ("retained", "total", "current")})

    def test_retained_row_left_without_a_release_rolls_back(self):
        # No historical registration given: the dropped rows stay null.
        self.assert_rolls_back(_Conn(table=self.table),
                               f"inventory: {self.DROPPED} rows have a null release_id",
                               retained=False)

    def test_one_retained_row_losing_its_release_rolls_back(self):
        lost = self.dropped[0]
        conn = _Conn(table=self.table,
                     after_marking=lambda table: table[lost].update(release_id=None))
        self.assert_rolls_back(conn, "inventory: 1 rows have a null release_id")

    def test_retained_row_marked_current_rolls_back(self):
        marked = self.dropped[0]
        conn = _Conn(table=self.table,
                     after_marking=lambda table: table[marked].update(is_current_release=True))
        self.assert_rolls_back(conn, f"inventory: {len(self.new_rows) + 1} rows are marked current")

    def test_swapped_current_marks_roll_back(self):
        # The count of current rows still matches; the marks are on the wrong rows.
        def swap(table):
            table[self.dropped[0]]["is_current_release"] = True
            table[self.new_rows[0]["ipeds_id"]]["is_current_release"] = False
        self.assert_rolls_back(_Conn(table=self.table, after_marking=swap),
                               "inventory: 2 rows have is_current_release wrong")

    def test_retained_row_of_an_unregistered_release_rolls_back(self):
        stray = self.dropped[0]
        conn = _Conn(table=self.table,
                     after_marking=lambda table: table[stray].update(release_id="2025-01-01"))
        self.assert_rolls_back(conn, "unregistered releases: 2025-01-01")

    def test_database_that_is_not_the_retained_release(self):
        stranger = {**self.table[0], "ipeds_id": "999999"}
        self.assert_rolls_back(_Conn(table=[*self.table, stranger]),
                               "is not what the database holds: 1 stored schools are not in it")


class HistoricalReleaseTests(LoaderCase):
    MARCH = "Most-Recent-Cohorts-Institution_03232026.csv"

    def march_dir(self, cohorts=None, released=dt.date(2026, 3, 23)):
        directory = self.tmp / "march"
        directory.mkdir()
        write_csv(directory / self.MARCH, june_rows()[:-3])
        write_dictionary(directory / "dictionary.xlsx", cohorts or cohort_map(), released)
        return directory

    def test_dry_run_prints_the_inventory_and_unknown_periods(self):
        cohorts = cohort_map()
        cohorts["LOCALE"] = ("AcadYr 2024-25 if data was provided", "2024_25")
        rows = june_rows()[4:]
        out = self.assert_passes(rows=rows, cohorts=cohort_map(),
                                 extra=["--retained-release", str(self.march_dir(cohorts))])
        self.assertIn("38 of 39 columns have a period, unknown: locale", out)
        total = len(june_rows())
        for label, n in (("Retained from the older release", 4), ("Added in the new release", 3),
                         ("Total stored", total), ("Current records", total - 4)):
            self.assertRegex(out, rf"{label}\s+{n:,}\b")

    def test_periods_are_never_borrowed_or_value_verified(self):
        cohorts = cohort_map()
        cohorts["LOCALE"] = ("AcadYr 2024-25 if data was provided", "2024_25")
        path = write_dictionary(self.tmp / "m.xlsx", cohorts, dt.date(2026, 3, 23))
        rows, unknown = loader.historical_provenance("2026-03-23", loader.read_dictionary(path))
        self.assertEqual(unknown, ["locale"])
        by_name = {r["column_name"]: r for r in rows}
        self.assertEqual(len(by_name), len(COLUMNS))
        self.assertEqual((by_name["locale"]["period_kind"], by_name["locale"]["period_label"],
                          by_name["locale"]["cohort_map_text"]),
                         ("unverified", "", "AcadYr 2024-25 if data was provided"))
        self.assertEqual({r["verified_by"] for r in rows}, {"dictionary", "unverified"})
        self.assertIn("locale", loader.historical_note(unknown))

    def test_dictionary_must_be_the_releases_own(self):
        self.assert_fails("the dictionary reads 'Released 2026-06-10'",
                          extra=["--retained-release", str(self.march_dir(
                              released=dt.date(2026, 6, 10)))])


class PasswordTests(unittest.TestCase):
    def test_password_in_the_url_is_refused(self):
        for url in ("postgresql://u:secret@host:5432/db", "postgresql://u@host/db?password=x",
                    "host=h user=u password=x"):
            with self.assertRaises(validate.InputError, msg=url):
                loader.require_passwordless(url)
        loader.require_passwordless("postgresql://u@host:5432/db?sslmode=require")


if __name__ == "__main__":
    unittest.main()
