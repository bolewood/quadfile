from __future__ import annotations

import unittest

from tier4_cleaner import SchemaIndex, _c1_text_runs_cells_together, clean, schema_path_for_year

# Rice 2019-20 prints its own running total beside each C1 pair. The markdown
# table keeps the cells apart; the PDF text layer has no space between them.
MARKDOWN = """
## C. FIRST-TIME, FIRST-YEAR (FRESHMAN) ADMISSION

- C1 First-time, first-year, (freshmen) students: Provide the number of degree-seeking, first-time, first-year students who applied, were admitted, and enrolled (full- or parttime) in Fall 2019.

| | | |
|---|---|---|
| C1 Total first-time, first-year (freshman) men who applied | 14214 | 27087 |
| C1 Total first-time, first-year (freshman) women who applied | 12873 | |
| C1 Total first-time, first-year (freshman) men who were admitted | 1217 | |
| C1 Total first-time, first-year (freshman) women who were admitted | 1144 | 2361 |
| C1 Total full-time, first-time, first-year (freshman) men who enrolled | 497 | |
| C1 Total part-time, first-time, first-year (freshman) men who enrolled | 0 | |
| C1 Total full-time, first-time, first-year (freshman) women who enrolled | 467 | 964 |
| C1 Total part-time, first-time, first-year (freshman) women who enrolled | 0 | |
"""

TEXT_LAYER = """
C1   First-time, first-year, (freshmen) students: Provide the number of degree-seeking, first-time, first-year students who applied, were admitted, and enrolled (full- or part-
C1   Total first-time, first-year (freshman) men who applied                                   1421427087
C1   Total first-time, first-year (freshman) women who applied                                 12873
C1   Total first-time, first-year (freshman) men who were admitted                             12172361
C1   Total first-time, first-year (freshman) women who were admitted                           1144
C1   Total full-time, first-time, first-year (freshman) men who enrolled                       497
C1   Total part-time, first-time, first-year (freshman) men who enrolled                       0
C1   Total full-time, first-time, first-year (freshman) women who enrolled                     467    964
C1   Total part-time, first-time, first-year (freshman) women who enrolled                     0
"""


def _values(**kw):
    schema = SchemaIndex(schema_path_for_year("2019-20"))
    out = clean(MARKDOWN, schema=schema, **kw)
    return {k: str(v.get("value")) for k, v in out.items() if k.startswith("C.1") and len(k) == 5}


class C1RunTogetherTest(unittest.TestCase):
    def test_rice_2019_20_keeps_the_markdown_counts_and_rebuilds_totals(self):
        values = _values(supplemental_text=TEXT_LAYER)
        self.assertEqual(values["C.101"], "14214")
        self.assertEqual(values["C.104"], "1217")
        self.assertEqual(values["C.116"], "27087")
        self.assertEqual(values["C.117"], "2361")
        self.assertEqual(values["C.118"], "964")

    def test_only_a_run_on_total_counts_as_cells_run_together(self):
        md = lambda v: {"value": v}
        self.assertTrue(_c1_text_runs_cells_together(md("14214"), md("1421427087")))
        self.assertTrue(_c1_text_runs_cells_together(md("1,217"), md("12172361")))
        # A text layer that reads more digits than a truncated markdown cell is a correction.
        self.assertFalse(_c1_text_runs_cells_together(md("1421"), md("14214")))
        # The run-on part is smaller than the count: not a total column.
        self.assertFalse(_c1_text_runs_cells_together(md("9754"), md("9754120")))
        self.assertFalse(_c1_text_runs_cells_together(None, md("1421427087")))
        self.assertFalse(_c1_text_runs_cells_together(md("14214"), md("14214")))


if __name__ == "__main__":
    unittest.main()
