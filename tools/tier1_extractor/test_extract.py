from __future__ import annotations

import tempfile
import sys
import unittest
from datetime import datetime
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from extract import ACT_SUBTEST_QNUMS, extract


def _c1_field(
    qnum: str,
    question: str,
    *,
    gender: str = "All",
    residency: str = "All",
    unit_load: str = "All",
) -> dict:
    return {
        "question_number": qnum,
        "word_tag": None,
        "question": question,
        "section": "First-Time, First-Year Admission",
        "subsection": "Applications",
        "value_type": "Number",
        "gender": gender,
        "residency": residency,
        "unit_load": unit_load,
    }


def _schema_2025_c1() -> dict:
    fields = [
        _c1_field("C.101", "Total first-time, first-year males who applied", gender="Males"),
        _c1_field("C.102", "Total first-time, first-year females who applied", gender="Females"),
        _c1_field("C.103", "Total first-time, first-year students of unknown sex who applied", gender="Unknown"),
        _c1_field("C.104", "Total first-time, first-year males who were admitted", gender="Males"),
        _c1_field("C.105", "Total first-time, first-year females who were admitted", gender="Females"),
        _c1_field("C.106", "Total first-time, first-year students of unknown sex who were admitted", gender="Unknown"),
        _c1_field("C.107", "Total first-time, first-year males who enrolled", gender="Males"),
        _c1_field("C.108", "Total first-time, first-year females who enrolled", gender="Females"),
        _c1_field("C.109", "Total first-time, first-year students of unknown sex who enrolled", gender="Unknown"),
        _c1_field(
            "C.110",
            "Total full-time, first-time, first-year males who enrolled",
            gender="Males",
            unit_load="FT",
        ),
        _c1_field("C.116", "Total first-time, first-year students who applied"),
        _c1_field("C.117", "Total first-time, first-year students who were admitted"),
        _c1_field("C.118", "Total first-time, first-year students who enrolled"),
        _c1_field("C.119", "Total first-time, first-year who applied", residency="In-State"),
        _c1_field("C.120", "Total first-time, first-year who were admitted", residency="In-State"),
        _c1_field("C.121", "Total first-time, first-year who enrolled", residency="In-State"),
        _c1_field("C.122", "Total first-time, first-year who applied", residency="Out-of-State"),
        _c1_field("C.123", "Total first-time, first-year who were admitted", residency="Out-of-State"),
        _c1_field("C.124", "Total first-time, first-year who enrolled", residency="Out-of-State"),
        _c1_field("C.125", "Total first-time, first-year who applied", residency="Nonresidents"),
        _c1_field("C.126", "Total first-time, first-year who were admitted", residency="Nonresidents"),
        _c1_field("C.127", "Total first-time, first-year who enrolled", residency="Nonresidents"),
        _c1_field("C.128", "Total first-time, first-year who applied", residency="Unknown"),
        _c1_field("C.129", "Total first-time, first-year who were admitted", residency="Unknown"),
        _c1_field("C.130", "Total first-time, first-year who enrolled", residency="Unknown"),
    ]
    return {"schema_version": "2025-26", "fields": fields}


