import unittest
import hashlib
from decimal import Decimal

from tools.browser_backend.project_browser_data import (
    DIRECT_METRIC_ALIASES,
    DIRECT_METRIC_DEFINITIONS,
    FieldDefinition,
    build_projection_rows,
    early_decision_counts_inconsistent,
    metric_field_ids_for_year,
    metric_alias_rows,
    parse_field_value,
    project_document,
    project_document_id,
    replace_projection_rows,
    select_extraction_result,
)


def defs():
    return {
        "2024-25": {
            "C.101": FieldDefinition("2024-25", "C.101", "Men applied", "Admission", "Applications", "Number"),
            "C.102": FieldDefinition("2024-25", "C.102", "Women applied", "Admission", "Applications", "Number"),
            "C.103": FieldDefinition("2024-25", "C.103", "Another gender applied", "Admission", "Applications", "Number"),
            "C.104": FieldDefinition("2024-25", "C.104", "Unknown gender applied", "Admission", "Applications", "Number"),
            "C.105": FieldDefinition("2024-25", "C.105", "Men admitted", "Admission", "Applications", "Number"),
            "C.106": FieldDefinition("2024-25", "C.106", "Women admitted", "Admission", "Applications", "Number"),
            "C.107": FieldDefinition("2024-25", "C.107", "Another gender admitted", "Admission", "Applications", "Number"),
            "C.108": FieldDefinition("2024-25", "C.108", "Unknown gender admitted", "Admission", "Applications", "Number"),
            "C.109": FieldDefinition("2024-25", "C.109", "Men full-time enrolled", "Admission", "Applications", "Number"),
            "C.110": FieldDefinition("2024-25", "C.110", "Men part-time enrolled", "Admission", "Applications", "Number"),
            "C.111": FieldDefinition("2024-25", "C.111", "Women full-time enrolled", "Admission", "Applications", "Number"),
            "C.112": FieldDefinition("2024-25", "C.112", "Women part-time enrolled", "Admission", "Applications", "Number"),
            "C.113": FieldDefinition("2024-25", "C.113", "Another gender full-time enrolled", "Admission", "Applications", "Number"),
            "C.114": FieldDefinition("2024-25", "C.114", "Another gender part-time enrolled", "Admission", "Applications", "Number"),
            "C.115": FieldDefinition("2024-25", "C.115", "Unknown gender full-time enrolled", "Admission", "Applications", "Number"),
            "C.116": FieldDefinition("2024-25", "C.116", "Unknown gender part-time enrolled", "Admission", "Applications", "Number"),
            "C.117": FieldDefinition("2024-25", "C.117", "Total applied", "Admission", "Applications", "Number"),
            "C.118": FieldDefinition("2024-25", "C.118", "Total admitted", "Admission", "Applications", "Number"),
            "C.119": FieldDefinition("2024-25", "C.119", "Total enrolled", "Admission", "Applications", "Number"),
            **{
                f"C.{n}": FieldDefinition("2024-25", f"C.{n}", f"Residency {n}", "Admission", "Applications", "Number")
                for n in range(120, 132)
            },
            "C.201": FieldDefinition("2024-25", "C.201", "Wait list policy", "Admission", "Wait List", "YN"),
            "C.202": FieldDefinition("2024-25", "C.202", "Wait list offered", "Admission", "Wait List", "Number"),
            "C.203": FieldDefinition("2024-25", "C.203", "Wait list accepted", "Admission", "Wait List", "Number"),
            "C.204": FieldDefinition("2024-25", "C.204", "Wait list admitted", "Admission", "Wait List", "Number"),
            "C.2101": FieldDefinition("2024-25", "C.2101", "ED offered", "Admission", "Early Decision", "YN"),
            "C.2104": FieldDefinition("2024-25", "C.2104", "Other ED closing date", "Admission", "Early Decision", "MM-DD"),
            "C.2106": FieldDefinition("2024-25", "C.2106", "ED applicants", "Admission", "Early Decision", "Number"),
            "C.2107": FieldDefinition("2024-25", "C.2107", "ED admitted", "Admission", "Early Decision", "Number"),
            "C.2201": FieldDefinition("2024-25", "C.2201", "EA offered", "Admission", "Early Action", "YN"),
            "C.2206": FieldDefinition("2024-25", "C.2206", "EA restrictive", "Admission", "Early Action", "YN"),
            "C.711": FieldDefinition("2024-25", "C.711", "First generation", "Admission", "Factors", "Text"),
            "C.712": FieldDefinition("2024-25", "C.712", "Legacy", "Admission", "Factors", "Text"),
            "C.713": FieldDefinition("2024-25", "C.713", "Geography", "Admission", "Factors", "Text"),
            "C.714": FieldDefinition("2024-25", "C.714", "State residency", "Admission", "Factors", "Text"),
            "C.718": FieldDefinition("2024-25", "C.718", "Interest", "Admission", "Factors", "Text"),
            "C.1302": FieldDefinition("2024-25", "C.1302", "Application fee", "Admission", "Application", "Number"),
            "C.1305": FieldDefinition("2024-25", "C.1305", "Fee waiver", "Admission", "Application", "YN"),
            "C.901": FieldDefinition("2024-25", "C.901", "Submitting SAT Scores", "Admission", "Profile", "Whole Number or Round to Nearest Tenths"),
        },
        "2025-26": {
            "C.101": FieldDefinition("2025-26", "C.101", "Males applied", "Admission", "Applications", "Number"),
            "C.102": FieldDefinition("2025-26", "C.102", "Females applied", "Admission", "Applications", "Number"),
            "C.103": FieldDefinition("2025-26", "C.103", "Unknown sex applied", "Admission", "Applications", "Number"),
            "C.104": FieldDefinition("2025-26", "C.104", "Males admitted", "Admission", "Applications", "Number"),
            "C.105": FieldDefinition("2025-26", "C.105", "Females admitted", "Admission", "Applications", "Number"),
            "C.106": FieldDefinition("2025-26", "C.106", "Unknown sex admitted", "Admission", "Applications", "Number"),
            "C.107": FieldDefinition("2025-26", "C.107", "Males enrolled", "Admission", "Applications", "Number"),
            "C.108": FieldDefinition("2025-26", "C.108", "Females enrolled", "Admission", "Applications", "Number"),
            "C.109": FieldDefinition("2025-26", "C.109", "Unknown sex enrolled", "Admission", "Applications", "Number"),
            "C.110": FieldDefinition("2025-26", "C.110", "Males full-time enrolled", "Admission", "Applications", "Number"),
            "C.111": FieldDefinition("2025-26", "C.111", "Males part-time enrolled", "Admission", "Applications", "Number"),
            "C.112": FieldDefinition("2025-26", "C.112", "Females full-time enrolled", "Admission", "Applications", "Number"),
            "C.113": FieldDefinition("2025-26", "C.113", "Females part-time enrolled", "Admission", "Applications", "Number"),
            "C.114": FieldDefinition("2025-26", "C.114", "Unknown sex full-time enrolled", "Admission", "Applications", "Number"),
            "C.115": FieldDefinition("2025-26", "C.115", "Unknown sex part-time enrolled", "Admission", "Applications", "Number"),
            "C.116": FieldDefinition("2025-26", "C.116", "Applied", "Admission", "Applications", "Number"),
            "C.117": FieldDefinition("2025-26", "C.117", "Admitted", "Admission", "Applications", "Number"),
            "C.118": FieldDefinition("2025-26", "C.118", "Enrolled", "Admission", "Applications", "Number"),
            "C.119": FieldDefinition("2025-26", "C.119", "Applied in-state", "Admission", "Applications", "Number"),
            "C.120": FieldDefinition("2025-26", "C.120", "Admitted in-state", "Admission", "Applications", "Number"),
            "C.121": FieldDefinition("2025-26", "C.121", "Enrolled in-state", "Admission", "Applications", "Number"),
            "C.122": FieldDefinition("2025-26", "C.122", "Applied out-of-state", "Admission", "Applications", "Number"),
            "C.123": FieldDefinition("2025-26", "C.123", "Admitted out-of-state", "Admission", "Applications", "Number"),
            "C.124": FieldDefinition("2025-26", "C.124", "Enrolled out-of-state", "Admission", "Applications", "Number"),
            "C.125": FieldDefinition("2025-26", "C.125", "Applied international", "Admission", "Applications", "Number"),
            "C.126": FieldDefinition("2025-26", "C.126", "Admitted international", "Admission", "Applications", "Number"),
            "C.127": FieldDefinition("2025-26", "C.127", "Enrolled international", "Admission", "Applications", "Number"),
            "C.128": FieldDefinition("2025-26", "C.128", "Applied unknown residency", "Admission", "Applications", "Number"),
            "C.129": FieldDefinition("2025-26", "C.129", "Admitted unknown residency", "Admission", "Applications", "Number"),
            "C.130": FieldDefinition("2025-26", "C.130", "Enrolled unknown residency", "Admission", "Applications", "Number"),
            "C.201": FieldDefinition("2025-26", "C.201", "Wait list policy", "Admission", "Wait List", "YesNo"),
            "C.202": FieldDefinition("2025-26", "C.202", "Wait list offered", "Admission", "Wait List", "Number"),
            "C.203": FieldDefinition("2025-26", "C.203", "Wait list accepted", "Admission", "Wait List", "Number"),
            "C.204": FieldDefinition("2025-26", "C.204", "Wait list admitted", "Admission", "Wait List", "Number"),
            "C.2101": FieldDefinition("2025-26", "C.2101", "ED offered", "Admission", "Early Decision", "YesNo"),
            "C.2106": FieldDefinition("2025-26", "C.2106", "Other ED closing month", "Admission", "Early Decision", "MM"),
            "C.2110": FieldDefinition("2025-26", "C.2110", "ED applicants", "Admission", "Early Decision", "Number"),
            "C.2111": FieldDefinition("2025-26", "C.2111", "ED admitted", "Admission", "Early Decision", "Number"),
            "C.2201": FieldDefinition("2025-26", "C.2201", "EA offered", "Admission", "Early Action", "YesNo"),
            "C.2206": FieldDefinition("2025-26", "C.2206", "EA restrictive", "Admission", "Early Action", "YesNo"),
            "C.711": FieldDefinition("2025-26", "C.711", "First generation", "Admission", "Factors", "Text"),
            "C.712": FieldDefinition("2025-26", "C.712", "Legacy", "Admission", "Factors", "Text"),
            "C.713": FieldDefinition("2025-26", "C.713", "Geography", "Admission", "Factors", "Text"),
            "C.714": FieldDefinition("2025-26", "C.714", "State residency", "Admission", "Factors", "Text"),
            "C.718": FieldDefinition("2025-26", "C.718", "Interest", "Admission", "Factors", "Text"),
            "C.1302": FieldDefinition("2025-26", "C.1302", "Application fee", "Admission", "Application", "Number"),
            "C.1305": FieldDefinition("2025-26", "C.1305", "Fee waiver", "Admission", "Application", "YesNo"),
            "C.901": FieldDefinition("2025-26", "C.901", "Percent Submitting SAT Scores", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.902": FieldDefinition("2025-26", "C.902", "Percent Submitting ACT Scores", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.905": FieldDefinition("2025-26", "C.905", "SAT Composite: 25th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.906": FieldDefinition("2025-26", "C.906", "SAT Composite: 50th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.907": FieldDefinition("2025-26", "C.907", "SAT Composite: 75th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.908": FieldDefinition("2025-26", "C.908", "SAT EBRW: 25th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.909": FieldDefinition("2025-26", "C.909", "SAT EBRW: 50th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.910": FieldDefinition("2025-26", "C.910", "SAT EBRW: 75th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.911": FieldDefinition("2025-26", "C.911", "SAT Math: 25th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.912": FieldDefinition("2025-26", "C.912", "SAT Math: 50th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.913": FieldDefinition("2025-26", "C.913", "SAT Math: 75th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.914": FieldDefinition("2025-26", "C.914", "ACT Composite: 25th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.915": FieldDefinition("2025-26", "C.915", "ACT Composite: 50th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "C.916": FieldDefinition("2025-26", "C.916", "ACT Composite: 75th Percentile", "Admission", "Profile", "Whole Number or Round to Nearest Tenth"),
            "B.2203": FieldDefinition("2025-26", "B.2203", "Retention percentage", "Enrollment", "Retention", "Whole Number or Round to Nearest Tenth"),
        }
    }


def defs_2026():
    """defs() plus a 2026-27 year: the 2025-26 fields renumbered nowhere, and the new C1 Total row by sex."""
    out = defs()
    fields = {
        field_id: FieldDefinition("2026-27", field_id, d.field_label, d.section, d.subsection, d.value_kind_hint)
        for field_id, d in out["2025-26"].items()
    }
    for field_id, label in (("C.1T01", "Applied total (by sex)"), ("C.1T02", "Admitted total (by sex)"), ("C.1T03", "Enrolled total (by sex)")):
        fields[field_id] = FieldDefinition("2026-27", field_id, label, "Admission", "Applications", "Number")
    out["2026-27"] = fields
    return out


def doc(**overrides):
    base = {
        "document_id": "00000000-0000-0000-0000-000000000001",
        "school_id": "example",
        "school_name": "Example College",
        "sub_institutional": None,
        "ipeds_id": "123456",
        "canonical_year": "2024-25",
        "source_format": "pdf_fillable",
        "data_quality_flag": None,
        "source_sha256": "sha-A",
    }
    base.update(overrides)
    return base


def artifact(
    producer="tier2_acroform",
    values=None,
    kind="canonical",
    created_at="2026-01-01T00:00:00Z",
    producer_version="0.1.0",
    notes_extra=None,
    schema_version="2025-26",
):
    notes = {"values": values or {}, "source_sha256": "sha-A"}
    if notes_extra:
        notes.update(notes_extra)
    return {
        "id": f"{producer}-{kind}",
        "document_id": "00000000-0000-0000-0000-000000000001",
        "kind": kind,
        "producer": producer,
        "producer_version": producer_version,
        "schema_version": schema_version,
        "created_at": created_at,
        "notes": notes,
    }


class FakeResult:
    def __init__(self, data=None):
        self.data = data


class FakeQuery:
    def __init__(self, data=None):
        self.data = data

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def execute(self):
        return FakeResult(self.data)


class FakeRpcClient:
    def __init__(self):
        self.calls = []

    def rpc(self, name, params):
        self.calls.append((name, params))
        return FakeQuery()


class FakeTableClient:
    def __init__(self, table_data):
        self.table_data = table_data

    def table(self, name):
        return FakeQuery(self.table_data.get(name, []))


class RecordingClient:
    """Records RPCs and table writes; `facts` is the set of UNITIDs that have ipeds_current_facts rows."""

    def __init__(self, facts=(), docs=()):
        self.facts = set(facts)
        self.rpcs = []
        self.updates = []
        self.fact_lookups = []

    def rpc(self, name, params):
        self.rpcs.append((name, params))
        return FakeQuery()

    def table(self, name):
        client = self
        query = FakeQuery([])
        if name == "ipeds_current_facts":
            state = {}
            real_eq = query.eq

            def eq(col, val):
                state["id"] = val
                client.fact_lookups.append(val)
                query.data = [{"ipeds_id": val}] if val in client.facts else []
                return real_eq(col, val)

            query.eq = eq
        elif name == "school_browser_rows":
            def update(values):
                entry = {"values": values}
                client.updates.append(entry)
                query.eq = lambda col, val: (entry.update(where=(col, val)) or query)
                return query

            query.update = update
        return query


class BrowserProjectionTests(unittest.TestCase):
    def test_direct_aliases_exclude_derived_metrics(self):
        aliases = metric_alias_rows(defs())
        names = {row["canonical_metric"] for row in aliases}
        self.assertEqual(names, set(DIRECT_METRIC_ALIASES))
        self.assertNotIn("acceptance_rate", names)
        self.assertNotIn("yield_rate", names)
        self.assertIn("sat_composite_p50", names)
        self.assertIn("act_composite_p75", names)

        fields, browser = build_projection_rows(
            doc(),
            [
                artifact(values={
                    "C.116": {"value": "100"},
                    "C.117": {"value": "20"},
                    "C.118": {"value": "10"},
                })
            ],
            defs(),
        )
        field_metrics = {row["canonical_metric"] for row in fields if row["canonical_metric"]}
        self.assertEqual(field_metrics, {"applied", "admitted", "first_year_enrolled"})
        self.assertEqual(browser["acceptance_rate"], "0.200000")
        self.assertEqual(browser["yield_rate"], "0.500000")

    def test_impossible_derived_rates_are_omitted_from_browser_row(self):
        _fields, browser = build_projection_rows(
            doc(),
            [
                artifact(values={
                    "C.116": {"value": "100"},
                    "C.117": {"value": "120"},
                    "C.118": {"value": "240"},
                })
            ],
            defs(),
        )

        # Admitted > applied and enrolled > admitted cannot both be true of
        # one funnel; the rows cannot say which side is wrong, so the browser
        # row publishes neither (issue #281).
        self.assertIsNone(browser["applied"])
        self.assertIsNone(browser["admitted"])
        self.assertIsNone(browser["enrolled_first_year"])
        self.assertIsNone(browser["acceptance_rate"])
        self.assertIsNone(browser["yield_rate"])

    def test_zero_admitted_or_enrolled_omits_derived_rates(self):
        _fields, browser = build_projection_rows(
            doc(),
            [
                artifact(values={
                    "C.116": {"value": "2477"},
                    "C.117": {"value": "0"},
                    "C.118": {"value": "836"},
                })
            ],
            defs(),
        )
        self.assertIsNone(browser["acceptance_rate"])
        self.assertIsNone(browser["yield_rate"])

    def test_2025_admissions_metrics_fall_back_to_gender_split_components(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(values={
                    "C.101": {"value": "22,819"},
                    "C.102": {"value": "27,445"},
                    "C.103": {"value": "0"},
                    "C.104": {"value": "1,189"},
                    "C.105": {"value": "1,198"},
                    "C.106": {"value": "0"},
                    "C.107": {"value": "799"},
                    "C.108": {"value": "834"},
                    "C.109": {"value": "0"},
                })
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 50264)
        self.assertEqual(browser["admitted"], 2387)
        self.assertEqual(browser["enrolled_first_year"], 1633)
        self.assertEqual(browser["acceptance_rate"], "0.047489")
        self.assertEqual(browser["yield_rate"], "0.684122")

    def test_part_time_blanks_cannot_supply_enrollment_or_yield(self):
        for parts, expected in [({}, None), ({"C.111": 0}, None),
                                ({"C.107": 40, "C.108": 50, "C.111": 0, "C.113": 0}, None),
                                ({"C.111": 0, "C.113": 0}, 90),
                                ({"C.111": 0, "C.113": 1, "C.114": 3}, None),
                                ({"C.118": 93}, 93)]:
            values = {"C.116": 400, "C.117": 150, "C.110": 40, "C.112": 50, **parts}
            fields = {k: {"value": str(v)} for k, v in values.items()}
            if expected is None:
                flag = next(k for k in ("C.107", "C.114", "C.112") if k in fields)
                fields[flag]["incomplete_enrollment"] = True
            _, browser = build_projection_rows(doc(canonical_year="2025-26"),
                [artifact(producer="tier4_docling", values=fields)],
                defs())
            self.assertEqual(browser["enrolled_first_year"], expected, parts)
            self.assertEqual(browser["yield_rate"] is None, expected is None, parts)
            self.assertEqual(browser["admitted"], 150)

    def test_a_sum_of_one_sex_does_not_stand_in_for_a_missing_total(self):
        # UPenn 2024-25: the enrolled total and the women's rows were not read, and the men's rows alone
        # (1,108 of 2,395) were published as first-year enrollment. Marshall 2024-25: men admitted as admitted.
        _fields, browser = build_projection_rows(
            doc(canonical_year="2024-25"),
            [
                artifact(schema_version="2024-25", values={
                    "C.101": {"value": "2,826"}, "C.102": {"value": "3,991"},
                    "C.105": {"value": "2,699"},
                    "C.109": {"value": "1,100"}, "C.110": {"value": "8"},
                })
            ],
            defs(),
        )
        self.assertEqual(browser["applied"], 6817)          # men and women: a sum is fine
        self.assertIsNone(browser["admitted"])               # men only
        self.assertIsNone(browser["enrolled_first_year"])    # men only, full- and part-time

        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [artifact(values={"C.101": {"value": "932"}, "C.105": {"value": "237"},
                              "C.110": {"value": "107"}, "C.113": {"value": "1"}})],
            defs(),
        )
        self.assertIsNone(browser["applied"])                # men only
        self.assertIsNone(browser["admitted"])               # women only
        self.assertEqual(browser["enrolled_first_year"], 108)  # a men's row and a women's row

    def test_a_single_sex_college_keeps_its_figures(self):
        # A women's college whose men rows are 0, and one whose men rows are empty but whose total was read.
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [artifact(values={"C.101": {"value": "0"}, "C.102": {"value": "4,100"},
                              "C.104": {"value": "0"}, "C.105": {"value": "1,900"}})],
            defs(),
        )
        self.assertEqual((browser["applied"], browser["admitted"]), (4100, 1900))

        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [artifact(values={"C.102": {"value": "4,100"}, "C.116": {"value": "4,100"},
                              "C.105": {"value": "1,900"}, "C.117": {"value": "1,900"}})],
            defs(),
        )
        self.assertEqual((browser["applied"], browser["admitted"]), (4100, 1900))

        # 2024-25, a men's college: women rows empty, total read.
        _fields, browser = build_projection_rows(
            doc(canonical_year="2024-25"),
            [artifact(schema_version="2024-25", values={"C.101": {"value": "2,496"}, "C.117": {"value": "2,496"}})],
            defs(),
        )
        self.assertEqual(browser["applied"], 2496)

    def test_2025_zero_total_fields_defer_to_positive_gender_components(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(values={
                    "C.101": {"value": "100"},
                    "C.102": {"value": "120"},
                    "C.104": {"value": "10"},
                    "C.105": {"value": "12"},
                    "C.116": {"value": "0"},
                    "C.117": {"value": "0"},
                })
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 220)
        self.assertEqual(browser["admitted"], 22)
        self.assertEqual(browser["acceptance_rate"], "0.100000")

    def test_2025_total_smaller_than_gender_component_uses_gender_sum(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(values={
                    "C.101": {"value": "2496"},
                    "C.104": {"value": "1424"},
                    "C.107": {"value": "264"},
                    "C.116": {"value": "911"},
                    "C.117": {"value": "657"},
                    "C.118": {"value": "185"},
                    "C.119": {"value": "741"},
                    "C.120": {"value": "519"},
                    "C.121": {"value": "56"},
                    "C.122": {"value": "844"},
                    "C.123": {"value": "248"},
                    "C.124": {"value": "23"},
                    "C.125": {"value": "2496"},
                    "C.126": {"value": "1424"},
                    "C.127": {"value": "264"},
                })
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 2496)
        self.assertEqual(browser["admitted"], 1424)
        self.assertEqual(browser["enrolled_first_year"], 264)
        self.assertEqual(browser["acceptance_rate"], "0.570513")
        self.assertEqual(browser["yield_rate"], "0.185393")

    def test_2025_residency_shift_fingerprint_uses_gender_sum(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(values={
                    "C.101": {"value": "5000"},
                    "C.102": {"value": "4958"},
                    "C.104": {"value": "2000"},
                    "C.105": {"value": "1900"},
                    "C.116": {"value": "8120"},
                    "C.117": {"value": "2500"},
                    "C.119": {"value": "1688"},
                    "C.120": {"value": "900"},
                    "C.122": {"value": "150"},
                    "C.123": {"value": "500"},
                    "C.125": {"value": "9958"},
                    "C.126": {"value": "3900"},
                })
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 9958)
        self.assertEqual(browser["admitted"], 3900)

    def test_2025_duplicate_gender_counts_do_not_replace_matching_total(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(values={
                    "C.101": {"value": "2070"},
                    "C.102": {"value": "2070"},
                    "C.104": {"value": "500"},
                    "C.105": {"value": "500"},
                    "C.116": {"value": "2070"},
                    "C.117": {"value": "500"},
                })
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 2070)
        self.assertEqual(browser["admitted"], 500)

    def test_sat_act_promoted_fields_project_to_browser_columns(self):
        fields, browser = build_projection_rows(
            doc(),
            [
                artifact(values={
                    "C.901": {"value": "58%"},
                    "C.902": {"value": "31"},
                    "C.905": {"value": "1400"},
                    "C.906": {"value": "1450.0"},
                    "C.907": {"value": "1500"},
                    "C.914": {"value": "32"},
                    "C.915": {"value": "34"},
                    "C.916": {"value": "35"},
                })
            ],
            defs(),
        )
        metrics = {row["canonical_metric"]: row for row in fields if row["canonical_metric"]}
        self.assertEqual(metrics["sat_submit_rate"]["value_num"], "0.58")
        self.assertEqual(metrics["act_submit_rate"]["value_num"], "0.31")
        self.assertEqual(metrics["sat_composite_p50"]["value_num"], "1450.0")
        self.assertEqual(browser["sat_submit_rate"], "0.58")
        self.assertEqual(browser["act_submit_rate"], "0.31")
        self.assertEqual(browser["sat_composite_p25"], 1400)
        self.assertEqual(browser["sat_composite_p50"], 1450)
        self.assertEqual(browser["sat_composite_p75"], 1500)
        self.assertEqual(browser["act_composite_p25"], 32)
        self.assertEqual(browser["act_composite_p50"], 34)
        self.assertEqual(browser["act_composite_p75"], 35)

    def test_2024_admissions_metrics_derive_from_gender_split_fields(self):
        fields, browser = build_projection_rows(
            doc(canonical_year="2024-25"),
            [
                artifact(
                    schema_version="2024-25",
                    values={
                        "C.101": {"value": "10"},
                        "C.102": {"value": "20"},
                        "C.103": {"value": "3"},
                        "C.104": {"value": "2"},
                        "C.105": {"value": "5"},
                        "C.106": {"value": "10"},
                        "C.107": {"value": "1"},
                        "C.108": {"value": "1"},
                        "C.109": {"value": "2"},
                        "C.110": {"value": "1"},
                        "C.111": {"value": "4"},
                        "C.112": {"value": "1"},
                        "C.113": {"value": "1"},
                        "C.114": {"value": "0"},
                        "C.115": {"value": "1"},
                        "C.116": {"value": "0"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 35)
        self.assertEqual(browser["admitted"], 17)
        self.assertEqual(browser["enrolled_first_year"], 10)
        self.assertEqual(browser["acceptance_rate"], "0.485714")
        self.assertEqual(browser["yield_rate"], "0.588235")
        by_field = {row["field_id"]: row for row in fields}
        self.assertEqual(by_field["C.103"]["equivalence_kind"], "unmapped")
        self.assertIsNone(by_field["C.103"]["canonical_field_id"])

    def test_2024_admissions_derived_metrics_treat_missing_split_components_as_zero(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2024-25"),
            [
                artifact(
                    schema_version="2024-25",
                    values={
                        "C.101": {"value": "10"},
                        "C.102": {"value": "20"},
                        "C.105": {"value": "5"},
                        "C.106": {"value": "10"},
                        "C.109": {"value": "2"},
                        "C.111": {"value": "4"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 30)
        self.assertEqual(browser["admitted"], 15)
        self.assertEqual(browser["enrolled_first_year"], 6)

    def test_2024_total_smaller_than_a_reported_component_uses_component_sum(self):
        # University of Akron 2024-25: gender rows 8,876 and 9,071 with a
        # misread total of 6,477 and two components missing.
        _fields, browser = build_projection_rows(
            doc(canonical_year="2024-25"),
            [
                artifact(
                    schema_version="2024-25",
                    values={
                        "C.101": {"value": "8876"},
                        "C.102": {"value": "9071"},
                        "C.117": {"value": "6477"},
                        "C.105": {"value": "4962"},
                        "C.106": {"value": "5736"},
                        "C.108": {"value": "21"},
                        "C.118": {"value": "921"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 17947)
        self.assertEqual(browser["admitted"], 10719)

    def _project(self, year, values):
        definitions = defs()
        for field_id, label in (
            ("H.201", "Full-time first-year students"),
            ("H.214", "All full-time undergraduates"),
            ("H.202", "First-year students who applied for aid"),
            ("H.401", "Graduating class size"),
            ("H.501", "Graduates who borrowed"),
            ("C.2106", "ED field 2106"),
            ("C.2107", "ED field 2107"),
            ("C.2110", "ED applicants"),
            ("C.2111", "ED admitted"),
        ):
            definitions[year].setdefault(
                field_id, FieldDefinition(year, field_id, label, "Section", "Subsection", "Number")
            )
        fields, browser = build_projection_rows(
            doc(canonical_year=year),
            [artifact(schema_version=year, values={k: {"value": v} for k, v in values.items()})],
            definitions,
        )
        return {row["field_id"]: row for row in fields}, browser

    def _project_with_hints(self, hints, values, year="2025-26"):
        definitions = defs()
        for field_id, hint in hints.items():
            definitions[year][field_id] = FieldDefinition(
                year, field_id, "A. Any loan program", "Financial Aid", "Aid", hint
            )
        fields, _browser = build_projection_rows(
            doc(canonical_year=year),
            [artifact(schema_version=year, values={k: {"value": v} for k, v in values.items()})],
            definitions,
        )
        return {row["field_id"]: row for row in fields}

    def test_dollar_format_hint_types_a_bare_number_as_currency(self):
        # Duke 2024-25 H.210 was stored as the text "76028" with no number.
        fields = self._project_with_hints(
            {"H.210": "Nearest $1", "H.211": "Nearest $1", "H.212": "Nearest $1"},
            {"H.210": "76028", "H.211": "$ 61,250", "H.212": "Nearest $1"},
        )
        self.assertEqual(fields["H.210"]["value_kind"], "currency")
        self.assertEqual(fields["H.210"]["value_num"], "76028")
        self.assertEqual(fields["H.210"]["value_status"], "reported")
        self.assertEqual(fields["H.211"]["value_num"], "61250")
        # The template's own format label is not an answer.
        self.assertEqual(fields["H.212"]["value_status"], "parse_error")
        self.assertIsNone(fields["H.212"]["value_num"])

    def test_percent_format_hint_stores_one_scale(self):
        # H.506 arrived as "56", "56%" and ".56" depending on the file.
        fields = self._project_with_hints(
            {"H.506": "Nearest 1%", "H.507": "Nearest 1%", "H.508": "Nearest 1%", "H.509": "Nearest 1%"},
            {"H.506": "56", "H.507": "56%", "H.508": ".56", "H.509": "0.56"},
        )
        for field_id in ("H.506", "H.507", "H.508", "H.509"):
            self.assertEqual(fields[field_id]["value_kind"], "percent")
            self.assertEqual(fields[field_id]["value_status"], "reported")
            self.assertEqual(Decimal(fields[field_id]["value_num"]), Decimal("0.56"))

    def test_average_award_in_the_millions_is_not_published(self):
        # Harvard 2025-26: H.605 held the H.606 total. Worcester State 2025-26:
        # H.210 held a column total.
        fields = self._project_with_hints(
            {"H.605": "Nearest $1", "H.606": "Nearest $1", "H.210": "Nearest $1", "H.211": "Nearest $1"},
            {"H.605": "66826244", "H.606": "66826244", "H.210": "14924610.5", "H.211": "83513"},
        )
        self.assertEqual(fields["H.605"]["value_status"], "parse_error")
        self.assertIsNone(fields["H.605"]["value_num"])
        self.assertEqual(fields["H.210"]["value_status"], "parse_error")
        # A total is allowed to be large, and a real average is kept.
        self.assertEqual(fields["H.606"]["value_status"], "reported")
        self.assertEqual(fields["H.211"]["value_num"], "83513")

    def test_hundredths_format_hint_is_a_number(self):
        fields = self._project_with_hints(
            {"C.1201": "Round to Nearest Hundredths", "C.1202": "Round to Nearest Hundredths"},
            {"C.1201": "3.85", "C.1202": "No minimum required"},
        )
        self.assertEqual(fields["C.1201"]["value_kind"], "number")
        self.assertEqual(fields["C.1201"]["value_num"], "3.85")
        self.assertEqual(fields["C.1202"]["value_status"], "parse_error")

    def test_ed_counts_read_from_a_date_are_not_published(self):
        # UNC 2025-26: a 3/15 date landed in the two Early Decision count cells.
        fields, browser = self._project(
            "2025-26", {"C.116": "76247", "C.117": "14000", "C.2110": "3", "C.2111": "15"}
        )
        for field_id in ("C.2110", "C.2111"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error")
            self.assertIsNone(fields[field_id]["value_num"])
        self.assertIsNone(browser["ed_applicants"])
        self.assertIsNone(browser["ed_admitted"])
        self.assertEqual(browser["applied"], 76247)

    def test_c1_total_row_funnel_that_cannot_be_true_is_not_published(self):
        # Salisbury 2024-25: applied total 299 beside 7,737 admitted.
        fields, browser = self._project(
            "2024-25",
            {"C.101": "3663", "C.102": "5182", "C.117": "299", "C.118": "7737", "C.119": "16"},
        )
        for field_id in ("C.117", "C.118"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error")
            self.assertIsNone(fields[field_id]["value_num"])
        # With admitted already blamed, a small enrolled count is not also
        # flagged for the 1% yield rule (it is the browser row that clears it).
        self.assertEqual(fields["C.119"]["value_status"], "reported")
        # The gender rows are consistent with each other and stay published.
        self.assertEqual(fields["C.101"]["value_status"], "reported")

    def test_c1_total_row_with_consistent_funnel_is_kept(self):
        # Lenoir-Rhyne 2024-25 after the extraction fix: 3661 / 3100 / 341.
        fields, browser = self._project(
            "2024-25",
            {"C.101": "1656", "C.102": "2005", "C.105": "1402", "C.106": "1698",
             "C.117": "3661", "C.118": "3100", "C.119": "341"},
        )
        for field_id in ("C.117", "C.118", "C.119"):
            self.assertEqual(fields[field_id]["value_status"], "reported")
        self.assertEqual(browser["applied"], 3661)
        self.assertEqual(browser["admitted"], 3100)

    def test_c1_zero_admitted_beside_enrolled_flags_only_the_zero(self):
        # Akron 2025-26: admitted total 0 beside 2,169 enrolled; the enrolled
        # count is the one the school filled in.
        fields, _browser = self._project(
            "2025-26", {"C.116": "0", "C.117": "0", "C.118": "2169"}
        )
        self.assertEqual(fields["C.117"]["value_status"], "parse_error")
        self.assertEqual(fields["C.118"]["value_status"], "reported")
        self.assertEqual(fields["C.118"]["value_num"], "2169")

    def test_c1_men_admitted_over_men_applied_is_not_published(self):
        # San Jose State 2024-25: the residency row landed in the gender rows.
        fields, _browser = self._project(
            "2024-25",
            {"C.101": "18545", "C.102": "18464", "C.105": "31419", "C.106": "29918", "C.103": "123"},
        )
        for field_id in ("C.101", "C.105", "C.102", "C.106"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error")
        self.assertEqual(fields["C.103"]["value_status"], "reported")

    def test_c1_men_and_women_rows_in_order_are_kept(self):
        # UNC 2025-26: 31,665 men applied, 5,305 admitted.
        fields, _browser = self._project(
            "2025-26",
            {"C.101": "31665", "C.102": "44582", "C.104": "5305", "C.105": "7446"},
        )
        for field_id in ("C.101", "C.102", "C.104", "C.105"):
            self.assertEqual(fields[field_id]["value_status"], "reported")

    def test_browser_funnel_admitted_over_applied_is_cleared(self):
        # San Jose State 2024-25 browser row: 37,132 applied, 62,266 admitted.
        _fields, browser = self._project(
            "2024-25",
            {"C.101": "18545", "C.102": "18464", "C.103": "123", "C.105": "31419",
             "C.106": "29918", "C.107": "929", "C.109": "2261", "C.111": "2140"},
        )
        self.assertIsNone(browser["applied"])
        self.assertIsNone(browser["admitted"])
        self.assertIsNone(browser["acceptance_rate"])
        self.assertEqual(browser["enrolled_first_year"], 4401)

    def test_browser_funnel_clears_only_the_total_its_rows_do_not_back(self):
        # Missouri 2024-25: the men-applied cell holds its own label and the
        # printed applied total (14,068) is women plus unknown, beside 19,218
        # admitted. The admitted rows by sex add up to 19,218, so admitted
        # and yield stand; applied and the acceptance rate do not.
        _fields, browser = self._project(
            "2024-25",
            {"C.101": "Total first-time, first-year men who applied", "C.102": "14037",
             "C.103": "0", "C.104": "31", "C.105": "7933", "C.106": "11271",
             "C.107": "0", "C.108": "14", "C.109": "2592", "C.110": "18",
             "C.111": "3323", "C.112": "18", "C.113": "0", "C.114": "0",
             "C.115": "2", "C.116": "0", "C.117": "14068", "C.118": "19218",
             "C.119": "5953"},
        )
        self.assertIsNone(browser["applied"])
        self.assertIsNone(browser["acceptance_rate"])
        self.assertEqual(browser["admitted"], 19218)
        self.assertEqual(browser["enrolled_first_year"], 5953)
        self.assertEqual(browser["yield_rate"], "0.309762")

    def test_browser_funnel_keeps_applied_when_only_applied_is_backed(self):
        # The mirror case: applied is its rows' sum, admitted is not.
        _fields, browser = self._project(
            "2025-26",
            {"C.101": "4000", "C.102": "5000", "C.103": "0", "C.116": "9000",
             "C.105": "2000", "C.117": "12000"},
        )
        self.assertEqual(browser["applied"], 9000)
        self.assertIsNone(browser["admitted"])
        self.assertIsNone(browser["acceptance_rate"])

    def test_2024_25_printed_total_stands_when_no_row_by_sex_was_read(self):
        # UCLA 2024-25: enrolled rows by status were blank; the printed
        # enrolled total (6,610) was the only enrolled figure read.
        _fields, browser = self._project(
            "2024-25", {"C.117": "146276", "C.118": "13114", "C.119": "6610"}
        )
        self.assertEqual(browser["enrolled_first_year"], 6610)
        self.assertEqual(browser["yield_rate"], "0.504041")

    def test_2024_25_printed_zero_total_is_not_a_count(self):
        _fields, browser = self._project(
            "2024-25", {"C.117": "18722", "C.118": "4056", "C.119": "0"}
        )
        self.assertIsNone(browser["enrolled_first_year"])

    def test_component_fallback_skips_a_group_of_blank_zeros(self):
        # Montana 2025-26: the total and the unknown-sex enrolled row read 0;
        # the full-time and part-time rows by sex hold the class (1,502).
        _fields, browser = self._project(
            "2025-26",
            {"C.116": "9080", "C.117": "8643", "C.118": "0", "C.109": "0",
             "C.110": "586", "C.111": "50", "C.112": "803", "C.113": "63",
             "C.114": "0", "C.115": "0"},
        )
        self.assertEqual(browser["enrolled_first_year"], 1502)

    def test_browser_funnel_enrolled_over_admitted_is_cleared(self):
        # MIT 2024-25 (tier6_html): 29,278 enrolled beside 1,658 admitted.
        _fields, browser = self._project(
            "2025-26", {"C.116": "26791", "C.117": "1658", "C.118": "29278"}
        )
        self.assertEqual(browser["applied"], 26791)
        self.assertIsNone(browser["admitted"])
        self.assertIsNone(browser["enrolled_first_year"])

    def test_browser_funnel_zero_class_beside_thousands_of_admits(self):
        # UNC 2025-26: enrolled 0 beside 12,751 admitted.
        _fields, browser = self._project(
            "2025-26", {"C.116": "76247", "C.117": "12751", "C.118": "0"}
        )
        self.assertEqual(browser["admitted"], 12751)
        self.assertIsNone(browser["enrolled_first_year"])
        self.assertIsNone(browser["yield_rate"])

    def test_browser_funnel_real_low_yield_is_kept(self):
        # Manhattan College 2025-26: 464 enrolled of 11,970 admitted (3.9%),
        # the lowest real yield among the 762 published rows.
        _fields, browser = self._project(
            "2025-26", {"C.116": "14570", "C.117": "11970", "C.118": "464"}
        )
        self.assertEqual(browser["enrolled_first_year"], 464)
        self.assertIsNotNone(browser["yield_rate"])

    def _project_labeled(self, year, specs, values):
        """specs: {field_id: (label, value_type)}"""
        definitions = defs()
        for field_id, (label, hint) in specs.items():
            definitions[year][field_id] = FieldDefinition(
                year, field_id, label, "Section", "Subsection", hint
            )
        fields, _browser = build_projection_rows(
            doc(canonical_year=year),
            [artifact(schema_version=year, values={k: {"value": v} for k, v in values.items()})],
            definitions,
        )
        return {row["field_id"]: row for row in fields}

    def test_excel_serial_in_a_date_field_is_converted(self):
        # Austin Peay 2024-25 printed its spreadsheet dates as serials.
        fields = self._project_labeled(
            "2024-25",
            {
                "D.904": ("Summer", "MM-DD"),
                "G.003": ("Approximate date when final costs of attendance will be available", "MM-DD"),
                "H.901": ("Priority date for filing required financial aid forms:", "MM-DD"),
                "C.8E": ("Latest date by which SAT or ACT scores must be received for fall-term admission", "YN"),
                "D.905": ("Fall", "MM-DD"),
                "D.906": ("Spring", "MM-DD"),
            },
            {"D.904": "45437", "G.003": "45869", "H.901": "45931", "C.8E": "45509",
             "D.905": "3/15", "D.906": "99999"},
        )
        self.assertEqual(fields["D.904"]["value_text"], "2024-05-25")
        self.assertEqual(fields["G.003"]["value_text"], "2025-07-31")
        self.assertEqual(fields["H.901"]["value_text"], "2025-10-01")
        self.assertEqual(fields["C.8E"]["value_text"], "2024-08-05")
        for field_id in ("D.904", "G.003", "H.901", "C.8E"):
            self.assertEqual(fields[field_id]["value_status"], "reported")
        # A written date is left as the school wrote it.
        self.assertEqual(fields["D.905"]["value_text"], "3/15")
        # A 5-digit number outside the CDS window is left as the school wrote it.
        self.assertEqual(fields["D.906"]["value_text"], "99999")
        self.assertEqual(fields["D.906"]["value_status"], "reported")

    def test_serial_one_year_before_the_cds_year_converts(self):
        # A 2024-25 form lists early-decision deadlines in November 2023.
        fields = self._project_labeled(
            "2024-25", {"D.904": ("Summer", "MM-DD")}, {"D.904": "45231"}
        )
        self.assertEqual(fields["D.904"]["value_text"], "2023-11-01")

    def test_numeric_cell_with_date_in_its_label_is_not_a_date(self):
        # Texas A&M 2025-26 B.2202: students still enrolled "as of the official
        # enrollment date". Also the split Month cells of 2025-26.
        fields = self._project_labeled(
            "2025-26",
            {
                "B.2202": ("From this group, identify how many were still enrolled as of the official enrollment date", "Number"),
                "C.2102": ("First or only early decision plan closing date: Month", "MM"),
            },
            {"B.2202": "10364", "C.2102": "45509"},
        )
        self.assertEqual(fields["B.2202"]["value_status"], "reported")
        self.assertEqual(fields["B.2202"]["value_num"], "10364")
        self.assertEqual(fields["C.2102"]["value_text"], "45509")

    def test_five_digit_number_outside_a_date_field_is_untouched(self):
        fields = self._project_labeled(
            "2024-25",
            {"B.101": ("Total students", "Number"), "A.103": ("City/State/Zip/Country:", "Text")},
            {"B.101": "45509", "A.103": "45509"},
        )
        self.assertEqual(fields["B.101"]["value_num"], "45509")
        self.assertEqual(fields["A.103"]["value_text"], "45509")

    def test_zip_code_in_a_web_address_field_is_not_published(self):
        # Kenyon 2024-25: 43022 landed in A.010 (CDS web page URL) and A.107
        # (WWW home page) under the 2025-26 numbering of section A.
        fields = self._project_labeled(
            "2024-25",
            {
                "A.010": ("If yes, please provide the URL of the corresponding Web page:", "URL"),
                "A.107": ("WWW Home Page Address:", "Text"),
                "A.008": ("E-mail Address:", "Email Address"),
                "A.112": ("Admissions E-mail Address:", "Email Address"),
            },
            {"A.010": "43022", "A.107": "43022", "A.008": "43022", "A.112": "admissions@kenyon.edu"},
        )
        for field_id in ("A.010", "A.107", "A.008"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error")
        self.assertEqual(fields["A.112"]["value_status"], "reported")
        # In the 2025-26 form A.010 really is the ZIP code.
        current = self._project_labeled(
            "2025-26", {"A.010": ("Zipcode", "Numbers")}, {"A.010": "43022"}
        )
        self.assertEqual(current["A.010"]["value_status"], "reported")

    def test_c7_ratings_use_the_four_label_vocabulary(self):
        specs = {f"C.70{n}": ("Rigor of secondary school record", "Text") for n in range(1, 10)}
        values = {
            "C.701": "VI",  # Barnard 2025-26 legend
            "C.702": "NC",  # Aquinas 2024-25, beside spelled-out ratings
            "C.703": "NotConsidered",  # Reed 2024-25
            "C.704": "Not Considered Not Considered",  # North Alabama 2024-25, doubled cell
            "C.705": "Very Important",
            "C.706": "nc",  # lower-case legend
            "C.707": "Not considered for admission, even if submitted",  # Virginia Tech
            "C.708": "C",
            "C.709": "I",
        }
        fields = self._project_labeled("2025-26", specs, values)
        self.assertEqual(fields["C.701"]["value_text"], "Very Important")
        self.assertEqual(fields["C.702"]["value_text"], "Not Considered")
        self.assertEqual(fields["C.703"]["value_text"], "Not Considered")
        self.assertEqual(fields["C.704"]["value_text"], "Not Considered")
        self.assertEqual(fields["C.705"]["value_text"], "Very Important")
        self.assertEqual(fields["C.707"]["value_text"], "Not Considered")
        self.assertEqual(fields["C.708"]["value_text"], "Considered")
        self.assertEqual(fields["C.709"]["value_text"], "Important")
        self.assertEqual(fields["C.706"]["value_text"], "Not Considered")
        for field_id in values:
            self.assertEqual(fields[field_id]["value_status"], "reported")

    def test_c7_cells_that_are_not_ratings_are_not_published(self):
        specs = {f"C.70{n}": ("Class rank", "Text") for n in range(1, 10)}
        values = {
            "C.709": "X",  # a bare mark does not say which rating was ticked
            "C.701": "Text",  # Hiram 2024-25: template header
            "C.702": "25th Percentile",  # Fullerton 2024-25: C9 heading in a C7 cell
            "C.703": "SAT Evidence-Based Reading and Writing",
            "C.704": "First-Time,",  # Evergreen 2024-25
            "C.705": "18",  # Westminster 2024-25: an ACT score
            "C.706": "0.3076923076923077",  # North Dakota State 2024-25
            "C.707": "/2",  # Spring Arbor 2025-26: radio button state
            "C.708": "Yes",  # Bethel 2024-25
        }
        fields = self._project_labeled("2024-25", specs, values)
        for field_id in ("C.701", "C.702", "C.703", "C.704", "C.705", "C.706", "C.707", "C.708", "C.709"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error", field_id)
            self.assertIsNone(fields[field_id]["value_num"])
        na = self._project_labeled(
            "2024-25", {"C.701": ("Class rank", "Text")}, {"C.701": "n/a"}
        )
        self.assertEqual(na["C.701"]["value_status"], "not_applicable")

    def test_c801_yes_no_vocabulary(self):
        question = "Does your institution make use of SAT or ACT scores in admission decisions"
        fields = self._project_labeled(
            "2024-25",
            {
                "C.801": (question, "YN"),
                "C.8D": ("In addition, does your institution use applicants' test scores for academic advising?", "YN"),
                "C.8F": ("If necessary, use this space to clarify your test policies", "YN"),
                "C.1402": ("Application closing date (fall)", "YN"),
                "C.201": ("Do you have a policy of placing students on a waiting list?", "YN"),
                "C.205": ("Is your waiting list ranked?", "YN"),
                "C.206": ("If yes, do you release that information to students?", "YN"),
            },
            {"C.801": "Y", "C.8D": "N", "C.8F": "Tests are optional for most applicants.",
             "C.1402": "Mar 1", "C.201": "YN", "C.205": "0.0283", "C.206": "Y Response 'Y' or 'N'"},
        )
        self.assertEqual(fields["C.801"]["value_kind"], "yesno")
        self.assertIs(fields["C.801"]["value_bool"], True)
        self.assertIs(fields["C.8D"]["value_bool"], False)
        # Date and free-text cells that the form also marks YN are not yes/no.
        self.assertEqual(fields["C.8F"]["value_kind"], "text")
        self.assertEqual(fields["C.8F"]["value_status"], "reported")
        self.assertEqual(fields["C.1402"]["value_text"], "Mar 1")
        # Template echoes and fractions are not answers.
        for field_id in ("C.201", "C.205", "C.206"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error", field_id)

    def test_c802_to_c804_radio_export_names_are_decoded(self):
        specs = {f"C.80{n}": ("SAT or ACT", "Text") for n in (2, 3, 4)}
        fields = self._project_labeled(
            "2024-25",
            specs,
            {"C.802": "/ADMS_CONSIDER", "C.803": "/ADMS_RFS", "C.804": "/ADMS_NOT_USED"},
        )
        self.assertEqual(fields["C.802"]["value_text"], "Considered")
        self.assertEqual(fields["C.804"]["value_text"], "Not Used")
        # RFS has no label in the schema, so it is left as exported.
        self.assertEqual(fields["C.803"]["value_text"], "/ADMS_RFS")

    def test_c7_radio_on_state_names_are_ratings(self):
        fields = self._project_labeled(
            "2025-26",
            {"C.701": ("Rigor of secondary school record", "Text")},
            {"C.701": "/VI"},
        )
        self.assertEqual(fields["C.701"]["value_text"], "Very Important")

    def test_c802_to_c804_template_text_and_fractions_are_not_published(self):
        specs = {f"C.80{n}": ("SAT or ACT", "Text") for n in (2, 3, 4)}
        fields = self._project_labeled(
            "2024-25",
            specs,
            {"C.802": "ACT Composite", "C.803": "0.3678", "C.804": "Required"},
        )
        self.assertEqual(fields["C.802"]["value_status"], "parse_error")
        self.assertEqual(fields["C.803"]["value_status"], "parse_error")
        self.assertEqual(fields["C.804"]["value_status"], "reported")

    def test_loan_category_borrowers_over_any_loan_borrowers_are_not_published(self):
        # Illinois Urbana-Champaign 2024-25: a dollar amount in H.503.
        hints = {f"H.50{n}": "Number" for n in (1, 2, 3, 4, 5)}
        fields = self._project_with_hints(
            hints,
            {"H.501": "2923", "H.502": "2800", "H.503": "40705", "H.504": "0", "H.505": "3500"},
            year="2024-25",
        )
        for field_id in ("H.501", "H.503"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error", field_id)
        # Federal and state counts at or under the any-loan count stay, and
        # private loans (H.505) are not compared.
        self.assertEqual(fields["H.502"]["value_status"], "reported")
        self.assertEqual(fields["H.504"]["value_status"], "reported")
        self.assertEqual(fields["H.505"]["value_status"], "reported")

    def test_loan_category_slightly_over_any_loan_is_the_schools_own_figure(self):
        # USC 2025-26: H.502 = 1,386 against H.501 = 1,334 (1.04x).
        hints = {f"H.50{n}": "Number" for n in (1, 2)}
        fields = self._project_with_hints(hints, {"H.501": "1334", "H.502": "1386"})
        self.assertEqual(fields["H.501"]["value_status"], "reported")
        self.assertEqual(fields["H.502"]["value_status"], "reported")

    def test_flagged_zero_any_loan_count_is_not_evidence_for_not_applicable(self):
        hints = {"H.501": "Number", "H.502": "Number", "H.511": "Nearest $1"}
        fields = self._project_with_hints(
            hints, {"H.501": "0", "H.502": "400", "H.511": "0"}
        )
        self.assertEqual(fields["H.501"]["value_status"], "parse_error")
        self.assertEqual(fields["H.511"]["value_status"], "reported")

    def test_funnel_rules_do_not_double_blame_enrolled(self):
        # applied 200, admitted 10000, enrolled 80: admitted is the wrong
        # figure; 80 is not also flagged as a tiny class.
        fields, browser = self._project(
            "2025-26", {"C.116": "200", "C.117": "10000", "C.118": "80"}
        )
        self.assertEqual(fields["C.118"]["value_status"], "reported")
        self.assertEqual(browser["enrolled_first_year"], 80)
        self.assertIsNone(browser["admitted"])
        # Admitted 0 beside 2,169 enrolled (Akron): only the zero is cleared.
        _fields, browser = self._project(
            "2025-26", {"C.116": "9000", "C.117": "0", "C.118": "2169"}
        )
        self.assertEqual(browser["enrolled_first_year"], 2169)

    def test_whole_number_rule_covers_only_headcount_cells(self):
        # H.1103 (weeks of notification) is a Number cell with real fractions.
        fields = self._project_labeled(
            "2025-26",
            {
                "H.1103": ("or within____weeks of notification.", "Number"),
                "H.604": ("If institutional financial aid is available for nonresident", "Number"),
                "B.101": ("Degree-seeking, first-time first-year men", "Number"),
            },
            {"H.1103": "2.5", "H.604": "12.5", "B.101": "12.5"},
        )
        self.assertEqual(fields["H.1103"]["value_status"], "reported")
        self.assertEqual(fields["H.604"]["value_status"], "reported")
        self.assertEqual(fields["B.101"]["value_status"], "parse_error")

    def test_yn_cells_not_phrased_as_questions_are_yes_no(self):
        fields = self._project_labeled(
            "2024-25",
            {"D.1801": ("American Council on Education (ACE)", "YN"),
             "H.1002": ("b) Students notified on a rolling basis:", "YN")},
            {"D.1801": "Y", "H.1002": "N"},
        )
        self.assertIs(fields["D.1801"]["value_bool"], True)
        self.assertIs(fields["H.1002"]["value_bool"], False)

    def test_zero_loan_average_beside_zero_borrowers_is_not_applicable(self):
        # Brigham Young 2025-26: no state-loan borrowers (H.504 = 0), so the
        # state-loan average (H.514) of 0 is the blank, not a $0 loan.
        hints = {f"H.{n}": "Nearest $1" if n >= 511 else "Number" for n in (501, 504, 513, 514, 515, 505)}
        fields = self._project_with_hints(
            hints,
            {"H.501": "2000", "H.504": "0", "H.514": "0", "H.505": "10", "H.515": "0", "H.513": "8437"},
        )
        self.assertEqual(fields["H.514"]["value_status"], "not_applicable")
        self.assertEqual(fields["H.514"]["value_kind"], "not_applicable")
        self.assertIsNone(fields["H.514"]["value_num"])
        # Samford 2024-25: one state-loan borrower, average 0 -- left as reported.
        self.assertEqual(fields["H.515"]["value_status"], "reported")
        self.assertEqual(fields["H.515"]["value_num"], "0")
        # Yale 2025-26: a real institutional-loan average is untouched.
        self.assertEqual(fields["H.513"]["value_num"], "8437")

    def test_zero_loan_average_without_a_borrower_count_is_left_alone(self):
        fields = self._project_with_hints({"H.514": "Nearest $1"}, {"H.514": "0"})
        self.assertEqual(fields["H.514"]["value_status"], "reported")

    def test_zero_loan_average_with_zero_percent_and_no_count_is_not_applicable(self):
        # No borrower count, 0% borrowing, average 0: nobody borrowed.
        hints = {"H.509": "Nearest 1%", "H.514": "Nearest $1"}
        fields = self._project_with_hints(hints, {"H.509": "0", "H.514": "0"})
        self.assertEqual(fields["H.514"]["value_status"], "not_applicable")

    def test_zero_percent_with_a_borrower_count_does_not_make_the_average_not_applicable(self):
        # Belmont 2024-25 institutional loans: 1 borrower rounds to 0%. A zero
        # average beside that borrower is still a reported answer.
        hints = {"H.503": "Number", "H.508": "Nearest 1%", "H.513": "Nearest $1"}
        fields = self._project_with_hints(hints, {"H.503": "1", "H.508": "0", "H.513": "0"})
        self.assertEqual(fields["H.513"]["value_status"], "reported")

    def test_c1_first_year_class_under_one_percent_of_admits_is_not_published(self):
        # Salisbury 2024-25: 16 enrolled beside 7,737 admitted.
        fields, _browser = self._project(
            "2024-25", {"C.117": "10734", "C.118": "7737", "C.119": "16"}
        )  # applied is consistent with admitted, so only enrolled is suspect
        self.assertEqual(fields["C.119"]["value_status"], "parse_error")
        self.assertEqual(fields["C.118"]["value_status"], "reported")
        # Manhattan College 2025-26: 464 of 11,970 (3.9%) is a real low yield.
        fields, _browser = self._project(
            "2025-26", {"C.116": "14570", "C.117": "11970", "C.118": "464"}
        )
        self.assertEqual(fields["C.118"]["value_status"], "reported")

    def test_yes_no_question_about_a_date_is_not_read_as_a_date_serial(self):
        fields = self._project_labeled(
            "2024-25",
            {"C.1401": ("Does your institution have an application closing date?", "YN")},
            {"C.1401": "45509"},
        )
        self.assertEqual(fields["C.1401"]["value_status"], "parse_error")
        self.assertEqual(fields["C.1401"]["value_text"], "45509")

    def test_fractional_headcount_is_not_published(self):
        # Worcester State 2025-26: dollars and cents in an H2 count cell.
        # Colorado 2024-25: B.121 = 16.312 for the full-time men count.
        fields = self._project_labeled(
            "2025-26",
            {
                "H.204": ("D. Number of students in line c who were awarded any financial aid", "Number"),
                "H.205": ("E. Number of students in line d who were awarded any need-based aid", "Number"),
                "B.121": ("Total graduate Part-Time Students: males", "Number"),
                "I.202": ("based on ____ students", "Number"),
                "C.1201": ("Average high school GPA", "Round to Nearest Hundredths"),
                "B.429": ("Recipients of a Federal Pell Grant", "Whole Number or Round to Nearest Tenth"),
            },
            {"H.204": "3126429.42", "H.205": "1500", "B.121": "16.312",
             "I.202": "17070.67", "C.1201": "3.35", "B.429": "49.19"},
        )
        for field_id in ("H.204", "B.121"):
            self.assertEqual(fields[field_id]["value_status"], "parse_error", field_id)
            self.assertIsNone(fields[field_id]["value_num"])
        # B18/B19 two-year graduation cells ("2022 Cohort") may be counts or
        # rates, so they are not held to whole numbers (Purdue 2025-26).
        two_year = self._project_labeled(
            "2025-26", {"B.1801": ("2022 Cohort", "Number")}, {"B.1801": "0.8296261239943209"}
        )
        self.assertEqual(two_year["B.1801"]["value_status"], "reported")
        # Counter-examples: a whole count, FTE students (section I), a GPA and
        # a percent typed "Whole Number or Round to Nearest Tenth" stay.
        self.assertEqual(fields["H.205"]["value_status"], "reported")
        self.assertEqual(fields["I.202"]["value_num"], "17070.67")
        self.assertEqual(fields["C.1201"]["value_num"], "3.35")
        self.assertEqual(fields["B.429"]["value_num"], "49.19")

    def test_student_count_above_250k_is_a_dollar_column(self):
        # Worcester State 2025-26: H.218 = 448,174. A real large count stays.
        fields = self._project_labeled(
            "2025-26",
            {
                "H.218": ("E. Number of students in line d who were awarded any need-based aid", "Number"),
                "H.214": ("A. Number of degree-seeking undergraduate students", "Number"),
                "H.606": ("Total dollar amount", "Nearest $1"),
            },
            {"H.218": "448174", "H.214": "92000", "H.606": "448174"},
        )
        self.assertEqual(fields["H.218"]["value_status"], "parse_error")
        self.assertEqual(fields["H.214"]["value_status"], "reported")
        self.assertEqual(fields["H.606"]["value_status"], "reported")

    def test_ed_counts_from_the_2024_form_use_its_own_field_numbers(self):
        # Hofstra 2024-25: 20 applicants, 24 admitted.
        fields, browser = self._project("2024-25", {"C.2106": "20", "C.2107": "24"})
        self.assertEqual(fields["C.2106"]["value_status"], "parse_error")
        self.assertEqual(fields["C.2107"]["value_status"], "parse_error")
        self.assertIsNone(browser["ed_applicants"])

    def test_plausible_ed_counts_are_kept(self):
        fields, browser = self._project("2025-26", {"C.2110": "6013", "C.2111": "806"})
        self.assertEqual(fields["C.2110"]["value_status"], "reported")
        self.assertEqual(browser["ed_applicants"], 6013)
        self.assertEqual(browser["ed_admitted"], 806)

    def test_month_and_day_cells_of_the_2025_form_are_not_treated_as_ed_counts(self):
        # In 2025-26, C.2106/C.2107 are a month and a day, not counts.
        fields, _browser = self._project("2025-26", {"C.2106": "11", "C.2107": "15"})
        self.assertEqual(fields["C.2106"]["value_status"], "reported")
        self.assertEqual(fields["C.2107"]["value_status"], "reported")

    def test_graduating_class_that_is_a_calendar_year_is_not_published(self):
        # University of Alabama 2025-26: H.401 = 2025 with 2,334 borrowers.
        fields, _browser = self._project("2025-26", {"H.401": "2025", "H.501": "2334"})
        self.assertEqual(fields["H.401"]["value_status"], "parse_error")
        self.assertIsNone(fields["H.401"]["value_num"])
        self.assertEqual(fields["H.401"]["value_text"], "2025")
        self.assertEqual(fields["H.501"]["value_status"], "reported")

    def test_graduating_class_smaller_than_its_borrowers_is_not_published(self):
        # Georgia Tech 2025-26: H.401 = 25 with 1,186 borrowers.
        fields, _browser = self._project("2025-26", {"H.401": "25", "H.501": "1186"})
        self.assertEqual(fields["H.401"]["value_status"], "parse_error")
        self.assertEqual(fields["H.501"]["value_status"], "reported")

    def test_plausible_graduating_class_is_kept(self):
        fields, _browser = self._project("2025-26", {"H.401": "4120", "H.501": "1186"})
        self.assertEqual(fields["H.401"]["value_status"], "reported")

    def test_first_year_aid_count_above_all_undergraduates_is_not_published(self):
        # University of Florida 2025-26: H.201 = 32,857 against H.214 = 2,772.
        fields, _browser = self._project("2025-26", {"H.201": "32857", "H.214": "2772", "H.202": "5000"})
        self.assertEqual(fields["H.201"]["value_status"], "parse_error")
        self.assertEqual(fields["H.214"]["value_status"], "parse_error")
        self.assertEqual(fields["H.202"]["value_status"], "reported")

    def test_first_year_aid_count_below_all_undergraduates_is_kept(self):
        fields, _browser = self._project("2025-26", {"H.201": "6594", "H.214": "32857"})
        self.assertEqual(fields["H.201"]["value_status"], "reported")
        self.assertEqual(fields["H.214"]["value_status"], "reported")

    def test_2024_admissions_derived_metrics_use_total_fallback_when_available(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2024-25"),
            [
                artifact(
                    schema_version="2024-25",
                    values={
                        "C.101": {"value": "10"},
                        "C.102": {"value": "20"},
                        "C.117": {"value": "35"},
                        "C.105": {"value": "5"},
                        "C.106": {"value": "10"},
                        "C.118": {"value": "17"},
                        "C.109": {"value": "2"},
                        "C.119": {"value": "10"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["applied"], 35)
        self.assertEqual(browser["admitted"], 17)
        self.assertEqual(browser["enrolled_first_year"], 10)

    def test_2024_direct_alias_uses_canonical_field_id(self):
        fields, browser = build_projection_rows(
            doc(canonical_year="2024-25"),
            [
                artifact(
                    schema_version="2024-25",
                    values={"C.901": {"value": "62"}},
                )
            ],
            defs(),
        )

        by_field = {row["field_id"]: row for row in fields}
        self.assertEqual(by_field["C.901"]["canonical_field_id"], "C.901")
        self.assertEqual(by_field["C.901"]["equivalence_kind"], "direct")
        self.assertEqual(by_field["C.901"]["canonical_metric"], "sat_submit_rate")
        self.assertEqual(browser["sat_submit_rate"], "0.62")

    def test_invalid_sat_act_values_are_parse_errors_and_not_browser_values(self):
        fields, browser = build_projection_rows(
            doc(),
            [
                artifact(values={
                    "C.905": {"value": "399"},
                    "C.907": {"value": "1601"},
                    "C.914": {"value": "0"},
                    "C.916": {"value": "37"},
                })
            ],
            defs(),
        )
        by_field = {row["field_id"]: row for row in fields}
        for field_id in ("C.905", "C.907", "C.914", "C.916"):
            self.assertEqual(by_field[field_id]["value_status"], "parse_error")
            self.assertIsNone(by_field[field_id]["value_num"])
        self.assertIsNone(browser["sat_composite_p25"])
        self.assertIsNone(browser["sat_composite_p75"])
        self.assertIsNone(browser["act_composite_p25"])
        self.assertIsNone(browser["act_composite_p75"])

    def test_sat_act_decimal_scores_are_preserved_and_browser_rounded(self):
        fields, browser = build_projection_rows(
            doc(),
            [
                artifact(values={
                    "C.906": {"value": "1450.5"},
                    "C.908": {"value": "477.5"},
                    "C.915": {"value": "33.5"},
                })
            ],
            defs(),
        )
        by_field = {row["field_id"]: row for row in fields}
        self.assertEqual(by_field["C.906"]["value_status"], "reported")
        self.assertEqual(by_field["C.906"]["value_num"], "1450.5")
        self.assertEqual(by_field["C.908"]["value_status"], "reported")
        self.assertEqual(by_field["C.908"]["value_num"], "477.5")
        self.assertEqual(by_field["C.915"]["value_status"], "reported")
        self.assertEqual(by_field["C.915"]["value_num"], "33.5")
        self.assertEqual(browser["sat_composite_p50"], 1451)
        self.assertEqual(browser["sat_ebrw_p25"], 478)
        self.assertEqual(browser["act_composite_p50"], 34)

    def test_admission_strategy_columns_project_from_2025_schema(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.118": {"value": "50"},
                        "C.2101": {"value": "Yes"},
                        "C.2106": {"value": "1"},
                        "C.2110": {"value": "200"},
                        "C.2111": {"value": "40"},
                        "C.2201": {"value": "Yes"},
                        "C.2206": {"value": "No"},
                        "C.201": {"value": "Yes"},
                        "C.202": {"value": "300"},
                        "C.203": {"value": "150"},
                        "C.204": {"value": "30"},
                        "C.711": {"value": "Important"},
                        "C.712": {"value": "Considered"},
                        "C.713": {"value": "Not Considered"},
                        "C.714": {"value": "Important"},
                        "C.718": {"value": "Very Important"},
                        "C.1302": {"value": "$85"},
                        "C.1305": {"value": "Yes"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["ed_offered"], True)
        self.assertEqual(browser["ed_applicants"], 200)
        self.assertEqual(browser["ed_admitted"], 40)
        self.assertEqual(browser["ed_has_second_deadline"], True)
        self.assertEqual(browser["ea_offered"], True)
        self.assertEqual(browser["ea_restrictive"], False)
        self.assertEqual(browser["wait_list_policy"], True)
        self.assertEqual(browser["wait_list_offered"], 300)
        self.assertEqual(browser["wait_list_accepted"], 150)
        self.assertEqual(browser["wait_list_admitted"], 30)
        self.assertEqual(browser["c711_first_gen_factor"], "Important")
        self.assertEqual(browser["c714_state_residency_factor"], "Important")
        self.assertEqual(browser["c718_demonstrated_interest_factor"], "Very Important")
        self.assertEqual(browser["app_fee_amount"], 85)
        self.assertEqual(browser["app_fee_waiver_offered"], True)
        self.assertEqual(browser["admission_strategy_card_quality"], "ok")

    def test_admission_strategy_quality_flags_ed_math(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.118": {"value": "50"},
                        "C.2101": {"value": "Yes"},
                        "C.2110": {"value": "40"},
                        "C.2111": {"value": "41"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["admission_strategy_card_quality"], "ed_math_inconsistent")
        self.assertIsNone(browser["ed_applicants"])
        self.assertIsNone(browser["ed_admitted"])

    def test_ed_admitted_above_total_admits_is_rejected_without_applicants(self):
        # #651: Cornell 2025-26's shifted workbook row put its 10,057 ED
        # applications in the admitted field and left applications empty.
        # The bound against C1 admitted must not wait for the other count.
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "72523"},
                        "C.117": {"value": "6077"},
                        "C.2111": {"value": "10057"},
                    },
                )
            ],
            defs(),
        )

        self.assertIsNone(browser["ed_admitted"])
        self.assertIsNone(browser["ed_applicants"])
        self.assertEqual(browser["admission_strategy_card_quality"], "ed_math_inconsistent")
        self.assertIsNone(browser["ed_offered"])

    def test_ed_applicants_above_total_applicants_is_rejected_alone(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.2101": {"value": "Yes"},
                        "C.2110": {"value": "1500"},
                    },
                )
            ],
            defs(),
        )

        self.assertIsNone(browser["ed_applicants"])
        self.assertEqual(browser["admission_strategy_card_quality"], "ed_math_inconsistent")
        # The school's own Yes still stands.
        self.assertIs(browser["ed_offered"], True)

    def test_early_decision_counts_inconsistent_bounds_each_count_alone(self):
        self.assertTrue(early_decision_counts_inconsistent(None, 10057, 72523, 6077))
        self.assertTrue(early_decision_counts_inconsistent(1500, None, 1000, 100))
        self.assertTrue(early_decision_counts_inconsistent(-1, None, None, None))
        self.assertTrue(early_decision_counts_inconsistent(None, -1, None, None))
        self.assertTrue(early_decision_counts_inconsistent(40, 41, None, None))
        self.assertFalse(early_decision_counts_inconsistent(200, 40, 1000, 100))
        self.assertFalse(early_decision_counts_inconsistent(None, 40, 1000, 100))
        # A C1 total of 0 is a missing aggregate and bounds nothing.
        self.assertFalse(early_decision_counts_inconsistent(200, 40, 0, 0))

    def test_unread_ed_answer_is_unknown_not_no(self):
        # #651: UChicago, NYU, Pomona, Bryn Mawr and Denison 2025-26 all
        # offer ED, but a C21 answer the extractor missed was published as
        # ed_offered = false.
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={"C.116": {"value": "1000"}, "C.117": {"value": "100"}},
                )
            ],
            defs(),
        )
        self.assertIsNone(browser["ed_offered"])

    def test_explicit_no_ed_answer_stays_false(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.2101": {"value": "No"},
                    },
                )
            ],
            defs(),
        )
        self.assertIs(browser["ed_offered"], False)

    def test_wait_list_negative_count_is_rejected_alone(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.202": {"value": "-5"},
                    },
                )
            ],
            defs(),
        )
        self.assertEqual(browser["admission_strategy_card_quality"], "wait_list_math_inconsistent")

    def test_admission_strategy_infers_ed_offered_from_valid_counts(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.2110": {"value": "200"},
                        "C.2111": {"value": "40"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["ed_offered"], True)
        self.assertEqual(browser["admission_strategy_card_quality"], "ok")

    def test_admission_strategy_infers_wait_list_policy_from_valid_counts(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.202": {"value": "300"},
                        "C.203": {"value": "150"},
                        "C.204": {"value": "30"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["wait_list_policy"], True)
        self.assertEqual(browser["admission_strategy_card_quality"], "ok")

    def test_admission_strategy_app_fee_only_is_insufficient(self):
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"),
            [
                artifact(
                    schema_version="2025-26",
                    values={
                        "C.116": {"value": "1000"},
                        "C.117": {"value": "100"},
                        "C.1302": {"value": "$85"},
                        "C.1305": {"value": "Yes"},
                    },
                )
            ],
            defs(),
        )

        self.assertEqual(browser["app_fee_amount"], 85)
        self.assertEqual(browser["admission_strategy_card_quality"], "insufficient_data")

    def test_sub_institutional_is_preserved(self):
        fields, browser = build_projection_rows(
            doc(sub_institutional="general-studies"),
            [artifact(values={"C.116": {"value": "100"}})],
            defs(),
        )
        self.assertTrue(fields)
        self.assertEqual(fields[0]["sub_institutional"], "general-studies")
        self.assertEqual(browser["sub_institutional"], "general-studies")

    def test_percent_values_are_fractional(self):
        parsed = parse_field_value(
            {"value": "58%"},
            FieldDefinition("2025-26", "X.001", "Percent field", None, None, "Percent"),
        )
        self.assertEqual(parsed.value_kind, "percent")
        self.assertEqual(parsed.value_num, Decimal("0.58"))

        parsed_plain_percent = parse_field_value(
            {"value": "58"},
            FieldDefinition("2025-26", "B.2203", "Retention percentage", None, None, "Whole Number or Round to Nearest Tenth"),
        )
        self.assertEqual(parsed_plain_percent.value_kind, "percent")
        self.assertEqual(parsed_plain_percent.value_num, Decimal("0.58"))

    def test_percentile_is_not_treated_as_percent(self):
        parsed = parse_field_value(
            {"value": "1480"},
            FieldDefinition("2025-26", "C.905", "SAT 75th percentile", None, None, "Number"),
        )
        self.assertEqual(parsed.value_kind, "number")
        self.assertEqual(parsed.value_num, Decimal("1480"))

    def test_out_of_range_percent_is_parse_error(self):
        parsed = parse_field_value(
            {"value": "25457.5"},
            FieldDefinition("2025-26", "H.209", "Percentage of need met", None, None, "Nearest 1%"),
        )
        self.assertEqual(parsed.value_kind, "percent")
        self.assertEqual(parsed.value_status, "parse_error")
        self.assertIsNone(parsed.value_num)

    def test_tier4_fallback_overlay_fills_gaps_only(self):
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(
                    producer="tier4_docling",
                    producer_version="0.3.0",
                    values={
                        "C.116": {"value": "100"},
                        "C.117": {"value": "20"},
                    },
                    notes_extra={"markdown": "current markdown"},
                ),
                artifact(
                    producer="tier4_llm_fallback",
                    kind="cleaned",
                    values={
                        "C.117": {"value": "999"},
                        "C.118": {"value": "10"},
                    },
                    created_at="2026-01-02T00:00:00Z",
                    notes_extra={
                        "base_artifact_id": "tier4_docling-canonical",
                        "base_producer_version": "0.3.0",
                    },
                ),
            ],
        )
        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertEqual(selected.values["C.117"]["value"], "20")
        self.assertEqual(selected.values["C.118"]["value"], "10")
        self.assertEqual(selected.value_sources["C.117"][0], "tier4_docling")
        self.assertEqual(selected.value_sources["C.118"][0], "tier4_llm_fallback")

    def test_tier4_fallback_overlay_requires_matching_schema_version(self):
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(
                    producer="tier4_docling",
                    producer_version="0.3.0",
                    values={"C.116": {"value": "100"}},
                    schema_version="2025-26",
                    notes_extra={"markdown": "current markdown"},
                ),
                artifact(
                    producer="tier4_llm_fallback",
                    kind="cleaned",
                    values={"C.118": {"value": "10"}},
                    created_at="2026-01-02T00:00:00Z",
                    schema_version="2024-25",
                    notes_extra={
                        "base_artifact_id": "tier4_docling-canonical",
                        "base_producer_version": "0.3.0",
                    },
                ),
            ],
        )

        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertIsNone(selected.fallback_artifact_id)
        self.assertNotIn("C.118", selected.values)

    def test_selected_result_prefers_year_matched_non_fallback_artifact(self):
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(
                    values={"C.116": {"value": "999"}},
                    created_at="2026-01-03T00:00:00Z",
                    notes_extra={"schema_fallback_used": True},
                    schema_version="2025-26",
                ),
                artifact(
                    values={"C.101": {"value": "10"}},
                    created_at="2026-01-01T00:00:00Z",
                    schema_version="2024-25",
                ),
            ],
            expected_schema_version="2024-25",
        )

        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertEqual(selected.schema_version, "2024-25")
        self.assertIn("C.101", selected.values)
        self.assertNotIn("C.116", selected.values)

    def test_selected_result_skips_unusable_label_acroform_tier2(self):
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(
                    producer="tier2_acroform",
                    values={},
                    schema_version="2024-25",
                    notes_extra={
                        "stats": {
                            "acroform_fields_total": 581,
                            "schema_fields_populated": 0,
                            "unmapped_acroform_fields": 581,
                        },
                    },
                ),
                artifact(
                    producer="tier4_docling",
                    values={"C.101": {"value": "5746"}},
                    schema_version="2024-25",
                    created_at="2026-01-02T00:00:00Z",
                ),
            ],
            expected_schema_version="2024-25",
        )

        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertEqual(selected.base_producer, "tier4_docling")
        self.assertEqual(selected.values["C.101"]["value"], "5746")

    def test_selected_result_skips_an_empty_form_tier2(self):
        """#383 bucket 10: Georgetown 2007-08 (1 form field) and Houston-Downtown 2016-17 (0) are flat PDFs
        with a stray form object; Tier 2 maps nothing and a Tier 4 read of the printed text must be served."""
        for stats in ({"acroform_fields_total": 1, "schema_fields_populated": 0, "unmapped_acroform_fields": 1},
                      {"acroform_fields_total": 0, "schema_fields_populated": 0, "unmapped_acroform_fields": 0},
                      {"acroform_fields_total": 40, "schema_fields_populated": 4, "unmapped_acroform_fields": 2}):
            with self.subTest(stats=stats):
                selected = select_extraction_result(
                    "00000000-0000-0000-0000-000000000001",
                    [
                        artifact(producer="tier2_acroform", values={}, schema_version="2024-25",
                                 notes_extra={"stats": stats}),
                        artifact(producer="tier4_docling", values={"C.101": {"value": "5746"}},
                                 schema_version="2024-25", created_at="2026-01-02T00:00:00Z"),
                    ],
                    expected_schema_version="2024-25",
                )
                assert selected is not None
                self.assertEqual(selected.base_producer, "tier4_docling")

    def test_an_empty_form_tier2_alone_is_still_selected(self):
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [artifact(producer="tier2_acroform", values={}, schema_version="2024-25",
                      notes_extra={"stats": {"acroform_fields_total": 0, "schema_fields_populated": 0}})],
            expected_schema_version="2024-25",
        )
        assert selected is not None
        self.assertEqual(selected.base_producer, "tier2_acroform")

    def test_schema_year_still_outranks_the_unusable_test(self):
        """Known order: an empty Tier 2 read of the expected year beats a Tier 4 read of another year."""
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(producer="tier2_acroform", values={}, schema_version="2024-25",
                         notes_extra={"stats": {"acroform_fields_total": 0, "schema_fields_populated": 0}}),
                artifact(producer="tier4_docling", values={"C.101": {"value": "5746"}},
                         schema_version="2023-24", created_at="2026-01-02T00:00:00Z"),
            ],
            expected_schema_version="2024-25",
        )
        assert selected is not None
        self.assertEqual(selected.base_producer, "tier2_acroform")

    def test_tier2_with_five_mapped_values_or_no_stats_is_kept(self):
        from tools.browser_backend.project_browser_data import artifact_is_unusable_label_acroform as unusable
        self.assertFalse(unusable({"producer": "tier2_acroform", "notes": {"stats": {"schema_fields_populated": 5}}}))
        self.assertFalse(unusable({"producer": "tier2_acroform", "notes": {"stats": {}}}))
        self.assertFalse(unusable({"producer": "tier2_acroform", "notes": {}}))
        self.assertTrue(unusable({"producer": "tier2_acroform", "notes": {"stats": {"schema_fields_populated": "0"}}}))
        self.assertFalse(unusable({"producer": "tier4_docling", "notes": {"stats": {"schema_fields_populated": 0}}}))

    def test_selected_result_keeps_usable_tier2_over_tier4(self):
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(
                    producer="tier2_acroform",
                    values={"C.101": {"value": "576"}},
                    schema_version="2024-25",
                    notes_extra={
                        "stats": {
                            "acroform_fields_total": 732,
                            "schema_fields_populated": 576,
                            "unmapped_acroform_fields": 156,
                        },
                    },
                ),
                artifact(
                    producer="tier4_docling",
                    values={"C.101": {"value": "999"}},
                    schema_version="2024-25",
                    created_at="2026-01-02T00:00:00Z",
                ),
            ],
            expected_schema_version="2024-25",
        )

        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertEqual(selected.base_producer, "tier2_acroform")
        self.assertEqual(selected.values["C.101"]["value"], "576")

    def test_tier4_fallback_overlay_ignores_stale_base(self):
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(
                    producer="tier4_docling",
                    producer_version="0.3.0",
                    values={"C.116": {"value": "100"}},
                    notes_extra={"markdown": "fresh v0.3 markdown"},
                ),
                artifact(
                    producer="tier4_llm_fallback",
                    kind="cleaned",
                    values={"C.118": {"value": "10"}},
                    created_at="2026-01-02T00:00:00Z",
                    notes_extra={
                        "markdown_sha256": "not-the-fresh-markdown-hash",
                        "cleaner_version": "0.2.0",
                    },
                ),
            ],
        )
        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertIsNone(selected.fallback_artifact_id)
        self.assertNotIn("C.118", selected.values)

    def test_legacy_tier4_fallback_overlay_matches_markdown_hash(self):
        markdown = "legacy compatible markdown"
        selected = select_extraction_result(
            "00000000-0000-0000-0000-000000000001",
            [
                artifact(
                    producer="tier4_docling",
                    producer_version="0.3.0",
                    values={"C.116": {"value": "100"}},
                    notes_extra={"markdown": markdown},
                ),
                artifact(
                    producer="tier4_llm_fallback",
                    kind="cleaned",
                    values={"C.118": {"value": "10"}},
                    created_at="2026-01-02T00:00:00Z",
                    notes_extra={
                        "markdown_sha256": hashlib.sha256(markdown.encode("utf-8")).hexdigest(),
                        "cleaner_version": "0.3.0",
                    },
                ),
            ],
        )
        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertEqual(selected.values["C.118"]["value"], "10")

    def test_a_removed_document_projects_nothing(self):
        # 2026-11-19: a rebuild published rows for 30 removed documents, mostly a main-campus file filed under a
        # branch campus, because nothing checked removed_at.
        values = {"C.116": {"value": "50,264"}, "C.117": {"value": "2,387"}, "C.118": {"value": "1,633"}}
        live = doc(canonical_year="2025-26")
        removed = doc(canonical_year="2025-26", removed_at="2026-11-14T00:00:00+00:00")

        fields, browser = build_projection_rows(live, [artifact(values=values)], defs())
        self.assertEqual(len(fields), 3)
        self.assertEqual(browser["applied"], 50264)

        fields, browser = build_projection_rows(removed, [artifact(values=values)], defs())
        self.assertEqual(fields, [])
        self.assertIsNone(browser)

    def test_the_document_list_for_a_rebuild_leaves_out_removed_documents(self):
        calls = []

        class Query:
            def __getattr__(self, name):
                def method(*args, **_kwargs):
                    calls.append((name, args))
                    return self
                return method

            def execute(self):
                return type("Result", (), {"data": []})()

        class Client:
            def table(self, name):
                calls.append(("table", (name,)))
                return Query()

        from tools.browser_backend.project_browser_data import fetch_documents

        fetch_documents(Client())
        self.assertIn(("is_", ("removed_at", "null")), calls)
        self.assertTrue(any(name == "select" and "removed_at" in args[0] for name, args in calls))

        # A single-document refresh still fetches a removed document, so its old rows can be cleared.
        calls.clear()
        fetch_documents(Client(), "00000000-0000-0000-0000-000000000001")
        self.assertNotIn(("is_", ("removed_at", "null")), calls)
        self.assertTrue(any(name == "select" and "removed_at" in args[0] for name, args in calls))

    def test_a_rebuild_clears_only_documents_it_no_longer_projects(self):
        from tools.browser_backend import project_browser_data as pbd

        projected = {"school_browser_rows": {"live-1", "live-2", "removed-1"}, "cds_fields": {"live-1", "failed-1"}}
        cleared = []
        originals = (pbd.fetch_projected_document_ids, pbd.replace_projection_rows)
        pbd.fetch_projected_document_ids = lambda _client, table: set(projected[table])
        pbd.replace_projection_rows = lambda _client, document_id, fields, browser: cleared.append((document_id, fields, browser))
        try:
            count = pbd.clear_orphaned_projection_rows(object(), {"live-1", "live-2", "new-1"})
            self.assertEqual(count, 2)
            self.assertEqual(cleared, [("failed-1", [], None), ("removed-1", [], None)])

            # A short document list would look like a great many orphans: refuse, and clear nothing.
            cleared.clear()
            projected["school_browser_rows"] = {f"doc-{i}" for i in range(400)}
            projected["cds_fields"] = set()
            with self.assertRaises(SystemExit):
                pbd.clear_orphaned_projection_rows(object(), {f"doc-{i}" for i in range(100)})
            self.assertEqual(cleared, [])
            # Up to the limit is cleared; more needs the explicit flag.
            keep = {f"doc-{i}" for i in range(400 - pbd.MAX_ORPHANS_TO_CLEAR)}
            self.assertEqual(pbd.clear_orphaned_projection_rows(object(), keep), pbd.MAX_ORPHANS_TO_CLEAR)
            cleared.clear()
            self.assertEqual(pbd.clear_orphaned_projection_rows(object(), set(), allow_large=True), 400)
        finally:
            pbd.fetch_projected_document_ids, pbd.replace_projection_rows = originals

    def test_derived_metric_formula_requires_explicit_schema_year(self):
        metric = DIRECT_METRIC_DEFINITIONS["applied"]

        self.assertEqual(metric_field_ids_for_year(metric, "2025-26"), ("C.116",))
        self.assertEqual(metric_field_ids_for_year(metric, "2026-27"), ("C.116",))
        self.assertIsNone(metric_field_ids_for_year(metric, "2027-28"))

    def test_2026_admissions_metrics_read_the_same_total_fields_as_2025(self):
        values = {
            "C.116": {"value": "50,264"}, "C.117": {"value": "2,387"}, "C.118": {"value": "1,633"},
            # the residency table and the new Total row by sex agree in a consistent file
            "C.1T01": {"value": "50,264"}, "C.1T02": {"value": "2,387"}, "C.1T03": {"value": "1,633"},
        }
        _fields, browser = build_projection_rows(
            doc(canonical_year="2026-27"), [artifact(values=values, schema_version="2026-27")], defs_2026(),
        )

        self.assertEqual((browser["applied"], browser["admitted"], browser["enrolled_first_year"]), (50264, 2387, 1633))
        self.assertEqual(browser["acceptance_rate"], "0.047489")

    def test_2026_blank_residency_total_uses_the_printed_total_by_sex_not_a_partial_sum(self):
        # Only the men rows were read; the printed Total row is the total, their sum is not.
        values = {
            "C.101": {"value": "22,819"}, "C.104": {"value": "1,189"}, "C.107": {"value": "799"},
            "C.1T01": {"value": "50,264"}, "C.1T02": {"value": "2,387"}, "C.1T03": {"value": "1,633"},
        }
        _fields, browser = build_projection_rows(
            doc(canonical_year="2026-27"), [artifact(values=values, schema_version="2026-27")], defs_2026(),
        )

        self.assertEqual((browser["applied"], browser["admitted"], browser["enrolled_first_year"]), (50264, 2387, 1633))

    def test_2026_zero_residency_total_defers_to_the_printed_total_by_sex(self):
        values = {
            "C.116": {"value": "0"}, "C.117": {"value": "0"}, "C.118": {"value": "0"},
            "C.101": {"value": "100"}, "C.102": {"value": "120"}, "C.104": {"value": "10"}, "C.105": {"value": "12"},
            "C.1T01": {"value": "225"}, "C.1T02": {"value": "23"},
        }
        _fields, browser = build_projection_rows(
            doc(canonical_year="2026-27"), [artifact(values=values, schema_version="2026-27")], defs_2026(),
        )

        self.assertEqual((browser["applied"], browser["admitted"]), (225, 23))

    def test_2026_total_by_sex_that_is_zero_or_below_a_row_is_ignored(self):
        # 0 is the blank form's auto-sum; a total smaller than the men row it totals is a misread.
        values = {
            "C.101": {"value": "100"}, "C.102": {"value": "120"}, "C.103": {"value": "0"},
            "C.104": {"value": "10"}, "C.105": {"value": "12"}, "C.106": {"value": "0"},
            "C.1T01": {"value": "0"}, "C.1T02": {"value": "9"},
        }
        _fields, browser = build_projection_rows(
            doc(canonical_year="2026-27"), [artifact(values=values, schema_version="2026-27")], defs_2026(),
        )

        self.assertEqual((browser["applied"], browser["admitted"]), (220, 22))

    def test_2026_impossible_total_row_by_sex_is_withheld_and_not_used(self):
        # Admitted above applied in the printed Total row by sex: neither field is published, and the
        # headline pair is cleared, as it is for an impossible C.116 / C.117 (implausible_funnel).
        values = {
            "C.101": {"value": "100"}, "C.102": {"value": "120"}, "C.103": {"value": "0"},
            "C.104": {"value": "10"}, "C.105": {"value": "12"}, "C.106": {"value": "0"},
            "C.1T01": {"value": "230"}, "C.1T02": {"value": "21,623"},
        }
        fields, browser = build_projection_rows(
            doc(canonical_year="2026-27"), [artifact(values=values, schema_version="2026-27")], defs_2026(),
        )
        by_id = {row["field_id"]: row for row in fields}

        self.assertEqual(by_id["C.1T01"]["value_status"], "parse_error")
        self.assertEqual(by_id["C.1T02"]["value_status"], "parse_error")
        self.assertEqual(by_id["C.101"]["value_status"], "reported")
        self.assertEqual((browser["applied"], browser["admitted"]), (None, None))

    def test_2026_blank_form_zero_total_by_sex_is_not_published_as_zero(self):
        # The blank 2026-27 form auto-sums the Total row to 0. With nothing else read, that is "not reported", not 0.
        values = {"C.1T01": {"value": "0"}, "C.1T02": {"value": "0"}, "C.1T03": {"value": "0"}}
        _fields, browser = build_projection_rows(
            doc(canonical_year="2026-27"), [artifact(values=values, schema_version="2026-27")], defs_2026(),
        )

        self.assertEqual((browser["applied"], browser["admitted"], browser["enrolled_first_year"]), (None, None, None))

    def test_2025_documents_do_not_read_the_2026_total_by_sex_fields(self):
        values = {
            "C.101": {"value": "100"}, "C.102": {"value": "120"}, "C.104": {"value": "10"}, "C.105": {"value": "12"},
            "C.1T01": {"value": "999"}, "C.1T02": {"value": "99"},
        }
        _fields, browser = build_projection_rows(
            doc(canonical_year="2025-26"), [artifact(values=values, schema_version="2025-26")], defs_2026(),
        )

        self.assertEqual((browser["applied"], browser["admitted"]), (220, 22))

    def test_2026_sanity_rules_withhold_an_impossible_total_funnel(self):
        values = {"C.116": {"value": "5"}, "C.117": {"value": "21,623"}, "C.118": {"value": "3,000"}}
        fields, _browser = build_projection_rows(
            doc(canonical_year="2026-27"), [artifact(values=values, schema_version="2026-27")], defs_2026(),
        )
        by_id = {row["field_id"]: row for row in fields}

        self.assertEqual(by_id["C.116"]["value_status"], by_id["C.117"]["value_status"])
        self.assertNotEqual(by_id["C.116"]["value_status"], "reported")

    def test_replace_projection_rows_uses_atomic_rpc(self):
        client = FakeRpcClient()
        field_rows = [{"document_id": "00000000-0000-0000-0000-000000000001"}]
        browser_row = {"document_id": "00000000-0000-0000-0000-000000000001"}

        replace_projection_rows(
            client,
            "00000000-0000-0000-0000-000000000001",
            field_rows,
            browser_row,
        )

        self.assertEqual(len(client.calls), 1)
        name, params = client.calls[0]
        self.assertEqual(name, "replace_browser_projection_for_document")
        self.assertEqual(params["p_document_id"], "00000000-0000-0000-0000-000000000001")
        self.assertEqual(params["p_field_rows"], field_rows)
        self.assertEqual(params["p_browser_row"], browser_row)

    def test_unified_c1_rule_prefers_residency_total_and_handles_edge_cases(self):
        # Tufts 2025-26: residency totals (33415/3613/1765) stand over slightly smaller sex sum (33395/3612).
        _f, tufts = self._project(
            "2025-26",
            {"C.101": "14444", "C.102": "18947", "C.103": "4",
             "C.104": "1568", "C.105": "2044", "C.106": "0",
             "C.107": "777", "C.108": "987", "C.109": "0",
             "C.116": "33415", "C.117": "3613", "C.118": "1765"},
        )
        self.assertEqual((tufts["applied"], tufts["admitted"], tufts["enrolled_first_year"]), (33415, 3613, 1765))

        # 2024-25 uses the same residency-total-first rule (keeps printed total when positive and coherent).
        _f, parity_2024 = self._project(
            "2024-25",
            {"C.101": "14444", "C.102": "18947",
             "C.105": "1568", "C.106": "2044",
             "C.109": "777", "C.111": "987",
             "C.117": "33415", "C.118": "3613", "C.119": "1765"},
        )
        self.assertEqual((parity_2024["applied"], parity_2024["admitted"], parity_2024["enrolled_first_year"]), (33415, 3613, 1765))

        # Columbia 2025-26: truncated synthesized C.116/C.117 (59588/2945) recovered when residency sum == clean gender sum.
        _f, columbia = self._project(
            "2025-26",
            {"C.101": "27118", "C.102": "32470", "C.103": "23",
             "C.104": "1419", "C.105": "1526", "C.106": "1",
             "C.107": "863", "C.108": "934", "C.109": "0",
             "C.116": "59588", "C.117": "2945", "C.118": "1797",
             "C.119": "8882", "C.122": "35349", "C.125": "15380",
             "C.120": "447", "C.123": "2092", "C.126": "407"},
        )
        self.assertEqual((columbia["applied"], columbia["admitted"], columbia["enrolled_first_year"]), (59611, 2946, 1797))

        # Oberlin 2025-26: genuine residency total (11732) where residency parts sum to total (not gender sum) stays intact.
        _f, oberlin = self._project(
            "2025-26",
            {"C.101": "5400", "C.102": "6317", "C.103": "21",
             "C.116": "11732", "C.119": "793", "C.122": "6924", "C.125": "4015"},
        )
        self.assertEqual(oberlin["applied"], 11732)

        # UMich 2024-25 (duplicate C.103 == men + women) & RPI 2024-25 (C.104 duplicate but C.117=17193 == max) & Hope 2024-25 (2x C.117=10300).
        _f, umich = self._project(
            "2024-25",
            {"C.101": "48101", "C.102": "50209", "C.103": "98310", "C.117": "98310"},
        )
        self.assertEqual(umich["applied"], 98310)
        _f, rpi = self._project(
            "2024-25",
            {"C.101": "11175", "C.102": "6000", "C.104": "17193", "C.117": "17193"},
        )
        self.assertEqual(rpi["applied"], 17193)
        _f, hope = self._project(
            "2024-25",
            {"C.101": "2150", "C.102": "3000", "C.104": "5150", "C.117": "10300"},
        )
        self.assertEqual(hope["applied"], 5150)

        # Carleton 2024-25: C.117 double-counted (14258 -> 7133) AND C.118 uncorroborated (2133 vs 1456 -> 1456).
        _f, carleton = self._project(
            "2024-25",
            {"C.101": "3820", "C.102": "3305", "C.103": "8", "C.104": "0",
             "C.105": "677", "C.106": "776", "C.107": "3", "C.108": "0",
             "C.117": "14258", "C.118": "2133"},
        )
        self.assertEqual((carleton["applied"], carleton["admitted"]), (7133, 1456))

        # Hiram 2024-25: mis-extracted residency totals (C.117=2417, C.118=2536 with inverted funnel)
        # fall back to clean sex sums (1733 / 1602) instead of wiping both to None.
        _f, hiram = self._project(
            "2024-25",
            {"C.101": "1013", "C.102": "684", "C.103": "27", "C.104": "9",
             "C.105": "934", "C.106": "638", "C.107": "21", "C.108": "9",
             "C.117": "2417", "C.118": "2536", "C.119": "211",
             "C.120": "1013", "C.123": "1013", "C.126": "1013", "C.129": "1013"},
        )
        self.assertEqual((hiram["applied"], hiram["admitted"], hiram["enrolled_first_year"]), (1733, 1602, 211))

        # VCU 2024-25: >15% higher residency total corroborated by residency parts (17109+5836+797+1062=24804) is kept.
        _f, vcu = self._project(
            "2024-25",
            {"C.101": "7729", "C.102": "13449", "C.103": "16", "C.104": "7",
             "C.117": "24804",
             "C.120": "17109", "C.123": "5836", "C.126": "797", "C.129": "1062"},
        )
        self.assertEqual(vcu["applied"], 24804)

        # Saint Mary's 2024-25 (women's college): paired stage confirms men=0, so C.117=5146 (2x 2573) falls back to 2573.
        _f, smc = self._project(
            "2024-25",
            {"C.101": "0", "C.102": "2573", "C.105": "0", "C.106": "1966",
             "C.117": "5146", "C.118": "1966"},
        )
        self.assertEqual((smc["applied"], smc["admitted"]), (2573, 1966))

    def test_c1_total_stands_when_a_copied_cell_inflates_its_rows(self):
        # #753. Name: year, column, expected, cells.
        cases = {
            "Notre Dame 2025-26 as stored": (
                "2025-26", "admitted", 3320,
                {"C.104": "1741", "C.105": "1579", "C.106": "1579", "C.117": "3320", "C.120": "219", "C.123": "2813", "C.126": "288", "C.129": "288"}),
            "a full-time enrolled cell copied, 2024-25 numbering": (
                "2024-25", "enrolled_first_year", 995,
                {"C.109": "500", "C.110": "10", "C.111": "480", "C.112": "5", "C.115": "480", "C.119": "995", "C.122": "600", "C.125": "300", "C.128": "95"}),
            "a copied cell with no residency rows to confirm it": (
                "2025-26", "admitted", 4899,
                {"C.104": "1741", "C.105": "1579", "C.106": "1579", "C.117": "3320"}),
            "a small real group equal to women, in the residency rows": (
                "2025-26", "applied", 110,
                {"C.101": "70", "C.102": "20", "C.103": "20", "C.116": "90", "C.119": "80", "C.122": "20", "C.125": "10"}),
            "a large real group equal to women, in the residency rows": (
                "2025-26", "applied", 4000,
                {"C.101": "2000", "C.102": "1000", "C.103": "1000", "C.116": "3000", "C.119": "2500", "C.122": "1000", "C.125": "500"}),
            "unknown residency that is its own count": (
                "2025-26", "applied", 4000,
                {"C.101": "2000", "C.102": "1000", "C.103": "1000", "C.116": "3000", "C.119": "2000", "C.122": "700", "C.125": "300", "C.128": "900"}),
            "a third category that is not a copy": (
                "2025-26", "admitted", 4820,
                {"C.104": "1741", "C.105": "1579", "C.106": "1500", "C.117": "3320", "C.120": "219", "C.123": "2813", "C.126": "288", "C.129": "288"}),
            "two equal third categories can both be real": (
                "2024-25", "applied", 3000,
                {"C.101": "800", "C.102": "1200", "C.103": "500", "C.104": "500", "C.117": "2500"}),
            "Houston Christian 2025-26, total leaves out unknown sex": (
                "2025-26", "admitted", 10174,
                {"C.104": "3746", "C.105": "6425", "C.106": "3", "C.117": "10171", "C.120": "8951", "C.123": "926", "C.126": "165", "C.129": "132"}),
            "Brigham Young 2025-26, total below one of its rows": (
                "2025-26", "enrolled_first_year", 6743,
                {"C.107": "2890", "C.108": "3853", "C.109": "0", "C.118": "2026", "C.121": "2536", "C.124": "4087", "C.127": "1093", "C.130": "2025"}),
            "Ozarks 2024-25, a small repeat": (
                "2024-25", "applied", 2230,
                {"C.101": "883", "C.102": "1345", "C.103": "2", "C.104": "2", "C.117": "2230", "C.120": "833", "C.123": "790", "C.126": "571", "C.129": "36"}),
        }
        for name, (year, column, expected, values) in cases.items():
            with self.subTest(name):
                self.assertEqual(self._project(year, values)[1][column], expected)

    def test_ed_has_second_deadline_ignores_na_placeholders(self):
        for placeholder in ("-", "--", "—", "–", "N/A", "na", "None", "not applicable", "No", "0", "false", "  "):
            _f, row_2025 = self._project(
                "2025-26",
                {"C.2101": "Yes", "C.2106": placeholder, "C.2107": placeholder, "C.2110": "10057", "C.2111": "1889"},
            )
            self.assertFalse(row_2025["ed_has_second_deadline"], f"2025 placeholder {placeholder!r}")
            _f, row_2024 = self._project(
                "2024-25",
                {"C.2101": "Yes", "C.2104": placeholder, "C.2105": placeholder, "C.2106": "9000", "C.2107": "1500"},
            )
            self.assertFalse(row_2024["ed_has_second_deadline"], f"2024 placeholder {placeholder!r}")

        _f, real_2025 = self._project(
            "2025-26",
            {"C.2101": "Yes", "C.2106": "1", "C.2107": "2", "C.2110": "5000", "C.2111": "800"},
        )
        self.assertTrue(real_2025["ed_has_second_deadline"])

    def test_federal_flags_are_rewritten_after_every_reprojection(self):
        # The RPC deletes and re-inserts the row, which resets the columns to
        # their table defaults; the projection must write them back (#351).
        for facts, expected_flag, expected_mode in (
            ({"123456"}, True, "cds_plus_ipeds_baseline"),
            (set(), False, "cds_only"),
        ):
            client = RecordingClient(facts=facts)
            fields, has_row = self._project_with_artifact(client, "123456")
            self.assertTrue(has_row)
            (name, params), = client.rpcs
            self.assertNotIn("federal_baseline_available", params["p_browser_row"])
            self.assertNotIn("federal_source_mode", params["p_browser_row"])
            (update,) = client.updates
            self.assertEqual(
                update["values"],
                {"federal_baseline_available": expected_flag, "federal_source_mode": expected_mode},
            )
            self.assertEqual(update["where"], ("document_id", "00000000-0000-0000-0000-000000000001"))

    def test_null_ipeds_id_stays_cds_only_without_a_lookup(self):
        client = RecordingClient(facts={"123456"})
        self._project_with_artifact(client, None)
        self.assertEqual(client.fact_lookups, [])
        (update,) = client.updates
        self.assertEqual(
            update["values"],
            {"federal_baseline_available": False, "federal_source_mode": "cds_only"},
        )

    def test_lookup_is_once_per_unitid_in_a_bulk_run(self):
        client = RecordingClient(facts={"123456"})
        cache = {}
        self._project_with_artifact(client, "123456", cache)
        self._project_with_artifact(client, "123456", cache)
        self.assertEqual(client.fact_lookups, ["123456"])
        self.assertEqual(len(client.updates), 2)
        self.assertEqual(cache, {"123456": True})

    def test_a_row_without_federal_keys_sends_no_update(self):
        client = RecordingClient()
        replace_projection_rows(client, "d", [], {"document_id": "d"})
        self.assertEqual(client.updates, [])
        replace_projection_rows(client, "d", [], None)
        self.assertEqual(client.updates, [])

    def _project_with_artifact(self, client, ipeds_id, cache=None):
        import tools.browser_backend.project_browser_data as module

        def fake_build(document, artifacts, definitions, scorecard=None):
            return [], {"document_id": document["document_id"], "ipeds_id": document.get("ipeds_id")}

        original = (module.build_projection_rows, module.fetch_artifacts, module.fetch_scorecard)
        module.build_projection_rows = fake_build
        module.fetch_artifacts = lambda *_a, **_k: []
        module.fetch_scorecard = lambda *_a, **_k: None
        try:
            return project_document(client, doc(ipeds_id=ipeds_id), defs(), True, cache)
        finally:
            module.build_projection_rows, module.fetch_artifacts, module.fetch_scorecard = original

    def test_project_document_id_no_manifest_row_is_noop(self):
        client = FakeTableClient({"cds_manifest": []})

        count, has_browser_row = project_document_id(
            client,
            "00000000-0000-0000-0000-000000000001",
            defs(),
        )

        self.assertEqual(count, 0)
        self.assertFalse(has_browser_row)


class UnusableTier1Tests(unittest.TestCase):
    """A Tier 1 read of a visual-only workbook, or of a workbook at another
    year's cells, ranks below the Tier 4 read of its PDF rendering (#622)."""

    DOC = "00000000-0000-0000-0000-000000000001"

    @staticmethod
    def tier1(fields, schema_version, created_at="2026-04-20T00:00:00Z", producer_version="0.2.3", **notes):
        stats = {"schema_fields_populated": fields}
        for key in ("cell_map_fields_total", "extraction_layout"):
            if key in notes:
                stats[key] = notes.pop(key)
        return dict(
            artifact(producer="tier1_xlsx", values={"C.101": {"value": "1"}}, schema_version=schema_version,
                     created_at=created_at, producer_version=producer_version,
                     notes_extra={"stats": stats, **notes}),
            id=f"tier1-{fields}-{schema_version}",
        )

    @staticmethod
    def tier4(fields, schema_version, fallback_used=False):
        notes = {"stats": {"schema_fields_populated": fields}, "schema_fallback_used": fallback_used}
        if fallback_used:
            notes["schema_fallback_reason"] = "no_schema_for_2022-23"
        return artifact(producer="tier4_docling", values={"C.101": {"value": "2"}}, schema_version=schema_version,
                        created_at="2026-12-05T00:00:00Z", notes_extra=notes)

    def served(self, artifacts, expected):
        selected = select_extraction_result(self.DOC, artifacts, expected_schema_version=expected)
        assert selected is not None
        return selected.base_producer

    def test_a_visual_only_read_loses_to_tier4(self):
        # William & Mary 2023-24: 7 fields with no template map, 421 from the rendering.
        visual_only = self.tier1(7, "2023-24", schema_fallback_used=False, cell_map_fields_total=0,
                                 extraction_layout="template_cell_map")
        self.assertEqual(self.served([visual_only, self.tier4(421, "2023-24")], "2023-24"), "tier4_docling")
        # Alone, it is still served: the ranking never hides the only read.
        self.assertEqual(self.served([visual_only], "2023-24"), "tier1_xlsx")

    def test_a_read_at_another_years_cells_loses_to_tier4(self):
        # William & Mary 2022-23: the April 2026 read used the 2025-26 map and recorded no fallback.
        april = self.tier1(302, "2025-26", producer_version="0.1.0", cell_map_fields_total=1105)
        self.assertEqual(self.served([april, self.tier4(537, "2025-26", fallback_used=True)], "2022-23"),
                         "tier4_docling")
        # A later read that records the fallback.
        recorded = self.tier1(302, "2025-26", schema_fallback_used=True,
                              schema_fallback_reason="no_schema_for_2022-23", cell_map_fields_total=1105,
                              extraction_layout="template_cell_map")
        self.assertEqual(self.served([recorded, self.tier4(537, "2025-26", fallback_used=True)], "2022-23"),
                         "tier4_docling")

    def test_a_read_of_the_workbooks_own_form_still_beats_tier4(self):
        tier4 = self.tier4(400, "2024-25")
        for year in ("2024-25", "2025-26", "2026-27"):
            with self.subTest(year=year):
                own = self.tier1(677, year, schema_fallback_used=False, cell_map_fields_total=1083,
                                 extraction_layout="template_cell_map")
                self.assertEqual(self.served([own, dict(tier4, schema_version=year)], year), "tier1_xlsx")
        # The April 2026 read of a 2024-25 workbook under its own schema is genuine.
        april_own = self.tier1(677, "2024-25", producer_version="0.1.0", cell_map_fields_total=1083)
        self.assertEqual(self.served([april_own, tier4], "2024-25"), "tier1_xlsx")
        # A 2026-27 workbook on the 2025-26 form, found by its own lookup layer.
        on_form = self.tier1(600, "2025-26", schema_fallback_used=True, schema_fallback_reason="form_is_2025-26",
                             cell_map_fields_total=1105, extraction_layout="template_cell_map")
        self.assertEqual(self.served([on_form, self.tier4(400, "2025-26", fallback_used=True)], "2026-27"),
                         "tier1_xlsx")
        # A read by the workbook's own Question Number / Answer columns, any year.
        embedded = self.tier1(500, "2025-26", schema_fallback_used=True,
                              schema_fallback_reason="no_schema_for_2021-22", cell_map_fields_total=1105,
                              extraction_layout="embedded_answer_columns")
        self.assertEqual(self.served([embedded, self.tier4(400, "2025-26", fallback_used=True)], "2021-22"),
                         "tier1_xlsx")

    def test_the_rule(self):
        from tools.browser_backend.project_browser_data import tier1_xlsx_unusable as unusable
        self.assertTrue(unusable({"stats": {"schema_fields_populated": 24, "cell_map_fields_total": 0}}))
        self.assertTrue(unusable({"stats": {"schema_fields_populated": "7"}}))
        self.assertFalse(unusable({"stats": {"schema_fields_populated": 25, "cell_map_fields_total": 0}}))
        self.assertFalse(unusable({"stats": {"schema_fields_populated": 7, "cell_map_fields_total": 1083}}))
        # Stats without a count say nothing.
        self.assertFalse(unusable({"stats": {}}))
        self.assertFalse(unusable({}))
        self.assertFalse(unusable(None))
        self.assertFalse(unusable({"stats": {"schema_fields_populated": False}}))
        # Another year's cells, by the recorded fallback or by the years.
        self.assertTrue(unusable({"schema_fallback_used": True, "stats": {"schema_fields_populated": 300}}))
        self.assertFalse(unusable({"schema_fallback_used": True, "schema_fallback_reason": "form_is_2025-26",
                                   "stats": {"schema_fields_populated": 300}}))
        many = {"stats": {"schema_fields_populated": 300, "cell_map_fields_total": 1105}}
        self.assertTrue(unusable(many, schema_version="2025-26", expected_schema_version="2023-24"))
        self.assertTrue(unusable(many, schema_version="2024-25", expected_schema_version="2017-18"))
        self.assertFalse(unusable(many, schema_version="2025-26", expected_schema_version="2026-27"))
        self.assertFalse(unusable(many, schema_version="2023-24", expected_schema_version="2023-24"))
        self.assertFalse(unusable(many, schema_version="2025-26", expected_schema_version=None))
        # Only a Tier 1 artifact is judged.
        from tools.browser_backend.project_browser_data import artifact_is_unusable_tier1_xlsx
        self.assertFalse(artifact_is_unusable_tier1_xlsx(
            {"producer": "tier4_docling", "notes": {"stats": {"schema_fields_populated": 7}}}))
        self.assertTrue(artifact_is_unusable_tier1_xlsx(
            {"producer": "tier1_xlsx", "notes": {"stats": {"schema_fields_populated": 7}}}))


class SourceVersionTests(unittest.TestCase):
    """#712: an extraction of a different source file is never projected."""

    VALUES = {"B.101": {"value": "10"}}

    def _project(self, document, artifacts):
        return build_projection_rows(document, artifacts, defs())

    def test_a_recorded_hash_of_another_file_publishes_nothing(self):
        stale = artifact(values=self.VALUES)
        self.assertNotEqual(self._project(doc(), [stale]), ([], None))
        self.assertEqual(self._project(doc(source_sha256="sha-new"), [stale]), ([], None))

    def test_an_unrecorded_hash_is_judged_by_the_source_current_when_written(self):
        old = artifact(values=self.VALUES, created_at="2026-02-01T00:00:00Z")
        del old["notes"]["source_sha256"]
        source = lambda sha, at: {"kind": "source", "sha256": sha, "created_at": at}
        then = [source("sha-A", "2026-01-01T00:00:00Z"), old]
        self.assertNotEqual(self._project(doc(), then), ([], None))
        later = [source("sha-B", "2026-01-01T00:00:00Z"), source("sha-A", "2026-03-01T00:00:00Z"), old]
        self.assertEqual(self._project(doc(), later), ([], None))

    def test_a_higher_ranked_read_of_another_file_does_not_hide_the_current_one(self):
        old = artifact(producer="tier2_acroform", values={"B.101": {"value": "1"}})
        old["notes"]["source_sha256"] = "sha-old"
        new = artifact(producer="tier4_docling", values=self.VALUES, created_at="2026-06-01T00:00:00Z")
        fields, _browser = self._project(doc(), [old, new])
        self.assertEqual({r["producer"] for r in fields}, {"tier4_docling"})

    def test_a_caller_that_does_not_read_the_document_hash_fails_loudly(self):
        document = doc()
        del document["source_sha256"]
        with self.assertRaises(KeyError):
            self._project(document, [artifact(values=self.VALUES)])


if __name__ == "__main__":
    unittest.main()
