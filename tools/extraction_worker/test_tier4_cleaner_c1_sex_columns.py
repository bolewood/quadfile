"""C1 tables with one column per sex and rows labelled by stage alone.

UNC-Chapel Hill 2024-25 and 2025-26 print "Total first-time, first-year who
applied" and "Total full-time, first-time, first-year who enrolled" under
Men / Women / Unknown / Total columns. The enrolled rows were never read, so
the browse page showed no yield for either year.
"""
from __future__ import annotations

import unittest

from tier4_cleaner import clean

UNC_2025_26 = """## C1-C2: Applications

C1 First-time, first-year students: Provide the number of degree-seeking, first-time, first-year students who applied, were admitted, and enrolled (full- or part-time) in Fall 2025.

|                                                      |    Men |   Women |   Unknown |   Total |
|------------------------------------------------------|--------|---------|-----------|---------|
| Total first-time, first-year who applied             | 31,665 |  44,582 |         0 |  76,247 |
| Total first-time, first-year who were admitted       |  5,305 |   7,446 |         0 |  12,751 |
| Total full-time, first-time, first-year who enrolled |  1,908 |   3,176 |         0 |   5,084 |
| Total part-time, first-time, first-year who enrolled |      4 |       3 |         0 |       7 |

## C2 First-time, first-year wait-listed students
"""

UNC_2024_25 = """## C1-C2: Applications

C1 First-time, first-year students: Provide the number of degree-seeking, first-time, first-year students who applied, were admitted, and enrolled (full- or part-time) in Fall 2024.

|                                                      |    Men |   Women | Gender   |   Total |
|------------------------------------------------------|--------|---------|----------|---------|
| Total first-time, first-year who applied             | 27,899 |  38,636 |          |  66,535 |
| Total first-time, first-year who were admitted       |  4,256 |   5,953 |          |  10,209 |
| Total full-time, first-time, first-year who enrolled |  1,750 |   2,882 |          |   4,632 |
| Total part-time, first-time, first-year who enrolled |      2 |       6 |          |       8 |

## C2 First-time, first-year wait-listed students
"""

# An older Docling conversion of the 2025-26 file lost the full-time row's label.
UNC_2025_26_FULL_TIME_LABEL_LOST = UNC_2025_26.replace(
    "| Total full-time, first-time, first-year who enrolled |",
    "|                                                      |",
)


def _values(result: dict[str, dict], *question_numbers: str) -> dict[str, str | None]:
    return {qn: result.get(qn, {}).get("value") for qn in question_numbers}


class C1SexColumnTableTest(unittest.TestCase):
    def test_2025_26_enrolled_rows_by_sex_and_load(self):
        result = clean(UNC_2025_26, canonical_year="2025-26")
        self.assertEqual(
            _values(result, "C.101", "C.102", "C.104", "C.105",
                    "C.107", "C.108", "C.110", "C.111", "C.112", "C.113", "C.118"),
            {
                "C.101": "31665", "C.102": "44582",
                "C.104": "5305", "C.105": "7446",
                # Everyone who enrolled, by sex: full-time plus part-time.
                "C.107": "1912", "C.108": "3179",
                "C.110": "1908", "C.111": "4",
                "C.112": "3176", "C.113": "3",
                "C.118": "5091",
            },
        )

    def test_2024_25_enrolled_rows_by_sex_and_load(self):
        result = clean(UNC_2024_25, canonical_year="2024-25")
        self.assertEqual(
            _values(result, "C.101", "C.102", "C.105", "C.106",
                    "C.109", "C.110", "C.111", "C.112", "C.117", "C.118", "C.119"),
            {
                "C.101": "27899", "C.102": "38636",
                "C.105": "4256", "C.106": "5953",
                "C.109": "1750", "C.110": "2",
                "C.111": "2882", "C.112": "6",
                "C.117": "66535", "C.118": "10209", "C.119": "4640",
            },
        )

    def test_part_time_row_alone_is_not_the_enrolled_total(self):
        result = clean(UNC_2025_26_FULL_TIME_LABEL_LOST, canonical_year="2025-26")
        self.assertIsNone(result.get("C.118"))
        # The rows that were read still come through.
        self.assertEqual(_values(result, "C.111", "C.113"), {"C.111": "4", "C.113": "3"})


if __name__ == "__main__":
    unittest.main()