class Tier1ExtractTests(unittest.TestCase):
    def test_uses_short_section_tab_aliases_for_template_cell_map(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "A"
        ws["D4"] = "Alias University"

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            schema = {
                "schema_version": "2025-26",
                "fields": [{
                    "question_number": "A.101",
                    "word_tag": "institution_name",
                    "question": "Name of College/University:",
                    "section": "General Information",
                    "subsection": "Institutional Contact Information",
                    "value_type": "Text",
                }],
            }
            result = extract(
                Path(tmp.name),
                schema,
                {"A.101": ("CDS-A", "D4")},
            )

        self.assertEqual(result["stats"]["extraction_layout"], "template_cell_map")
        self.assertEqual(result["stats"]["schema_fields_populated"], 1)
        self.assertEqual(result["values"]["A.101"]["value"], "Alias University")
        self.assertEqual(result["stats"]["missing_sheets"], [])

    def test_uses_descriptive_section_tab_aliases_for_c9_recovery(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Admissions"
        ws["B10"] = "Percent and number of first-time, first-year students enrolled in Fall 2025 who submitted national standardized (SAT/ACT) test scores."
        ws["B13"] = "Submitting SAT Scores"
        ws["C13"] = 0.55
        ws["D13"] = 2833
        ws["B18"] = "SAT Composite"
        ws["C18"] = 1140
        ws["D18"] = 1250
        ws["E18"] = 1350

        schema = {
            "schema_version": "2025-26",
            "fields": [
                {
                    "question_number": qnum,
                    "word_tag": None,
                    "question": qnum,
                    "section": "First-Time, First-Year Admission",
                    "subsection": "First-time, first-year Profile",
                    "value_type": "Number",
                }
                for qnum in ("C.901", "C.903", "C.905", "C.906", "C.907")
            ],
        }

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(
                Path(tmp.name),
                schema,
                {"C.901": ("CDS-C", "C99")},
            )

        self.assertEqual(result["values"]["C.901"]["value"], "0.55")
        self.assertEqual(result["values"]["C.903"]["value"], "2833")
        self.assertEqual(result["values"]["C.905"]["value"], "1140")
        self.assertEqual(result["values"]["C.907"]["value"], "1350")

    def test_falls_back_to_embedded_answer_columns(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        ws["AA1"] = "Question Number"
        ws["AB1"] = "Question"
        ws["AC1"] = "Answer"
        ws["AA2"] = "C.101"
        ws["AB2"] = "Total first-time, first-year males who applied"
        ws["AC2"] = 1234

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            schema = {
                "schema_version": "2025-26",
                "fields": [{
                    "question_number": "C.101",
                    "word_tag": "c1_male_applicants",
                    "question": "Total first-time, first-year males who applied",
                    "section": "First-Time, First-Year Admission",
                    "subsection": "Applications",
                    "value_type": "Number",
                }],
            }
            result = extract(
                Path(tmp.name),
                schema,
                {"C.101": ("CDS-C", "D4")},
            )

        self.assertEqual(result["stats"]["extraction_layout"], "embedded_answer_columns")
        self.assertEqual(result["stats"]["schema_fields_populated"], 1)
        self.assertEqual(result["values"]["C.101"]["value"], "1234")

    def test_empty_template_map_uses_embedded_answer_columns(self):
        """2023-24 has no hidden lookup map; worker passes {} into extract."""
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        ws["AA1"] = "Question Number"
        ws["AB1"] = "Question"
        ws["AC1"] = "Answer"
        ws["AA2"] = "C.101"
        ws["AB2"] = "Total first-time, first-year males who applied"
        ws["AC2"] = 4321

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            schema = {
                "schema_version": "2023-24",
                "fields": [{
                    "question_number": "C.101",
                    "word_tag": "c1_male_applicants",
                    "question": "Total first-time, first-year males who applied",
                    "section": "First-Time, First-Year Admission",
                    "subsection": "Applications",
                    "value_type": "Number",
                }],
            }
            result = extract(Path(tmp.name), schema, {})

        self.assertEqual(result["stats"]["extraction_layout"], "embedded_answer_columns")
        self.assertEqual(result["stats"]["schema_fields_populated"], 1)
        self.assertEqual(result["values"]["C.101"]["value"], "4321")

    def test_recovers_shifted_c9_academic_profile_rows_by_label(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        ws["B10"] = "Percent and number of first-time, first-year students enrolled in Fall 2024 who submitted national standardized (SAT/ACT) test scores."
        ws["C12"] = "Percent"
        ws["D12"] = "Number"
        ws["B13"] = "Submitting SAT Scores"
        ws["C13"] = 0.043
        ws["D13"] = 299
        ws["B14"] = "Submitting ACT Scores"
        ws["C14"] = 0.002
        ws["D14"] = 13
        ws["B17"] = "Assessment"
        ws["C17"] = "25th Percentile"
        ws["D17"] = "50th Percentile"
        ws["E17"] = "75th Percentile"
        ws["B18"] = "SAT Composite"
        ws["C18"] = 860
        ws["D18"] = 950
        ws["E18"] = 1050
        ws["B19"] = "SAT Evidence-Based Reading and Writing"
        ws["C19"] = 450
        ws["D19"] = 490
        ws["E19"] = 540
        ws["B20"] = "SAT Math"
        ws["C20"] = 410
        ws["D20"] = 470
        ws["E20"] = 530
        ws["B21"] = "ACT Composite"
        ws["C21"] = 21.5
        ws["D21"] = 25
        ws["E21"] = 29
        ws["A30"] = "C14"
        ws["B30"] = "Application closing date (fall)"
        ws["C30"] = "2025-11-30 00:00:00"

        schema = {
            "schema_version": "2024-25",
            "fields": [
                {
                    "question_number": f"C.{i}",
                    "word_tag": None,
                    "question": f"C.{i}",
                    "section": "First-Time, First-Year Admission",
                    "subsection": "First-time, first-year Profile",
                    "value_type": "Number",
                }
                for i in range(901, 917)
            ],
        }
        cell_map = {
            "C.911": ("CDS-C", "C30"),
            "C.912": ("CDS-C", "C30"),
        }

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, cell_map)

        self.assertEqual(result["values"]["C.901"]["value"], "0.043")
        self.assertEqual(result["values"]["C.903"]["value"], "299")
        self.assertEqual(result["values"]["C.911"]["value"], "410")
        self.assertEqual(result["values"]["C.912"]["value"], "470")
        self.assertEqual(result["values"]["C.916"]["value"], "29")
        self.assertEqual(result["stats"]["academic_profile_fields_recovered"], 16)

    def test_recovers_shifted_c1_application_rows_by_label(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Admission"
        rows = [
            ("B12", "Total first-time, first-year men who applied", "E12", 13836),
            ("B13", "Total first-time, first-year women who applied", "E13", 17880),
            ("B14", "Total first-time, first-year men who were admitted", "E14", 9914),
            ("B15", "Total first-time, first-year women who were admitted", "E15", 13532),
            ("B16", "Total full-time, first-time, first-year men who enrolled", "E16", 2525),
            ("B17", "Total part-time, first-time, first-year men who enrolled", "E17", 222),
            ("B18", "Total full-time, first-time, first-year women who enrolled", "E18", 3253),
            ("B19", "Total part-time, first-time, first-year women who enrolled", "E19", 218),
            ("B30", "Total first-time, first-year students who applied", "E30", 31716),
            ("B31", "Total first-time, first-year students who were admitted", "E31", 23446),
            ("B32", "Total first-time, first-year students who enrolled", "E32", 6218),
        ]
        for label_cell, label, value_cell, value in rows:
            ws[label_cell] = label
            ws[value_cell] = value

        schema = {
            "schema_version": "2024-25",
            "fields": [
                {
                    "question_number": qnum,
                    "word_tag": None,
                    "question": question,
                    "section": "First-Time, First-Year Admission",
                    "subsection": "Applications",
                    "value_type": "Number",
                    "gender": gender,
                    "residency": "All",
                    "unit_load": unit_load,
                }
                for qnum, gender, unit_load, question in [
                    ("C.101", "Men", "All", "Total first-time, first-year men who applied"),
                    ("C.102", "Women", "All", "Total first-time, first-year women who applied"),
                    ("C.105", "Men", "All", "Total first-time, first-year men who were admitted"),
                    ("C.106", "Women", "All", "Total first-time, first-year women who were admitted"),
                    ("C.109", "Men", "All", "Total full-time, first-time, first-year men who enrolled"),
                    ("C.110", "Men", "PT", "Total part-time, first-time, first-year men who enrolled"),
                    ("C.111", "Women", "FT", "Total full-time, first-time, first-year women who enrolled"),
                    ("C.112", "Women", "PT", "Total part-time, first-time, first-year women who enrolled"),
                    ("C.117", "All", "All", "Total first-time, first-year students who applied"),
                    ("C.118", "All", "All", "Total first-time, first-year students who were admitted"),
                    ("C.119", "All", "All", "Total first-time, first-year students who enrolled"),
                ]
            ],
        }

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, {"C.101": ("CDS-C", "D999")})

        self.assertEqual(result["values"]["C.101"]["value"], "13836")
        self.assertEqual(result["values"]["C.102"]["value"], "17880")
        self.assertEqual(result["values"]["C.105"]["value"], "9914")
        self.assertEqual(result["values"]["C.106"]["value"], "13532")
        self.assertEqual(result["values"]["C.109"]["value"], "2525")
        self.assertEqual(result["values"]["C.110"]["value"], "222")
        self.assertEqual(result["values"]["C.111"]["value"], "3253")
        self.assertEqual(result["values"]["C.112"]["value"], "218")
        self.assertEqual(result["values"]["C.117"]["value"], "31716")
        self.assertEqual(result["values"]["C.118"]["value"], "23446")
        self.assertEqual(result["values"]["C.119"]["value"], "6218")
        self.assertEqual(result["stats"]["application_fields_recovered"], 11)

    def test_maps_2025_residency_block_total_last_not_in_state_as_all(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        ws["B11"] = "Total first-time, first-year males who applied"
        ws["E11"] = 2496
        ws["B16"] = "Total first-time, first-year males who were admitted"
        ws["E16"] = 1424
        ws["B21"] = "Total first-time, first-year males who enrolled"
        ws["E21"] = 264
        ws["B26"] = "Total full-time, first-time, first-year males who enrolled"
        ws["E26"] = 264
        ws["E36"] = "In-State"
        ws["F36"] = "Out-of-State"
        ws["G36"] = "International"
        ws["H36"] = "Unknown"
        ws["I36"] = "Total"
        ws["B37"] = "Total first-time, first-year (degree-seeking) who applied"
        ws["E37"] = 911
        ws["F37"] = 741
        ws["G37"] = 844
        ws["I37"] = 2496
        ws["B38"] = "Total first-time, first-year (degree-seeking) who were admitted"
        ws["E38"] = 657
        ws["F38"] = 519
        ws["G38"] = 248
        ws["I38"] = 1424
        ws["B39"] = "Total first-time, first-year (degree-seeking) who enrolled"
        ws["E39"] = 185
        ws["F39"] = 56
        ws["G39"] = 23
        ws["I39"] = 264

        schema = _schema_2025_c1()
        # Template map already has the correct Total cells; recovery must
        # not zip the in-state column onto C.116/C.117/C.118.
        cell_map = {
            "C.101": ("CDS-C", "E11"),
            "C.104": ("CDS-C", "E16"),
            "C.107": ("CDS-C", "E21"),
            "C.116": ("CDS-C", "I37"),
            "C.117": ("CDS-C", "I38"),
            "C.118": ("CDS-C", "I39"),
            "C.119": ("CDS-C", "E37"),
            "C.122": ("CDS-C", "F37"),
            "C.125": ("CDS-C", "G37"),
        }

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, cell_map)

        self.assertEqual(result["values"]["C.101"]["value"], "2496")
        self.assertEqual(result["values"]["C.116"]["value"], "2496")
        self.assertEqual(result["values"]["C.117"]["value"], "1424")
        self.assertEqual(result["values"]["C.118"]["value"], "264")
        self.assertEqual(result["values"]["C.119"]["value"], "911")
        self.assertEqual(result["values"]["C.122"]["value"], "741")
        self.assertEqual(result["values"]["C.125"]["value"], "844")
        self.assertEqual(result["values"]["C.120"]["value"], "657")
        self.assertEqual(result["values"]["C.123"]["value"], "519")
        self.assertEqual(result["values"]["C.126"]["value"], "248")

    def test_2026_residency_total_stays_on_c116_when_the_schema_has_a_total_by_sex(self):
        # The 2026-27 schema's C.1T01-C.1T03 share C.116-C.118's dimensions and
        # come first. The residency table's Total must not land on them, or
        # C.116 is refilled with the sum of the rows by sex (3100, not 3150).
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        ws["B11"] = "Total first-time, first-year males who applied"
        ws["E11"] = 1400
        ws["B12"] = "Total first-time, first-year females who applied"
        ws["E12"] = 1700
        ws["E36"] = "In-State"
        ws["F36"] = "Out-of-State"
        ws["G36"] = "International"
        ws["H36"] = "Unknown"
        ws["I36"] = "Total"
        ws["B37"] = "Total first-time, first-year (degree-seeking) who applied"
        ws["E37"] = 900
        ws["F37"] = 1800
        ws["G37"] = 450
        ws["I37"] = 3150

        schema = _schema_2025_c1()
        schema["schema_version"] = "2026-27"
        by_sex_totals = [
            _c1_field("C.1T01", "Applied total (by sex)"),
            _c1_field("C.1T02", "Admitted total (by sex)"),
            _c1_field("C.1T03", "Enrolled total (by sex)"),
        ]
        position = next(i for i, f in enumerate(schema["fields"]) if f["question_number"] == "C.116")
        schema["fields"][position:position] = by_sex_totals      # where the real schema puts them
        # The mapped C.116 cell is empty, so the residency block is recovered by label.
        cell_map = {"C.101": ("CDS-C", "E11"), "C.102": ("CDS-C", "E12"), "C.116": ("CDS-C", "I40"), "C.1T01": ("CDS-C", "E14")}

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, cell_map)

        values = {qn: rec["value"] for qn, rec in result["values"].items()}
        self.assertEqual(values["C.116"], "3150")
        self.assertNotIn("C.1T01", values)
        self.assertEqual((values["C.119"], values["C.122"], values["C.125"]), ("900", "1800", "450"))

    def test_maps_2025_residency_block_when_unknown_column_is_filled(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        ws["B11"] = "Total first-time, first-year males who applied"
        ws["E11"] = 1000
        ws["B12"] = "Total first-time, first-year females who applied"
        ws["E12"] = 2000
        ws["E36"] = "In-State"
        ws["F36"] = "Out-of-State"
        ws["G36"] = "International"
        ws["H36"] = "Unknown"
        ws["I36"] = "Total"
        ws["B37"] = "Total first-time, first-year (degree-seeking) who applied"
        ws["E37"] = 1100
        ws["F37"] = 1200
        ws["G37"] = 400
        ws["H37"] = 300
        ws["I37"] = 3000

        schema = _schema_2025_c1()
        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, {"C.101": ("CDS-C", "Z99")})

        self.assertEqual(result["values"]["C.101"]["value"], "1000")
        self.assertEqual(result["values"]["C.102"]["value"], "2000")
        self.assertEqual(result["values"]["C.116"]["value"], "3000")
        self.assertEqual(result["values"]["C.119"]["value"], "1100")
        self.assertEqual(result["values"]["C.122"]["value"], "1200")
        self.assertEqual(result["values"]["C.125"]["value"], "400")
        self.assertEqual(result["values"]["C.128"]["value"], "300")

    def test_recovers_freshman_c9_header_and_clears_blank_visible_rows(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        ws["B10"] = "Percent and number of first-time, first-year (freshman) students enrolled in Fall 2024 who submitted national standardized (SAT/ACT) test scores."
        ws["B13"] = "SAT Evidence-Based Reading and Writing"
        ws["C13"] = 600
        ws["D13"] = 660
        ws["E13"] = 720
        ws["B14"] = "SAT Math"
        ws["B20"] = "C10: Class Rank"
        ws["C30"] = "2025-05-01 00:00:00"
        ws["D30"] = 60

        schema = {
            "schema_version": "2024-25",
            "fields": [
                {
                    "question_number": f"C.{i}",
                    "word_tag": None,
                    "question": f"C.{i}",
                    "section": "First-Time, First-Year Admission",
                    "subsection": "First-time, first-year Profile",
                    "value_type": "Number",
                }
                for i in range(908, 914)
            ],
        }
        cell_map = {
            "C.910": ("CDS-C", "D30"),
            "C.911": ("CDS-C", "C30"),
            "C.912": ("CDS-C", "C30"),
        }

        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, cell_map)

        self.assertEqual(result["values"]["C.908"]["value"], "600")
        self.assertEqual(result["values"]["C.909"]["value"], "660")
        self.assertEqual(result["values"]["C.910"]["value"], "720")
        self.assertNotIn("C.911", result["values"])
        self.assertNotIn("C.912", result["values"])
        self.assertNotIn("C.913", result["values"])
        self.assertEqual(result["stats"]["academic_profile_fields_recovered"], 5)

    # Purdue 2024-25 layout. Addresses, labels and figures (shares rounded) come from
    # the public workbook (sha256 39bf78fc...98e92); the rest is left out. The
    # 2024-25 template maps C.901-C.904 onto its GPA rows.
    _C9_MAP = {
        "C.901": ("CDS-C", "C262"),
        "C.902": ("CDS-C", "C263"),
        "C.903": ("CDS-C", "C265"),
        "C.904": ("CDS-C", "C266"),
    }
    _C9_MISREAD = {"C.901": "0.0925", "C.902": "0.0432", "C.903": "0.0026", "C.904": "0.0005"}

    def _submitters(self, changes: dict | None = None) -> dict:
        """C.901-C.904 as read from the Purdue layout with cells changed."""
        cells = {
            "A185": "C9",
            "B185": "Percent and number of first-time, first-year (freshman) students enrolled in Fall 2020 who submitted national standardized (SAT/ACT) test scores.",
            "C194": "Percent",
            "D194": "Number",
            "B195": "Percent submitting SAT scores",
            "C195": 0.7931,
            "D195": 9095,
            "B196": "Percent submitting ACT scores",
            "C196": 0.2534,
            "D196": 2906,
            "B201": "Assessment",
            "A240": "C10",
            "A251": "C11",
            "B262": "Percent who had GPA between 3.25 and 3.49",
            "C262": 0.0925,
            "B263": "Percent who had GPA between 3.00 and 3.24",
            "C263": 0.0432,
            "B265": "Percent who had GPA between 2.00 and 2.49",
            "C265": 0.0026,
            "B266": "Percent who had GPA between 1.0 and 1.99",
            "C266": 0.0005,
            **(changes or {}),
        }
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        for ref, value in cells.items():
            ws[ref] = value
        schema = {
            "schema_version": "2024-25",
            "fields": [{"question_number": q, "question": q, "value_type": "Number"} for q in self._C9_MAP],
        }
        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, self._C9_MAP)
        return {q: v["value"] for q, v in result["values"].items()}

    _C9_PRINTED = {
        "C.901": "0.7931",
        "C.902": "0.2534",
        "C.903": "9095",
        "C.904": "2906",
    }

    def test_recovers_percent_submitting_labels_under_percent_number_headings(self):
        self.assertEqual(self._submitters(), self._C9_PRINTED)

    def test_percent_submitting_rows_follow_their_headings_when_shifted(self):
        moved = {ref: None for ref in ("C194", "D194", "B195", "C195", "D195", "B196", "C196", "D196")}
        moved.update({
            "D190": "Percent", "E190": "Number",
            "C191": "Percent Submitting SAT Scores:", "D191": "79%", "E191": "9,095",
            "C193": "Percent Submitting ACT Scores:", "D193": 0, "E193": 0,
        })
        self.assertEqual(
            self._submitters(moved), {"C.901": "79%", "C.903": "9,095", "C.902": "0", "C.904": "0"}
        )

    def test_blank_percent_submitting_cells_clear_the_misread_value(self):
        values = self._submitters({"C195": None, "D196": None})
        self.assertEqual(values, {"C.903": "9095", "C.902": "0.2534"})
        self.assertEqual(
            self._submitters({"C195": "N/A", "D195": "see note"}),
            {"C.902": "0.2534", "C.904": "2906"},
        )

    def test_percent_submitting_labels_are_not_read_without_verified_columns(self):
        side_by_side = {
            "C194": None, "D194": None,
            "D195": "Number submitting SAT scores", "F195": 9095,
            "D196": "Number submitting ACT scores", "F196": 2906,
        }
        cases = {
            "no headings": {"C194": None, "D194": None},
            "side by side": side_by_side,
            "columns swapped": {"C194": "Number", "D194": "Percent"},
            "headings one column over": {"C194": None, "D194": "Percent", "E194": "Number"},
            "headings belong to another table": {"B194": "GPA range"},
            "another row between": {"B194": None, "C193": "Percent", "D193": "Number", "C194": 1, "D194": 2},
            "wrong labels": {
                "B195": "Percent not submitting SAT scores",
                "B196": "Percent of admitted students submitting ACT scores",
            },
            "after C10": {"A187": "C10"},
            "no C9 heading": {"B185": "C9"},
        }
        for name, changes in cases.items():
            with self.subTest(name):
                self.assertEqual(self._submitters(changes), self._C9_MISREAD)

    def test_later_percent_submitting_rows_do_not_replace_the_first(self):
        later = {
            "C230": "Percent", "D230": "Number",
            "B231": "Percent submitting SAT scores", "C231": 0.11, "D231": 7,
            "B232": "Percent submitting ACT scores", "C232": 0.22, "D232": 8,
        }
        self.assertEqual(self._submitters(later), self._C9_PRINTED)

    # ACT subtests, C.917-C.931. Every figure below is made up. The map sends the
    # fields to rows that hold other answers in these workbooks, as the 2024-25
    # template's does.
    _ACT_MAP = {f"C.{917 + i}": ("CDS-C", f"C{292 + i}") for i in range(15)}
    _ACT_UNRELATED = {
        "B292": "Application closing date", "C292": datetime(2025, 1, 15),
        "B293": "Amount of housing deposit", "C293": 250,
        "B294": "Percent who had GPA of 4.0", "C294": 0.31,
        "B295": "Is the fee waived?", "C295": "Yes",
        "B298": "Months of deferral", "C298": 12,
        "B304": "Reply date", "C304": "May 1",
    }
    _ACT_TABLE = {
        "B180": "Percent and number of first-time, first-year students enrolled in Fall 2024 who submitted national standardized (SAT/ACT) test scores.",
        "B189": "Assessment", "C189": "25th Percentile", "D189": "50th Percentile", "E189": "75th Percentile",
        "B190": "SAT Math", "C190": 510, "D190": 560, "E190": 610,
        "B191": "ACT Composite", "C191": 20, "D191": 23, "E191": 27,
        "B192": "ACT Math", "C192": 18, "D192": 21, "E192": 25,
        "B193": "ACT English", "C193": 19.5, "D193": "22.25", "E193": 28,
        "B194": "ACT Writing",
        "B195": "ACT Science", "C195": 20, "D195": 23, "E195": 26,
        "B196": "ACT Reading", "C196": 21, "D196": 24, "E196": 30,
        "A220": "C10", "B220": "Percent of students with class rank",
    }
    _ACT_TABLE_PRINTED = {
        "C.917": "18", "C.918": "21", "C.919": "25",
        "C.920": "19.5", "C.921": "22.25", "C.922": "28",
        "C.926": "20", "C.927": "23", "C.928": "26",
        "C.929": "21", "C.930": "24", "C.931": "30",
    }

    def _act_subtests(self, cells: dict, extra_map: dict | None = None) -> dict:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-C"
        for ref, value in cells.items():
            ws[ref] = value
        cell_map = {**self._ACT_MAP, **(extra_map or {})}
        schema = {
            "schema_version": "2024-25",
            "fields": [{"question_number": q, "question": q, "value_type": "Number"} for q in cell_map],
        }
        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), schema, cell_map)
        return {q: v["value"] for q, v in result["values"].items()}

    def _act_table(self, changes: dict | None = None) -> dict:
        return self._act_subtests({**self._ACT_UNRELATED, **self._ACT_TABLE, **(changes or {})})

    def _act_flat(self, first_row: int, scores: dict, **changes) -> dict:
        """A Question / Answer export with the ACT questions from first_row on."""
        cells = {"A1": "Question Number", "B1": "Question", "C1": "Answer"}
        for (subtest, percentile), qnum in ACT_SUBTEST_QNUMS.items():
            row = first_row + int(qnum[2:]) - 917
            cells[f"A{row}"] = qnum
            cells[f"B{row}"] = f"ACT {subtest.title()}: {percentile}th Percentile"
            cells[f"C{row}"] = scores.get(qnum)
        return self._act_subtests({**cells, **changes})

    def test_act_subtests_come_from_the_printed_table_not_the_mapped_cells(self):
        self.assertEqual(self._act_table(), self._ACT_TABLE_PRINTED)

    def test_act_subtests_follow_moved_rows_and_columns(self):
        moved = {}
        for ref, value in self._ACT_TABLE.items():
            column, row = ref[0], int(ref[1:])
            column = {"C": "D", "D": "E", "E": "F"}.get(column, column) if 189 <= row <= 196 else column
            moved[f"{column}{row - 37}"] = value
        # The tag some forms print in front of the row label.
        moved["A155"] = "C9"
        self.assertEqual(self._act_subtests({**self._ACT_UNRELATED, **moved}), self._ACT_TABLE_PRINTED)

    def test_act_subtests_without_a_median_column_leave_the_median_out(self):
        two = {"D189": "75th Percentile", "E189": None}
        for row in range(190, 197):
            two[f"D{row}"] = self._ACT_TABLE.get(f"E{row}")
            two[f"E{row}"] = None
        medians = {"C.918", "C.921", "C.927", "C.930"}
        self.assertEqual(
            self._act_table(two), {q: v for q, v in self._ACT_TABLE_PRINTED.items() if q not in medians}
        )

    def test_act_subtest_columns_are_named_by_their_headings(self):
        values = self._act_table({"D189": "75th Percentile Score", "E189": "50th Percentile Score (not used in BFCP)"})
        self.assertEqual((values["C.917"], values["C.918"], values["C.919"]), ("18", "25", "21"))

    def test_partial_act_rows_and_non_scores_stay_blank(self):
        values = self._act_table({
            "C192": None, "D192": "N/A", "E193": datetime(2025, 5, 1), "C195": 0, "D195": 0.23, "E195": 240,
        })
        kept = {q: v for q, v in self._ACT_TABLE_PRINTED.items()
                if q not in {"C.917", "C.918", "C.922", "C.926", "C.927", "C.928"}}
        self.assertEqual(values, kept)

    # A printed-form map, whose cells are right while the rows have not moved.
    _ACT_PRINTED_MAP = {
        qnum: ("CDS-C", f"{'CDE'[i % 3]}{192 + i // 3}") for i, qnum in enumerate(ACT_SUBTEST_QNUMS.values())
    }

    def _act_table_both_maps(self, changes: dict) -> tuple[dict, dict]:
        """(read with the flat template's map, read with a printed-form map)."""
        cells = {**self._ACT_UNRELATED, **self._ACT_TABLE, **changes}
        return self._act_subtests(cells), self._act_subtests(cells, self._ACT_PRINTED_MAP)

    def test_act_table_without_clear_headings_is_not_read(self):
        cases = {
            "no headings": {"C189": None, "D189": None, "E189": None},
            "same heading twice": {"D189": "25th Percentile"},
            "one heading": {"C189": None, "D189": None},
            "headings of another table": {"B191": "Average GPA"},
            "percentiles by year": {"C189": "25th Percentile 2023", "D189": "25th Percentile 2024"},
            "after C10": {"A185": "C10"},
            "no C9 heading": {"B180": "C9"},
            "unrelated question and answer": {
                "B5": "Question", "C5": "Answer", "C189": None, "D189": None, "E189": None,
            },
            "headings above C9": {
                "C175": "25th Percentile", "D175": "50th Percentile", "E175": "75th Percentile",
                "C189": None, "D189": None, "E189": None,
            },
        }
        for name, changes in cases.items():
            with self.subTest(name):
                # The flat map's hits are unrelated; the printed map's rows say ACT Math and so on.
                self.assertEqual(self._act_table_both_maps(changes), ({}, self._ACT_TABLE_PRINTED))

    _ACT_SECOND_C9 = {
        "B201": _ACT_TABLE["B180"], "C202": "25th Percentile", "E202": "75th Percentile",
        "B203": "ACT Math", "C203": 11, "E203": 14,
    }

    def test_act_tables_that_differ_are_not_combined_or_chosen_between(self):
        first = {"B181": self._ACT_TABLE["B180"], "C182": "25th Percentile", "E182": "75th Percentile",
                 "B183": "ACT Math", "C183": 11, "E183": 14, "B184": self._ACT_TABLE["B180"]}
        cases = {
            "C9 printed before": first,
            "C9 printed after": self._ACT_SECOND_C9,
            "C9 printed again after C10": {
                ref[0] + str(int(ref[1:]) + 30): value for ref, value in self._ACT_SECOND_C9.items()
            },
            "different subtests in each": {**self._ACT_SECOND_C9, "B203": "ACT Science"},
            "second heading row": {k: v for k, v in self._ACT_SECOND_C9.items() if k != "B201"},
        }
        for name, changes in cases.items():
            with self.subTest(name):
                self.assertEqual(self._act_table_both_maps(changes), ({}, self._ACT_TABLE_PRINTED))

    def test_a_repeated_act_table_that_agrees_is_read(self):
        again = {ref[0] + str(int(ref[1:]) + 50): value for ref, value in self._ACT_TABLE.items()}
        self.assertEqual(self._act_table(again), self._ACT_TABLE_PRINTED)

    def test_an_act_row_printed_twice_with_different_scores_is_not_read(self):
        twice = {"B197": "ACT Math", "C197": 11, "D197": 21, "E197": 14}
        flat_map, printed_map = self._act_table_both_maps(twice)
        self.assertEqual(flat_map, {q: v for q, v in self._ACT_TABLE_PRINTED.items() if q not in {"C.917", "C.919"}})
        self.assertEqual(printed_map, self._ACT_TABLE_PRINTED)

    def test_act_rows_after_another_act_heading_are_not_scores(self):
        for heading in ("ACT distribution by range", "ACT Composite distribution", "Other ACT scores", "SAT and ACT ranges"):
            with self.subTest(heading):
                changes = {"B191": heading, "C192": 10, "D192": 15, "E192": 20}
                self.assertEqual(self._act_table(changes), {})

    def test_unreadable_act_row_label_keeps_its_mapped_scores(self):
        for label in ("ACT English (optional)", "Other ACT scores", None):
            with self.subTest(label):
                flat_map, printed_map = self._act_table_both_maps({"B193": label})
                self.assertEqual(flat_map, {"C.917": "18", "C.918": "21", "C.919": "25"})
                self.assertEqual(printed_map, self._ACT_TABLE_PRINTED)

    def test_mapped_cells_on_rows_for_something_else_are_dropped(self):
        for label in ("Number of transfer units", "ACT Composite", "ACT English: 24-29", "ACT English: Total", "SAT Math"):
            with self.subTest(label):
                _, printed_map = self._act_table_both_maps({"B193": label})
                self.assertFalse({"C.920", "C.921", "C.922"} & printed_map.keys())

    def test_median_is_cleared_only_when_the_table_has_no_column_for_it(self):
        two_columns = {"D189": "75th Percentile", "E189": None}
        for row in range(190, 197):
            two_columns[f"D{row}"] = self._ACT_TABLE.get(f"E{row}")
            two_columns[f"E{row}"] = None
        # The printed map would read each 75th as the median.
        _, omitted = self._act_table_both_maps(two_columns)
        self.assertEqual({omitted.get(q) for q in ("C.918", "C.921", "C.927", "C.930")}, {None})
        self.assertEqual((omitted["C.917"], omitted["C.919"]), ("18", "25"))
        for heading in ("Median", None):
            with self.subTest(heading):
                flat_map, printed_map = self._act_table_both_maps({"D189": heading})
                self.assertNotIn("C.918", flat_map)
                self.assertEqual(printed_map, self._ACT_TABLE_PRINTED)

    def test_mapped_score_under_another_percentile_is_dropped(self):
        # Column E has a heading of its own, so the median may only be unreadable,
        # but the cell mapped to it is printed as the 75th.
        changes = {"D189": "75th Percentile", "E189": "Institution"}
        for tables in ({}, self._ACT_SECOND_C9):
            with self.subTest(len(tables)):
                _, printed_map = self._act_table_both_maps({**changes, **tables})
                self.assertFalse({"C.918", "C.921", "C.927", "C.930"} & printed_map.keys())
                self.assertEqual(printed_map["C.917"], "18")

    def test_sat_essay_subscore_row_does_not_end_the_table(self):
        self.assertEqual(self._act_table({"B191": "SAT Essay subscore"}), self._ACT_TABLE_PRINTED)

    def test_act_scores_must_be_plain_numbers_from_1_to_36(self):
        for printed, kept in ((1, "1"), (36, "36"), (35.9, "35.9"), ("22.25", "22.25"), (" 24 ", "24"), (36.1, None),
                              (0.99, None), (0, None), ("2,4", None), ("24-29", None), ("24%", None), (True, None)):
            with self.subTest(printed):
                self.assertEqual(self._act_table({"C192": printed}).get("C.917"), kept)

    def test_aligned_act_answers_outside_the_range_are_left_alone(self):
        _, printed_map = self._act_table_both_maps({"C192": 0, "D192": 99, "E192": "NA"})
        self.assertEqual((printed_map["C.917"], printed_map["C.918"], printed_map["C.919"]), ("0", "99", "NA"))

    def test_act_table_is_read_after_an_unrelated_question_answer_row(self):
        self.assertEqual(self._act_table({"B5": "Question", "C5": "Answer"}), self._ACT_TABLE_PRINTED)

    def test_act_score_ranges_are_not_read_as_percentiles(self):
        ranges = {
            "B200": "Score range", "C200": "ACT Composite", "D200": "ACT English", "E200": "ACT Math",
            "B201": "30-36", "C201": 0.1, "D201": 0.2, "E201": 0.3,
            "B205": "ACT Math", "C205": 11, "D205": 12, "E205": 13,
        }
        self.assertEqual(self._act_table(ranges), self._ACT_TABLE_PRINTED)

    def test_act_subtests_leave_neighbouring_fields_alone(self):
        cells = {**self._ACT_UNRELATED, **self._ACT_TABLE, "C291": "kept", "C307": 0.4}
        values = self._act_subtests(cells, {"C.000": ("CDS-C", "C291"), "C.932": ("CDS-C", "C307")})
        self.assertEqual((values["C.000"], values["C.932"]), ("kept", "0.4"))

    def test_aligned_flat_export_keeps_every_act_answer(self):
        scores = {"C.917": 18, "C.918": 21.5, "C.919": "25", "C.923": "NA", "C.926": 0}
        self.assertEqual(self._act_flat(292, scores), {q: str(v) for q, v in scores.items()})

    def test_moved_flat_export_reads_act_answers_by_question(self):
        scores = {"C.917": 18, "C.918": 21.5, "C.931": 30, "C.926": 0}
        # "No." keeps the question-number fallback for near-empty workbooks out of it.
        score_ranges = {"A1": "No.", "B295": "ACT Math: 24-29", "C295": 0.25, "B300": "ACT Math: 18-23", "C300": 22}
        self.assertEqual(
            self._act_flat(268, scores, **score_ranges), {"C.917": "18", "C.918": "21.5", "C.931": "30"}
        )

    def test_flat_question_that_cannot_be_read_keeps_its_mapped_score(self):
        self.assertEqual(
            self._act_flat(292, {"C.917": 18, "C.918": 21, "C.919": 25}, B293="ACT Math: Median"),
            {"C.917": "18", "C.918": "21", "C.919": "25"},
        )

    def test_duplicate_flat_questions_that_differ_are_not_read(self):
        scores = {"C.917": 18, "C.918": 21, "C.919": 25}
        again = {"A1": "No.", "B400": "ACT Math: 25th Percentile", "C400": 11, "B401": "ACT Math: 50th Percentile", "C401": 21}
        self.assertEqual(self._act_flat(292, scores, **again), {"C.917": "18", "C.918": "21", "C.919": "25"})
        self.assertEqual(self._act_flat(268, scores, **again), {"C.918": "21", "C.919": "25"})

    def test_restore_incoherent_c1_totals_handles_double_count_and_truncated_synthesis(self):
        from extract import _restore_incoherent_c1_totals

        schema = _schema_2025_c1()
        qnum_to_field = {f["question_number"]: f for f in schema["fields"]}

        # Double-counted total (~2x clean gender sum, with duplicate third slot excluded).
        hope_like = {
            "C.101": {"value": "2150", "source": "tier1_xlsx"},
            "C.102": {"value": "3000", "source": "tier1_xlsx"},
            "C.103": {"value": "5150", "source": "tier1_xlsx"},
            "C.116": {"value": "10300", "source": "tier1_xlsx"},
        }
        self.assertEqual(_restore_incoherent_c1_totals(hope_like, qnum_to_field), 1)
        self.assertEqual(hope_like["C.116"]["value"], "5150")

        # Truncated C.116 (59588) vs residency parts == gender sum (59611).
        columbia_like = {
            "C.101": {"value": "27118", "source": "tier1_xlsx"},
            "C.102": {"value": "32470", "source": "tier1_xlsx"},
            "C.103": {"value": "23", "source": "tier1_xlsx"},
            "C.116": {"value": "59588", "source": "tier1_xlsx"},
            "C.119": {"value": "8882", "source": "tier1_xlsx"},
            "C.122": {"value": "35349", "source": "tier1_xlsx"},
            "C.125": {"value": "15380", "source": "tier1_xlsx"},
        }
        self.assertEqual(_restore_incoherent_c1_totals(columbia_like, qnum_to_field), 1)
        self.assertEqual(columbia_like["C.116"]["value"], "59611")

        # Genuine residency total matching residency sum (11732 != 11738) is preserved.
        oberlin_like = {
            "C.101": {"value": "5400", "source": "tier1_xlsx"},
            "C.102": {"value": "6317", "source": "tier1_xlsx"},
            "C.103": {"value": "21", "source": "tier1_xlsx"},
            "C.116": {"value": "11732", "source": "tier1_xlsx"},
            "C.119": {"value": "793", "source": "tier1_xlsx"},
            "C.122": {"value": "6924", "source": "tier1_xlsx"},
            "C.125": {"value": "4015", "source": "tier1_xlsx"},
        }
        self.assertEqual(_restore_incoherent_c1_totals(oberlin_like, qnum_to_field), 0)
        self.assertEqual(oberlin_like["C.116"]["value"], "11732")

        # Uncorroborated >15% divergent residency totals (Carleton/Hiram shape) fall back to complete sex sums.
        divergent_uncorrob = {
            "C.101": {"value": "1013", "source": "tier1_xlsx"},
            "C.102": {"value": "684", "source": "tier1_xlsx"},
            "C.103": {"value": "36", "source": "tier1_xlsx"},
            "C.104": {"value": "934", "source": "tier1_xlsx"},
            "C.105": {"value": "638", "source": "tier1_xlsx"},
            "C.106": {"value": "30", "source": "tier1_xlsx"},
            "C.116": {"value": "2417", "source": "tier1_xlsx"},
            "C.117": {"value": "2536", "source": "tier1_xlsx"},
            "C.119": {"value": "1013", "source": "tier1_xlsx"},
            "C.122": {"value": "1013", "source": "tier1_xlsx"},
        }
        self.assertEqual(_restore_incoherent_c1_totals(divergent_uncorrob, qnum_to_field), 2)
        self.assertEqual((divergent_uncorrob["C.116"]["value"], divergent_uncorrob["C.117"]["value"]), ("1733", "1602"))

        # >15% higher residency total corroborated by residency breakdowns is preserved (VCU shape).
        divergent_corrob = {
            "C.101": {"value": "7729", "source": "tier1_xlsx"},
            "C.102": {"value": "13449", "source": "tier1_xlsx"},
            "C.103": {"value": "23", "source": "tier1_xlsx"},
            "C.116": {"value": "24804", "source": "tier1_xlsx"},
            "C.119": {"value": "17109", "source": "tier1_xlsx"},
            "C.122": {"value": "5836", "source": "tier1_xlsx"},
            "C.125": {"value": "1859", "source": "tier1_xlsx"},
        }
        self.assertEqual(_restore_incoherent_c1_totals(divergent_corrob, qnum_to_field), 0)
        self.assertEqual(divergent_corrob["C.116"]["value"], "24804")

        # Paired-stage-confirmed single-sex college catches 2x total (Saint Mary's shape).
        single_sex_double = {
            "C.101": {"value": "0", "source": "tier1_xlsx"},
            "C.102": {"value": "2573", "source": "tier1_xlsx"},
            "C.104": {"value": "0", "source": "tier1_xlsx"},
            "C.105": {"value": "1966", "source": "tier1_xlsx"},
            "C.116": {"value": "5146", "source": "tier1_xlsx"},
            "C.117": {"value": "1966", "source": "tier1_xlsx"},
        }
        self.assertEqual(_restore_incoherent_c1_totals(single_sex_double, qnum_to_field), 1)
        self.assertEqual(single_sex_double["C.116"]["value"], "2573")


