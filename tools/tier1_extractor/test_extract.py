from __future__ import annotations

import tempfile
import sys
import unittest
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from extract import extract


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


_J_ROWS = ("Agriculture", "Education", "History", "TOTAL (should = 100%)")


def _j_schema() -> dict:
    return {
        "schema_version": "2025-26",
        "fields": [
            {"question_number": f"J.{base + i}", "question": label, "subsection": award}
            for base, award in ((101, "Diploma/Certificates"), (141, "Associate"), (181, "Bachelors"))
            for i, label in enumerate(_J_ROWS)
        ]
        + [{"question_number": "C.901", "question": "Percent Submitting SAT Scores"}],
    }


_J_HEADINGS = ("Diploma/Certificates", "Associate", "Bachelor\u2019s", "CIP 2020 Categories to Include")
_J_FLAT_HEADINGS = ("Question Number", "Question", "Answer", "Section", "Sub-Section")


class DegreeSharePercentTest(unittest.TestCase):
    """J1 cells keep the percent unit Excel holds in the number format, where
    the sheet itself proves which award and discipline the cell answers."""

    def _sheet(self) -> tuple[openpyxl.Workbook, object]:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "CDS-J"
        return wb, ws

    def _form(self, bachelors, *, shift=0, headings=_J_HEADINGS, labels=_J_ROWS):
        """A printed form: label in B, then a heading per column from C."""
        wb, ws = self._sheet()
        for i, heading in enumerate(headings):
            ws.cell(row=5 + shift, column=3 + i, value=heading)
        for i, (label, (value, number_format)) in enumerate(zip(labels, bachelors)):
            row = 6 + i + shift
            ws.cell(row=row, column=2, value=label)
            ws.cell(row=row, column=5, value=value).number_format = number_format
        return wb

    def _flat(self, headings=_J_FLAT_HEADINGS, rows=None):
        wb, ws = self._sheet()
        ws.append(list(headings))
        for row in rows or [
            ("J101", "Agriculture", 0.25, "J", "Diploma/Certificates"),
            ("J142", "Education", 0.75, "J", "Associate"),
        ]:
            ws.append(list(row))
            for cell in ws[ws.max_row]:
                cell.number_format = "0%"
        return wb

    _FLAT_MAP = {"J.101": ("CDS-J", "C2"), "J.142": ("CDS-J", "C3")}
    _FLAT_STORED = {"J.101": "0.25", "J.142": "0.75"}

    def _read(self, wb, cell_map=None) -> dict:
        if cell_map is None:
            cell_map = TemplateCellMap(
                {
                    f"J.{base + i}": ("CDS-J", f"{column}{6 + i}")
                    for base, column in ((101, "C"), (141, "D"), (181, "E"))
                    for i in range(len(_J_ROWS))
                },
                row_labels={"CDS-J": {6 + i: label.lower() for i, label in enumerate(_J_ROWS)}},
            )
        with tempfile.NamedTemporaryFile(suffix=".xlsx") as tmp:
            wb.save(tmp.name)
            result = extract(Path(tmp.name), _j_schema(), cell_map)
        return {q: rec["value"] for q, rec in result["values"].items()}

    def _bachelors(self, *values) -> dict:
        return {f"J.{181 + i}": value for i, value in enumerate(values) if value is not None}

    def test_percent_formatted_fractions_are_read_as_percentages(self):
        cells = [(0.0193, "0.0%"), (0.13986013986013987, "0%"), (0, "0.00%"), (1, "0%")]
        for shift in (0, 2):
            with self.subTest(shift=shift):
                self.assertEqual(
                    self._read(self._form(cells, shift=shift)),
                    self._bachelors("1.93%", "13.986013986014%", "0%", "100%"),
                )

    def test_blanks_stay_blank(self):
        cells = [(None, "0.0%"), (0.5, "0.0%"), ("", "0.0%"), (0.5, "0.0%")]
        self.assertEqual(self._read(self._form(cells)), self._bachelors(None, "50%", None, "50%"))

    def test_only_simple_percent_formats_are_converted(self):
        for number_format in (
            "General",
            '0"%"',
            "0\\%",
            "0_%",
            "0*%",
            "0.00;[Red]0%",
            "[>=1]0%;0.00",
            '0%;-0%;"-"',
        ):
            with self.subTest(number_format=number_format):
                cells = [(0.22, number_format), (0, number_format), ("22%", "@"), (None, "General")]
                self.assertEqual(self._read(self._form(cells)), self._bachelors("0.22", "0", "22%"))

    def test_shares_outside_0_to_100_are_left_as_stored(self):
        # A rounded total of 100.4% has no place in the projection, which would
        # drop its number. 100 in a percent cell would read 10000%.
        cells = [(1.04, "0%"), (-0.02, "0%"), (100, "0.00%"), (1.004, "0.0%")]
        self.assertEqual(self._read(self._form(cells)), self._bachelors("1.04", "-0.02", "100", "1.004"))
        cells[3] = (1.0000000000000002, "0%")  # float noise, 1 at Excel's precision
        self.assertEqual(self._read(self._form(cells))["J.184"], "100%")

    def test_award_level_comes_from_the_nearest_heading_row(self):
        cells = [(0.25, "0%")] * 4
        stored = self._bachelors(*["0.25"] * 4)
        certificate, associate, bachelors, cip = _J_HEADINGS
        for name, headings in {
            "none": (),
            "two awards swapped": (certificate, bachelors, associate, cip),
            "column inserted": (certificate, associate, "Prior year", bachelors),
            "moved one right": ("Notes", certificate, associate, bachelors),
            "only one award": (None, None, bachelors, cip),
            "repeated award": (certificate, bachelors, bachelors, cip),
            "count beside percent": (certificate, associate, "Bachelor's Count", "Bachelor's Percent"),
            "extra count column": (certificate, associate, bachelors, "Number of bachelor's"),
        }.items():
            with self.subTest(name):
                self.assertEqual(self._read(self._form(cells, headings=headings)), stored)
        # A second, different heading row takes over from the first.
        wb = self._form(cells)
        for column, heading in ((2, None), (4, bachelors), (5, associate)):
            wb["CDS-J"].cell(row=7, column=column, value=heading)
        values = self._read(wb)
        self.assertEqual([values[f"J.{n}"] for n in (181, 183, 184)], ["25%", "0.25", "0.25"])

    def test_numbers_under_no_heading_beside_the_awards_make_a_row_ambiguous(self):
        wb = self._form([(0.25, "0%")] * 4, headings=_J_HEADINGS[:3])
        wb["CDS-J"]["F7"] = 57
        self.assertEqual(self._read(wb), self._bachelors("25%", "0.25", "25%", "25%"))

    def test_discipline_must_be_printed_once_on_the_row_and_in_the_table(self):
        cells = [(0.25, "0%")] * 4
        wb = self._form(cells, labels=("Agriculture", "Agronomy", "History", _J_ROWS[3]))
        wb["CDS-J"]["A8"] = "Education"
        self.assertEqual(self._read(wb), self._bachelors("25%", "0.25", "0.25", "25%"))
        wb = self._form(cells)
        wb["CDS-J"]["B20"] = "Agriculture"  # the same discipline again below
        self.assertEqual(self._read(wb), self._bachelors("0.25", "25%", "25%", "25%"))

    def test_other_awards_on_the_row_keep_their_own_columns(self):
        wb = self._form([(0.25, "0%")] * 4)
        ws = wb["CDS-J"]
        ws["C6"], ws["D6"], ws["F6"] = 0.5, 12, 0.01
        ws["C6"].number_format = ws["D6"].number_format = ws["F6"].number_format = "0%"
        values = self._read(wb)
        self.assertEqual((values["J.101"], values["J.141"], values["J.181"]), ("50%", "12", "25%"))

    def test_other_sections_keep_the_stored_fraction(self):
        wb = self._form([(0.25, "0%")] * 4)
        wb.create_sheet("CDS-C")["C5"] = 0.785
        wb["CDS-C"]["C5"].number_format = "0.0%"
        self.assertEqual(self._read(wb, {"C.901": ("CDS-C", "C5")}), {"C.901": "0.785"})

    def test_flat_table_is_read_by_question_and_answer_heading(self):
        self.assertEqual(self._read(self._flat(), self._FLAT_MAP), {"J.101": "25%", "J.142": "75%"})

    def test_flat_table_that_does_not_prove_the_answer_is_not_scaled(self):
        certificate, associate = "Diploma/Certificates", "Associate"
        good = ("J142", "Education", 0.75, "J", associate)
        for name, wb in {
            "answer moved right": self._flat(
                ("Question Number", "Question", "Prior", "Answer"),
                [("J101", "Agriculture", 0.25, 0.65), ("J142", "Education", 0.75, 0.65)],
            ),
            "no answer heading": self._flat(("Question Number", "Question", "Value")),
            "two answer headings": self._flat((*_J_FLAT_HEADINGS, "Answer")),
        }.items():
            with self.subTest(name):
                self.assertEqual(self._read(wb, self._FLAT_MAP), self._FLAT_STORED)
        for name, row in {
            "another number": ("J102", "Agriculture", 0.25, "J", certificate),
            "another question": ("J101", "History", 0.25, "J", certificate),
            "another award": ("J101", "Agriculture", 0.25, "J", associate),
        }.items():
            with self.subTest(name):
                self.assertEqual(
                    self._read(self._flat(rows=[row, good]), self._FLAT_MAP), {"J.101": "0.25", "J.142": "75%"}
                )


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