if __name__ == "__main__":
    unittest.main()


# ── Row drift (#651) ───────────────────────────────────────────────────────
# Cornell 2025-26 CDS-C sits one row below the template from C18 on, and NYU
# 2025-26 three rows above it. Read through the template's cell map alone,
# Cornell's ED applications (10,057) became its ED admits and NYU's C21
# answer became a date.

from extract import (  # noqa: E402
    TemplateCellMap,
    build_cell_map,
    normalize_row_label,
    sheet_row_offsets,
)

_C21_LABELS = [
    "C21-C22: Early Decision and Early Action Plans",
    "Early Decision",
    "Does your institution offer an early decision plan",
    "If “yes,” please complete the following:",
    "First or only early decision plan closing date",
    "First or only early decision plan notification date",
    "Other early decision plan closing date",
    "Other early decision plan notification date",
    "For the Fall 2025 entering class:",
    "Number of early decision applications received by your institution",
    "Number of applicants admitted under early decision plan",
    "Please provide significant details about your early decision plan:",
    "Early action",
    "Do you have a nonbinding early action plan",
]
_C21_FIRST_ROW = 310


def _c21_template_labels() -> dict[int, str]:
    labels = {_C21_FIRST_ROW + i: normalize_row_label(text) for i, text in enumerate(_C21_LABELS)}
    # Labels the template repeats: never anchors.
    labels[_C21_FIRST_ROW - 2] = "yes or no"
    labels[_C21_FIRST_ROW + len(_C21_LABELS)] = "yes or no"
    return labels


def _c21_schema() -> dict:
    return {
        "schema_version": "2025-26",
        "fields": [
            {"question_number": q, "word_tag": None, "question": q, "section": "C", "subsection": "C21", "value_type": "Number"}
            for q in ("C.2101", "C.2110", "C.2111", "C.2201")
        ],
    }


def _c21_cell_map() -> TemplateCellMap:
    row = {text: _C21_FIRST_ROW + i for i, text in enumerate(_C21_LABELS)}
    return TemplateCellMap(
        {
            "C.2101": ("CDS-C", f"E{row['Does your institution offer an early decision plan']}"),
            "C.2110": ("CDS-C", f"E{row['Number of early decision applications received by your institution']}"),
            "C.2111": ("CDS-C", f"E{row['Number of applicants admitted under early decision plan']}"),
            "C.2201": ("CDS-C", f"E{row['Do you have a nonbinding early action plan']}"),
        },
        row_labels={"CDS-C": _c21_template_labels()},
    )


def _c21_workbook(shift: int, values: dict[str, object]) -> openpyxl.Workbook:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "CDS-C"
    for i, text in enumerate(_C21_LABELS):
        r = _C21_FIRST_ROW + i + shift
        ws.cell(row=r, column=2, value=text)
        if text in values:
            ws.cell(row=r, column=5, value=values[text])
    ws.cell(row=_C21_FIRST_ROW - 2 + shift, column=2, value="Yes or No")
    ws.cell(row=_C21_FIRST_ROW + len(_C21_LABELS) + shift, column=2, value="Yes or No")
    return wb


_CORNELL_VALUES = {
    "Does your institution offer an early decision plan": "Yes",
    "Number of early decision applications received by your institution": 10057,
    "Number of applicants admitted under early decision plan": 1889,
    "Do you have a nonbinding early action plan": "No",
}


class RowDriftTest(unittest.TestCase):
    def _extract(self, wb, cell_map) -> dict:
        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            return extract(Path(tmp.name), _c21_schema(), cell_map)

    def _values(self, result: dict) -> dict:
        return {q: rec["value"] for q, rec in result["values"].items()}

    def test_reads_each_field_from_its_label_row_when_rows_shift(self):
        for shift in (1, -3):  # Cornell, NYU
            with self.subTest(shift=shift):
                result = self._extract(_c21_workbook(shift, _CORNELL_VALUES), _c21_cell_map())
                self.assertEqual(
                    self._values(result),
                    {"C.2101": "Yes", "C.2110": "10057", "C.2111": "1889", "C.2201": "No"},
                )
                self.assertEqual(result["stats"]["row_drift_fields_moved"], 4)

    def test_aligned_workbook_reads_the_mapped_cells(self):
        result = self._extract(_c21_workbook(0, _CORNELL_VALUES), _c21_cell_map())
        self.assertEqual(self._values(result)["C.2111"], "1889")
        self.assertEqual(result["stats"]["row_drift_fields_moved"], 0)

    def test_plain_dict_map_keeps_the_old_reads(self):
        # Without template labels there is nothing to anchor on: the shifted
        # workbook is read at the template cells, as before this change.
        result = self._extract(_c21_workbook(1, _CORNELL_VALUES), dict(_c21_cell_map()))
        self.assertEqual(self._values(result).get("C.2111"), "10057")

    def test_copy_keeps_row_labels(self):
        self.assertEqual(_c21_cell_map().copy().row_labels, _c21_cell_map().row_labels)

    def test_repeated_labels_never_anchor(self):
        template = {10: "yes or no", 20: "month", 21: "day", 30: "yes or no", 40: "month", 41: "day"}
        filled = {11: "yes or no", 21: "month", 22: "day", 31: "yes or no", 41: "month", 42: "day"}
        self.assertEqual(sheet_row_offsets(template, filled), {})

    def test_anchors_that_disagree_move_nothing_between_them(self):
        template = {10: "alpha", 12: "beta", 20: "gamma"}
        filled = {11: "alpha", 12: "beta", 23: "gamma"}
        offsets = sheet_row_offsets(template, filled)
        self.assertEqual(offsets.get(10), 1)
        self.assertNotIn(15, offsets)  # between beta (0) and gamma (+3)
        self.assertEqual(offsets.get(20), 3)

    def test_relabelled_row_is_not_moved_onto_another_label(self):
        # A school that reworded one label keeps its template cell; the
        # rows around it are aligned.
        template = {10: "alpha", 11: "beta", 12: "gamma"}
        filled = {10: "alpha", 11: "beta (excludes feb)", 12: "gamma"}
        self.assertEqual(sheet_row_offsets(template, filled), {})


class TemplateRowLabelsTest(unittest.TestCase):
    def test_shipped_2025_26_template_labels_c21_rows(self):
        template = Path(__file__).resolve().parents[2] / "schemas" / "templates" / "cds_2025-26_template.xlsx"
        cell_map = build_cell_map(template)
        self.assertIsInstance(cell_map, TemplateCellMap)
        sheet, cell = cell_map["C.2111"]
        row = int(cell[1:])
        self.assertEqual(
            cell_map.row_labels[sheet][row],
            "number of applicants admitted under early decision plan",
        )
